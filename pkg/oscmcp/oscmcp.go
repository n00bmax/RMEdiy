// Package oscmcp lets an assistant control a device that speaks OSC, through the Model Context
// Protocol. It keeps what the device sends as a list of addresses with their values, and offers
// tools to search that list and to set what is in it.
//
// It works with any OSC device that reports its state. TotalMix has what TotalMix FX needs.
//
//	link, err := oscmcp.Open("127.0.0.1:7004", ":9004", oscmcp.TotalMix())
//	server := link.Server("my-desk")
//	server.ServeStdio(ctx, os.Stdin, os.Stdout)
//
// Link.Tools gives the tools alone, to put beside your own in one mcp.Server. Anything that has
// the methods of Device can take the place of a Link.
package oscmcp

import (
	"context"
	"errors"
	"fmt"
	"math"
	"net"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/n00bmax/RMEdiy/pkg/mcp"
	"github.com/n00bmax/RMEdiy/pkg/osc"
)

// Control is an address and what the device said last.
type Control struct {
	Address string        `json:"address"`
	Values  []interface{} `json:"values"`
	At      time.Time     `json:"-"`
}

// Device is what the tools work on.
type Device interface {
	Controls() []Control // everything reported so far
	Send(address string, args ...interface{}) error
}

// Options says what a device needs and what an assistant may do with it.
type Options struct {
	// Hello is sent at the start and by osc_refresh, to ask for the whole state.
	Hello []osc.Message
	// Hide leaves addresses out of the list, such as level meters.
	Hide func(address string) bool
	// Ask returns why a change needs the user's agreement, or "" when it does not.
	Ask func(address string, from, to interface{}) string
	// Unreported allows addresses the device has not sent. Without it a mistyped or invented
	// address is refused.
	Unreported bool
	ReadOnly   bool
	// Most is how many addresses are kept, 50000 when 0. They come from the network.
	Most         int
	Instructions string
}

// Link is a device reached over UDP.
type Link struct {
	opts Options
	out  net.Conn
	in   net.PacketConn

	mu    sync.RWMutex
	known map[string]Control
}

// Open listens for the device on one address and sends to it on the other.
func Open(send, listen string, o Options) (*Link, error) {
	in, err := net.ListenPacket("udp", listen)
	if err != nil {
		return nil, fmt.Errorf("listening for the device: %w", err)
	}
	out, err := net.Dial("udp", send)
	if err != nil {
		_ = in.Close()
		return nil, fmt.Errorf("reaching the device: %w", err)
	}
	if o.Most <= 0 {
		o.Most = 50000
	}
	l := &Link{opts: o, in: in, out: out, known: map[string]Control{}}
	go l.listen()
	_ = l.Refresh() // the device may start later; osc_refresh asks again
	return l, nil
}

// Close ends the link.
func (l *Link) Close() error { return errors.Join(l.in.Close(), l.out.Close()) }

func (l *Link) listen() {
	buf := make([]byte, 64<<10)
	for {
		n, _, err := l.in.ReadFrom(buf)
		if errors.Is(err, net.ErrClosed) {
			return
		}
		if err != nil {
			time.Sleep(10 * time.Millisecond) // Windows reports a port that was not open yet
			continue
		}
		list, _ := osc.ParsePacket(buf[:n])
		now := time.Now()
		l.mu.Lock()
		for _, m := range list {
			if len(m.Args) > 0 {
				l.keep(m.Address, m.Args, now)
			}
		}
		l.mu.Unlock()
	}
}

func (l *Link) keep(address string, args []interface{}, now time.Time) {
	if l.opts.Hide != nil && l.opts.Hide(address) {
		return
	}
	if _, had := l.known[address]; had || len(l.known) < l.opts.Most {
		l.known[address] = Control{address, args, now}
	}
}

// Controls is everything the device has reported, in order.
func (l *Link) Controls() []Control {
	l.mu.RLock()
	defer l.mu.RUnlock()
	list := make([]Control, 0, len(l.known))
	for _, c := range l.known {
		list = append(list, c)
	}
	sort.Slice(list, func(i, j int) bool { return list[i].Address < list[j].Address })
	return list
}

// Send sets an address. One without a value is refused: many devices take that as a change and
// not as a question. What was sent counts as the value until the device says otherwise, because
// most devices do not repeat a change to the one who made it.
func (l *Link) Send(address string, args ...interface{}) error {
	if len(args) == 0 {
		return fmt.Errorf("%s needs a value", address)
	}
	if err := l.write(address, args); err != nil {
		return err
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if _, had := l.known[address]; had {
		l.keep(address, args, time.Now())
	}
	return nil
}

func (l *Link) write(address string, args []interface{}) error {
	packet, err := osc.Marshal(address, args...)
	if err != nil {
		return err
	}
	_, err = l.out.Write(packet)
	return err
}

// Refresh asks the device for everything again.
func (l *Link) Refresh() error {
	for _, m := range l.opts.Hello {
		if err := l.write(m.Address, m.Args); err != nil {
			return err
		}
	}
	return nil
}

// Tools are the tools for this link.
func (l *Link) Tools() []mcp.Tool {
	tools := Tools(l, l.opts)
	if len(l.opts.Hello) > 0 {
		tools = append(tools, mcp.Tool{Name: "osc_refresh", ReadOnly: true,
			Description: "Ask the device to send its whole state again. Use it when osc_find knows nothing, or after something that changes a lot at once.",
			Run: func(mcp.Args) (interface{}, error) {
				if err := l.Refresh(); err != nil {
					return nil, err
				}
				return "Asked. The answer takes a second or two.", nil
			}})
	}
	return tools
}

// Server is an MCP server with the tools of this link only.
func (l *Link) Server(name string) *mcp.Server {
	return &mcp.Server{Name: name, Version: "1", Instructions: l.opts.Instructions,
		Tools: func(context.Context) []mcp.Tool { return l.Tools() }}
}

const mostFound = 100

// Tools are osc_find and, unless it is read only, osc_set.
func Tools(d Device, o Options) []mcp.Tool {
	tools := []mcp.Tool{{
		Name: "osc_find", ReadOnly: true,
		Description: "Search the OSC addresses the device has reported, with their present values. Every word has to be in the address or in a value.",
		Properties:  map[string]interface{}{"search": mcp.String("Words, such as \"input 3 mute\". Left out, the kinds of address there are.")},
		Run: func(a mcp.Args) (interface{}, error) {
			all := d.Controls()
			if len(all) == 0 {
				return nil, errors.New("the device has not sent anything yet. Check that OSC is on in it and that the ports match")
			}
			words := strings.Fields(strings.ToLower(a.Text("search")))
			if len(words) == 0 {
				return kinds(all), nil
			}
			found := []Control{}
			for _, c := range all {
				if fits(c, words) {
					found = append(found, c)
				}
			}
			if len(found) > mostFound {
				return map[string]interface{}{"found": len(found), "shown": found[:mostFound], "note": "Add a word to see the rest."}, nil
			}
			return found, nil
		},
	}}
	if o.ReadOnly {
		return tools
	}
	return append(tools, mcp.Tool{
		Name:        "osc_set",
		Description: "Set one or more OSC addresses. Find them with osc_find first. All are checked before any is sent.",
		Properties: map[string]interface{}{"confirm": mcp.Confirm(), "changes": mcp.List("", map[string]interface{}{
			"address": mcp.String("As osc_find gives it."),
			"value":   map[string]interface{}{"type": []string{"number", "string", "boolean"}},
		}, "address", "value")},
		Required: []string{"changes"},
		Run:      func(a mcp.Args) (interface{}, error) { return set(d, o, a) },
	})
}

func set(d Device, o Options, a mcp.Args) (interface{}, error) {
	list, err := a.List("changes")
	if err != nil {
		return nil, err
	}
	known := map[string]Control{}
	for _, c := range d.Controls() {
		known[c.Address] = c
	}
	type change struct {
		address string
		value   interface{}
	}
	changes, asks := []change{}, []string{}
	for _, one := range list {
		address := one.Text("address")
		had, there := known[address]
		if !there && !o.Unreported {
			return nil, fmt.Errorf("the device has not reported %q, so nothing was sent. Look for it with osc_find", address)
		}
		var from interface{}
		if len(had.Values) > 1 {
			return nil, fmt.Errorf("%s has %d values, which this tool cannot set", address, len(had.Values))
		} else if there {
			from = had.Values[0]
		}
		to, err := like(from, one["value"])
		if err != nil {
			return nil, fmt.Errorf("%s: %w", address, err)
		}
		if o.Ask != nil {
			if why := o.Ask(address, from, to); why != "" {
				asks = append(asks, why)
			}
		}
		changes = append(changes, change{address, to})
	}
	if len(asks) > 0 {
		if err := mcp.Confirmed(a, strings.Join(asks, " ")); err != nil {
			return nil, err
		}
	}
	for i, c := range changes {
		if err := d.Send(c.address, c.value); err != nil {
			return nil, fmt.Errorf("%d of %d sent, then %s: %w", i, len(changes), c.address, err)
		}
	}
	return fmt.Sprintf("Sent %d. OSC has no receipt, so look with osc_find if it matters.", len(changes)), nil
}

// like gives a value the type the device uses for it.
func like(from, to interface{}) (interface{}, error) {
	_, text := from.(string)
	switch v := to.(type) {
	case bool:
		if text {
			return nil, errors.New("this one takes text")
		}
		if _, whole := from.(int32); !whole && from != nil {
			return float32(osc.BoolInt(v)), nil
		}
		return osc.BoolInt(v), nil
	case string:
		if from != nil && !text {
			return nil, errors.New("this one takes a number")
		}
		return v, nil
	case float64:
		if text {
			return nil, errors.New("this one takes text")
		}
		if math.IsNaN(v) || math.Abs(v) > math.MaxFloat32 {
			return nil, errors.New("not a number the device can take")
		}
		if _, whole := from.(int32); whole {
			if v != math.Trunc(v) || math.Abs(v) > math.MaxInt32 {
				return nil, errors.New("this one takes a whole number")
			}
			return int32(v), nil
		}
		return float32(v), nil
	}
	return nil, errors.New("give a number, a text, or true or false")
}

func fits(c Control, words []string) bool {
	in := strings.ToLower(c.Address + " " + fmt.Sprint(c.Values...))
	for _, w := range words {
		if !strings.Contains(in, w) {
			return false
		}
	}
	return true
}

// kinds is every form of address there is, with the numbers in it left open.
func kinds(all []Control) interface{} {
	count := map[string]int{}
	for _, c := range all {
		parts := strings.Split(c.Address, "/")
		for i, p := range parts {
			if p != "" && strings.Trim(p, "0123456789") == "" {
				parts[i] = "N"
			}
		}
		count[strings.Join(parts, "/")]++
	}
	return map[string]interface{}{"addresses": len(all), "kinds": count}
}
