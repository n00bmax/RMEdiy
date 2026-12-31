package main

import (
	"encoding/json"
	"github.com/n00bmax/RMEdiy/internal/hub"
	"testing"
	"time"

	"github.com/n00bmax/RMEdiy/internal/config"
)

func hubWithMirror(t *testing.T) *hub.Hub {
	t.Helper()
	was := totalMix
	totalMix = testService(config.TotalMixModeGlobal)
	t.Cleanup(func() { totalMix = was })
	for _, a := range []string{"/output/0/mute", "/output/1/mute", "/output/2/mute"} {
		totalMix.rememberControl(a, []interface{}{int32(0)}, "")
	}
	h := hub.New(time.Second)
	describeState(h)
	return h
}

func TestOverviewMonitorsFollowSecondaryMainOnlyForSubscribers(t *testing.T) {
	h := hubWithMirror(t)
	second := testService(config.TotalMixModeGlobal)
	second.cfg.ID = "studio"
	second.online = true
	totalMixesMu.Lock()
	old := totalMixes
	totalMixes = []*TotalMixService{totalMix, second}
	totalMixesMu.Unlock()
	t.Cleanup(func() {
		totalMixesMu.Lock()
		totalMixes = old
		totalMixesMu.Unlock()
	})
	if p := second.monitorPair(); p.Output != nil {
		t.Fatal("guessed a main output before assignment")
	}
	second.recordOSC("/controlroom/mainout", []interface{}{float32(2)})
	second.recordOSC("/controlroom/dim", []interface{}{float32(1)})
	second.recordOSC("/output/2/fader", []interface{}{float32(-17)})
	second.recordOSC("/level/out/2", []interface{}{float32(-21)})
	second.recordOSC("/level/out/3", []interface{}{float32(-22)})
	viewer, ordinary := h.Join(hub.Options{Monitors: true}), h.Join(hub.Options{})
	h.Flush(time.Now())
	for _, c := range []*hub.Client{viewer, ordinary} {
		seen := false
		for len(c.Frames()) > 0 {
			var frame struct {
				Type string
				Data json.RawMessage
			}
			if err := json.Unmarshal(<-c.Frames(), &frame); err != nil {
				t.Fatal(err)
			}
			if frame.Type != "monitors" {
				continue
			}
			seen = true
			var pairs map[string]monitorPair
			if err := json.Unmarshal(frame.Data, &pairs); err != nil {
				t.Fatal(err)
			}
			p := pairs["studio"]
			if len(pairs) != 1 || !p.Online || p.Output == nil || p.Output.Index != 2 || p.Output.Level != -17 ||
				p.Dim == nil || *p.Dim != 1 || p.Left == nil || *p.Left != -21 || p.Right == nil || *p.Right != -22 {
				t.Fatalf("wrong secondary monitor %s", frame.Data)
			}
		}
		if seen != c.Monitors {
			t.Fatalf("monitor subscription %t, received %t", c.Monitors, seen)
		}
	}
	second.online = false
	if p := second.monitorPair(); p != (monitorPair{}) {
		t.Fatal("offline monitor retained controls or readings")
	}
}
