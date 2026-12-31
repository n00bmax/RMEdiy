package main

import (
	"context"
	"errors"
	"testing"

	"github.com/n00bmax/RMEdiy/internal/config"
	"github.com/n00bmax/RMEdiy/internal/tmremote"
)

func TestRemoteCheckFindsOnlyWhatStaysDifferent(t *testing.T) {
	s := NewTotalMixService(config.TotalMixConfig{Mode: config.TotalMixModeGlobal, RMSPort: 7009, Enabled: true})
	s.device = "UFX"
	for address, v := range map[string]float32{"/mix/pb/2/0/fader": -300, "/mix/pb/4/0/fader": -10, "/mix/in/1/0/fader": -3, "/output/0/volume": -20} {
		s.recordOSC(address, []interface{}{v})
		s.applyOSC(address, []interface{}{v})
	}
	state := func(send, volume float32) tmremote.State {
		return tmremote.State{Volumes: map[int]float32{0: volume}, Sends: []tmremote.Send{
			{Row: 1, Source: 4, Destination: 0, DB: send}, {Row: 0, Source: 1, Destination: 0, DB: -3},
			{Row: 1, Source: 30, Destination: 0, DB: 0}, // hidden from OSC
		}}
	}
	run := func(answers ...tmremote.State) remoteCheck {
		n := 0
		s.checkRemote(context.Background(), func() (tmremote.State, error) { n++; return answers[n-1], nil }, "UFX", 0)
		if n != len(answers) {
			t.Errorf("read %d times, want %d", n, len(answers))
		}
		return *s.remoteCheck()
	}
	for _, fails := range []int{1, 2} { // the first read, or the one that has to confirm a difference
		n := 0
		s.checkRemote(context.Background(), func() (tmremote.State, error) {
			if n++; n == fails {
				return tmremote.State{}, errors.New("no answer")
			}
			return state(-6, -20), nil
		}, "UFX", 0)
		s.rms.stateOf = "UFX"
		if c := s.remoteCheck(); c == nil || !c.Pending || c.Asked {
			t.Errorf("a check whose read %d failed gave %+v", fails, c)
		}
	}
	if c := run(state(-10, -20.05)); c.Compared != 4 || c.Different != 0 || c.Asked || c.Pending {
		t.Errorf("the same desk gave %+v", c)
	}
	if c := run(state(-6, -20), state(-5, -20)); c.Different != 0 || c.Asked || c.Pending {
		t.Errorf("a level being moved gave %+v", c)
	}
	if c := run(state(-6, -20), state(-6, -20)); c.Different != 1 || !c.Asked || !c.Pending {
		t.Errorf("a lost message gave %+v", c)
	}
	if c := run(state(-6, -20), state(-6, -20)); c.Different != 1 || c.Asked || c.Pending {
		t.Errorf("asked TotalMix again at once: %+v", c)
	}
}
