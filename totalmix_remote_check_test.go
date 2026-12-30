package main

import (
	"context"
	"testing"

	"github.com/n00bmax/RMEdiy/internal/tmremote"
)

func TestRemoteCheckFindsOnlyWhatStaysDifferent(t *testing.T) {
	s := NewTotalMixService(TotalMixConfig{Mode: TotalMixModeGlobal, RMSPort: 7009, Enabled: true})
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
	if c := run(state(-10, -20.05)); c.Compared != 4 || c.Different != 0 || c.Asked {
		t.Errorf("the same desk gave %+v", c)
	}
	if c := run(state(-6, -20), state(-5, -20)); c.Different != 0 || c.Asked {
		t.Errorf("a level being moved gave %+v", c)
	}
	if c := run(state(-6, -20), state(-6, -20)); c.Different != 1 || !c.Asked {
		t.Errorf("a lost message gave %+v", c)
	}
	if c := run(state(-6, -20), state(-6, -20)); c.Different != 1 || c.Asked {
		t.Errorf("asked TotalMix again at once: %+v", c)
	}
}
