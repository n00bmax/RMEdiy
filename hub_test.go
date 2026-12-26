package main

import (
	"encoding/json"
	"testing"
	"time"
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
	totalMix = testService(TotalMixModeGlobal)
	t.Cleanup(func() { totalMix = was })
	for _, a := range []string{"/output/0/mute", "/output/1/mute", "/output/2/mute"} {
		totalMix.rememberControl(a, []interface{}{int32(0)}, "")
	}
	return NewHub(time.Second)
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
