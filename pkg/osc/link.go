package osc

import (
	"errors"
	"fmt"
	"net"
	"sort"
	"sync"
	"time"
)

// Control is an address and what the device said last.
type Control struct {
	Address string        `json:"address"`
	Values  []interface{} `json:"values"`
	At      time.Time     `json:"-"`
}

// LinkOptions says what a device needs.
type LinkOptions struct {
	// Hello is sent at the start and by Refresh, to ask for the whole state.
	Hello []Message
	// Hide leaves addresses out of the list, such as level meters.
	Hide func(address string) bool
	// Heard is called for every message with a value, hidden ones too, from one goroutine.
	Heard func(Message)
	// Most is how many addresses are kept, 50000 when 0. They come from the network.
	Most int
}

// Link is a device reached over UDP. It keeps what the device reports.
type Link struct {
	opts LinkOptions
	out  net.Conn
	in   net.PacketConn

	mu    sync.RWMutex
	known map[string]Control
}

// Open listens for the device on one address and sends to it on the other.
func Open(send, listen string, o LinkOptions) (*Link, error) {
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
	_ = l.Refresh() // the device may start later, and then Refresh asks again
	return l, nil
}

// Close ends the link.
func (l *Link) Close() error { return errors.Join(l.in.Close(), l.out.Close()) }

// Addr is where the link listens, for a port that was left to the system.
func (l *Link) Addr() net.Addr { return l.in.LocalAddr() }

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
		list, _ := ParsePacket(buf[:n])
		now := time.Now()
		for _, m := range list {
			if len(m.Args) == 0 {
				continue
			}
			l.keep(m.Address, m.Args, now)
			if l.opts.Heard != nil {
				l.opts.Heard(m)
			}
		}
	}
}

func (l *Link) keep(address string, args []interface{}, now time.Time) {
	if l.opts.Hide != nil && l.opts.Hide(address) {
		return
	}
	l.mu.Lock()
	defer l.mu.Unlock()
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

// Control is one address, if the device has reported it.
func (l *Link) Control(address string) (Control, bool) {
	l.mu.RLock()
	defer l.mu.RUnlock()
	c, ok := l.known[address]
	return c, ok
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
	if _, had := l.Control(address); had {
		l.keep(address, args, time.Now())
	}
	return nil
}

func (l *Link) write(address string, args []interface{}) error {
	packet, err := Marshal(address, args...)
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
