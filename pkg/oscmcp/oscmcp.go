// Package oscmcp lets an assistant control a device that speaks OSC, through the Model Context
// Protocol: tools to search what the device has reported, and to set it.
//
// It works with any OSC device that reports its state. TotalMix has the rules for TotalMix FX.
//
//	link, err := osc.Open("127.0.0.1:7004", ":9004", oscmcp.TotalMixLink())
//	server := oscmcp.Server("my-desk", link, oscmcp.TotalMix())
//	server.ServeStdio(ctx, os.Stdin, os.Stdout)
//
// Tools gives the tools alone, to put beside your own in one mcp.Server. Find and Plan are what
// the tools are made of, for a server whose tools look different. RMEdiy's own is one.
package oscmcp

import (
	"context"
	"errors"
	"fmt"
	"math"
	"strings"

	"github.com/n00bmax/RMEdiy/pkg/mcp"
	"github.com/n00bmax/RMEdiy/pkg/osc"
)

// Device is what the tools work on. An osc.Link is one.
type Device interface {
	Controls() []osc.Control // everything reported so far
	Control(address string) (osc.Control, bool)
	Send(address string, args ...interface{}) error
}

// Rules say what an assistant may do with a device.
type Rules struct {
	// Check looks at a change before it is made. An error refuses it, and one made with
	// mcp.NeedsConfirm asks the user first. From is nil for an address not reported.
	Check func(address string, from, to interface{}) error
	// Unreported allows addresses the device has not sent. Without it a mistyped or invented
	// address is refused.
	Unreported   bool
	ReadOnly     bool
	Instructions string
}

// Server is an MCP server with the tools for this device only.
func Server(name string, d Device, r Rules) *mcp.Server {
	return &mcp.Server{Name: name, Version: "1", Instructions: r.Instructions,
		Tools: func(context.Context) []mcp.Tool { return Tools(d, r) }}
}

const mostFound = 100

// Tools are osc_find, osc_set unless the rules are read only, and osc_refresh for a device
// that can be asked for its state.
func Tools(d Device, r Rules) []mcp.Tool {
	tools := []mcp.Tool{{
		Name: "osc_find", ReadOnly: true,
		Description: "Search the OSC addresses the device has reported, with their present values. Every word has to be in the address or in a value.",
		Properties:  map[string]interface{}{"search": mcp.String("Words, such as \"input 3 mute\". Left out, the kinds of address there are.")},
		Run: func(a mcp.Args) (interface{}, error) {
			all := d.Controls()
			if len(all) == 0 {
				return nil, errors.New("the device has not sent anything yet. Check that OSC is on in it and that the ports match")
			}
			if a.Text("search") == "" {
				return kinds(all), nil
			}
			found := Find(all, a.Text("search"))
			if len(found) > mostFound {
				return map[string]interface{}{"found": len(found), "shown": found[:mostFound], "note": "Add a word to see the rest."}, nil
			}
			return found, nil
		},
	}}
	if again, ok := d.(interface{ Refresh() error }); ok {
		tools = append(tools, mcp.Tool{Name: "osc_refresh", ReadOnly: true,
			Description: "Ask the device to send its whole state again. Use it when osc_find knows nothing, or after something that changes a lot at once.",
			Run: func(mcp.Args) (interface{}, error) {
				return "Asked. The answer takes a second or two, if the device knows the question.", again.Refresh()
			}})
	}
	if r.ReadOnly {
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
		Run: func(a mcp.Args) (interface{}, error) {
			list, err := a.List("changes")
			if err != nil {
				return nil, err
			}
			changes, err := Plan(d, r, a, list)
			if err != nil {
				return nil, err
			}
			for i, c := range changes {
				if err := d.Send(c.Address, c.To); err != nil {
					return nil, fmt.Errorf("%d of %d sent, then %s: %w", i, len(changes), c.Address, err)
				}
			}
			return Said(changes), nil
		},
	})
}

// Change is one value to set. To has the type the device uses.
type Change struct {
	Address  string
	From, To interface{}
}

// Said lists changes for an answer.
func Said(changes []Change) []string {
	out := make([]string, len(changes))
	for i, c := range changes {
		out[i] = fmt.Sprintf("%s: %v, was %v", c.Address, c.To, c.From)
	}
	return out
}

// Plan checks a list of changes, each with an address and a value, and sends nothing. One bad
// entry refuses them all, and whatever needs the user's agreement is asked at once. The call's
// own arguments hold the confirm; one inside a change does not count.
func Plan(d Device, r Rules, call mcp.Args, list []mcp.Args) ([]Change, error) {
	changes, asks := []Change{}, []string{}
	for _, one := range list {
		c := Change{Address: one.Text("address")}
		had, there := d.Control(c.Address)
		switch {
		case !there && !r.Unreported:
			return nil, fmt.Errorf("nothing was changed: the device has not reported %q. Search for the right address", c.Address)
		case len(had.Values) > 1:
			return nil, fmt.Errorf("nothing was changed: %s has %d values, and only single ones can be set", c.Address, len(had.Values))
		case len(had.Values) == 1:
			c.From = had.Values[0]
		}
		var err error
		if c.To, err = like(c.From, one["value"]); err == nil && r.Check != nil {
			err = r.Check(c.Address, c.From, c.To)
		}
		var ask mcp.NeedsConfirm
		if errors.As(err, &ask) {
			asks = append(asks, string(ask))
		} else if err != nil {
			return nil, fmt.Errorf("nothing was changed: %s: %w", c.Address, err)
		}
		changes = append(changes, c)
	}
	if len(asks) > 0 {
		if err := mcp.Confirmed(call, strings.Join(asks, " ")); err != nil {
			return nil, err
		}
	}
	return changes, nil
}

// Find gives the controls that have every word in their address or value.
func Find(all []osc.Control, search string) []osc.Control {
	words, found := strings.Fields(strings.ToLower(search)), []osc.Control{}
	for _, c := range all {
		if fits(c, words) {
			found = append(found, c)
		}
	}
	return found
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

func fits(c osc.Control, words []string) bool {
	in := strings.ToLower(c.Address + " " + fmt.Sprint(c.Values...))
	for _, w := range words {
		if !strings.Contains(in, w) {
			return false
		}
	}
	return true
}

// kinds is every form of address there is, with the numbers in it left open.
func kinds(all []osc.Control) interface{} {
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
