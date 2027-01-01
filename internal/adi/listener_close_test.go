package adi

import (
	"errors"
	"testing"

	"gitlab.com/gomidi/midi/v2/drivers"
)

type pretendIn struct {
	open, listening bool
	refuse          error
}

func (p *pretendIn) Open() error             { p.open = true; return nil }
func (p *pretendIn) Close() error            { p.open = false; return nil }
func (p *pretendIn) IsOpen() bool            { return p.open }
func (p *pretendIn) Number() int             { return 0 }
func (p *pretendIn) String() string          { return "ADI-2 Pro Midi Port 1 0" }
func (p *pretendIn) Underlying() interface{} { return nil }
func (p *pretendIn) Listen(func([]byte, int32), drivers.ListenConfig) (func(), error) {
	p.listening = p.refuse == nil
	return func() { p.listening = false }, p.refuse
}

// A port that is open without a reader collects the unit's messages until it is full.
func TestAStoppedListenerClosesItsPort(t *testing.T) {
	was := stopListen
	t.Cleanup(func() { stopListen = was })
	port := &pretendIn{}
	if err := listenOn(port); err != nil || !port.open || !port.listening {
		t.Fatalf("not listening: %v %+v", err, port)
	}
	stopListen()
	if port.open || port.listening {
		t.Errorf("left behind: %+v", port)
	}
	refused := &pretendIn{refuse: errors.New("no")}
	if listenOn(refused) == nil || refused.open {
		t.Errorf("a port that cannot be listened to stays open: %+v", refused)
	}
}
