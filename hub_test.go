package main

import (
	"encoding/json"
	"github.com/n00bmax/RMEdiy/internal/hub"
	"testing"
	"time"

	"github.com/n00bmax/RMEdiy/internal/config"
	"github.com/n00bmax/RMEdiy/internal/totalmix"
)

func hubWithMirror(t *testing.T) *hub.Hub {
	t.Helper()
	was := totalmix.Main
	totalmix.Main = totalmix.NewTest(config.TotalMixModeGlobal)
	t.Cleanup(func() { totalmix.Main = was })
	for _, a := range []string{"/output/0/mute", "/output/1/mute", "/output/2/mute"} {
		totalmix.Main.TestFeed(a, []interface{}{int32(0)})
	}
	h := hub.New(time.Second)
	describeState(h)
	return h
}

func TestOverviewMonitorsFollowSecondaryMainOnlyForSubscribers(t *testing.T) {
	h := hubWithMirror(t)
	second := totalmix.NewTest(config.TotalMixModeGlobal)
	second.TestConfig().ID = "studio"
	second.TestOnline(true)
	t.Cleanup(totalmix.TestDesks(totalmix.Main, second))
	if p := second.MonitorPair(); p.Output != nil {
		t.Fatal("guessed a main output before assignment")
	}
	second.TestFeed("/controlroom/mainout", []interface{}{float32(2)})
	second.TestFeed("/controlroom/dim", []interface{}{float32(1)})
	second.TestFeed("/output/2/fader", []interface{}{float32(-17)})
	second.TestFeed("/level/out/2", []interface{}{float32(-21)})
	second.TestFeed("/level/out/3", []interface{}{float32(-22)})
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
			var pairs map[string]totalmix.MonitorPair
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
	second.TestOnline(false)
	if p := second.MonitorPair(); p != (totalmix.MonitorPair{}) {
		t.Fatal("offline monitor retained controls or readings")
	}
}
