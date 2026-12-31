package main

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/n00bmax/RMEdiy/internal/config"
)

type hubFrame struct {
	Type string            `json:"type"`
	Data []json.RawMessage `json:"data"`
}

// controlFrames drains a client and returns its control-mirror frames.
func controlFrames(t *testing.T, c *hubClient) []hubFrame {
	t.Helper()
	var out []hubFrame
	for {
		select {
		case raw := <-c.sendCh:
			var kind struct {
				Type string `json:"type"`
			}
			if err := json.Unmarshal(raw, &kind); err != nil {
				t.Fatal(err)
			}
			if kind.Type != topicControls && kind.Type != topicControls+"_patch" {
				continue
			}
			var f hubFrame
			if err := json.Unmarshal(raw, &f); err != nil {
				t.Fatal(err)
			}
			out = append(out, f)
		default:
			return out
		}
	}
}

func hubWithMirror(t *testing.T) *Hub {
	t.Helper()
	was := totalMix
	totalMix = testService(config.TotalMixModeGlobal)
	t.Cleanup(func() { totalMix = was })
	for _, a := range []string{"/output/0/mute", "/output/1/mute", "/output/2/mute"} {
		totalMix.rememberControl(a, []interface{}{int32(0)}, "")
	}
	return NewHub(time.Second)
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
	viewer, ordinary := newHubClient(h, nil), newHubClient(h, nil)
	viewer.monitors = true
	h.add(viewer)
	h.add(ordinary)
	h.flush(time.Now())
	for _, c := range []*hubClient{viewer, ordinary} {
		seen := false
		for len(c.sendCh) > 0 {
			var frame struct {
				Type string
				Data json.RawMessage
			}
			if err := json.Unmarshal(<-c.sendCh, &frame); err != nil {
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
		if seen != c.monitors {
			t.Fatalf("monitor subscription %t, received %t", c.monitors, seen)
		}
	}
	second.online = false
	if p := second.monitorPair(); p != (monitorPair{}) {
		t.Fatal("offline monitor retained controls or readings")
	}
}

func TestOneChangeSendsOneEntry(t *testing.T) {
	h := hubWithMirror(t)
	c := newHubClient(h, nil)
	c.delta = true
	h.add(c)
	now := time.Now()

	h.flush(now)
	if got := controlFrames(t, c); len(got) != 1 || got[0].Type != "controls" || len(got[0].Data) != 3 {
		t.Fatalf("a new client got %+v, want the whole mirror", got)
	}
	h.flush(now)
	if got := controlFrames(t, c); len(got) != 0 {
		t.Fatalf("an idle tick sent %+v", got)
	}
	h.InvalidateKey(topicControls, "/output/1/mute")
	h.flush(now)
	if got := controlFrames(t, c); len(got) != 1 || got[0].Type != "controls_patch" || len(got[0].Data) != 1 {
		t.Fatalf("one change sent %+v, want a patch of one", got)
	}
}

// A patch that is dropped must be made good, or the page stays wrong.
func TestADroppedPatchIsFollowedByTheWholeTopic(t *testing.T) {
	h := hubWithMirror(t)
	c := newHubClient(h, nil)
	c.delta = true
	h.add(c)
	now := time.Now()
	h.flush(now)
	controlFrames(t, c)

	for len(c.sendCh) < cap(c.sendCh) {
		c.sendCh <- []byte(`{"type":"filler"}`)
	}
	h.InvalidateKey(topicControls, "/output/1/mute")
	h.flush(now)
	controlFrames(t, c)
	h.flush(now)
	if got := controlFrames(t, c); len(got) != 1 || got[0].Type != "controls" {
		t.Fatalf("after a dropped patch the client got %+v, want the whole mirror", got)
	}
}

// A client that knows nothing of patches still ends up with every change.
func TestAClientWithoutDeltaGetsWholeFramesLessOften(t *testing.T) {
	h := hubWithMirror(t)
	c := newHubClient(h, nil)
	h.add(c)
	now := time.Now()
	h.flush(now)
	controlFrames(t, c)

	h.InvalidateKey(topicControls, "/output/1/mute")
	h.flush(now.Add(50 * time.Millisecond))
	if got := controlFrames(t, c); len(got) != 0 {
		t.Fatalf("sent %d frames inside the interval", len(got))
	}
	h.flush(now.Add(wholeInterval + time.Millisecond))
	if got := controlFrames(t, c); len(got) != 1 || got[0].Type != "controls" {
		t.Fatalf("the held change never arrived: %+v", got)
	}
}
