package hub

import (
	"encoding/json"
	"slices"
	"testing"
	"time"

	"github.com/n00bmax/RMEdiy/pkg/measure"
)

type hubFrame struct {
	Type string            `json:"type"`
	Data []json.RawMessage `json:"data"`
}

// controlFrames drains a client and returns its control-mirror frames.
func controlFrames(t *testing.T, c *Client) []hubFrame {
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
			if kind.Type != Controls && kind.Type != Controls+"_patch" {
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

// hubWithMirror has one keyed topic with three entries.
func hubWithMirror() *Hub {
	mirror := []string{"/output/0/mute", "/output/1/mute", "/output/2/mute"}
	h := New(time.Second)
	h.Topic(Controls, func() (interface{}, bool) { return mirror, true },
		func(keys map[string]struct{}) (interface{}, bool) {
			var changed []string
			for _, address := range mirror {
				if _, ok := keys[address]; ok {
					changed = append(changed, address)
				}
			}
			return changed, true
		})
	return h
}

func TestOneChangeSendsOneEntry(t *testing.T) {
	h := hubWithMirror()
	c := h.Join(Options{Delta: true})
	now := time.Now()

	h.Flush(now)
	if got := controlFrames(t, c); len(got) != 1 || got[0].Type != "controls" || len(got[0].Data) != 3 {
		t.Fatalf("a new client got %+v, want the whole mirror", got)
	}
	h.Flush(now)
	if got := controlFrames(t, c); len(got) != 0 {
		t.Fatalf("an idle tick sent %+v", got)
	}
	h.InvalidateKey(Controls, "/output/1/mute")
	h.Flush(now)
	if got := controlFrames(t, c); len(got) != 1 || got[0].Type != "controls_patch" || len(got[0].Data) != 1 {
		t.Fatalf("one change sent %+v, want a patch of one", got)
	}
}

// A patch that is dropped must be made good, or the page stays wrong.
func TestADroppedPatchIsFollowedByTheWholeTopic(t *testing.T) {
	h := hubWithMirror()
	c := h.Join(Options{Delta: true})
	now := time.Now()
	h.Flush(now)
	controlFrames(t, c)

	for len(c.sendCh) < cap(c.sendCh) {
		c.sendCh <- []byte(`{"type":"filler"}`)
	}
	h.InvalidateKey(Controls, "/output/1/mute")
	h.Flush(now)
	controlFrames(t, c)
	h.Flush(now)
	if got := controlFrames(t, c); len(got) != 1 || got[0].Type != "controls" {
		t.Fatalf("after a dropped patch the client got %+v, want the whole mirror", got)
	}
}

// A client that knows nothing of patches still ends up with every change.
func TestAClientWithoutDeltaGetsWholeFramesLessOften(t *testing.T) {
	h := hubWithMirror()
	c := h.Join(Options{})
	now := time.Now()
	h.Flush(now)
	controlFrames(t, c)

	h.InvalidateKey(Controls, "/output/1/mute")
	h.Flush(now.Add(50 * time.Millisecond))
	if got := controlFrames(t, c); len(got) != 0 {
		t.Fatalf("sent %d frames inside the interval", len(got))
	}
	h.Flush(now.Add(wholeInterval + time.Millisecond))
	if got := controlFrames(t, c); len(got) != 1 || got[0].Type != "controls" {
		t.Fatalf("the held change never arrived: %+v", got)
	}
}

func TestFeedsAreWantedOnlyWhileAPageShowsThem(t *testing.T) {
	h := New(0)
	h.Feed(Feed{Name: RMS, Wants: func(_ Options, s Shown) bool { return s.RMS }, Data: func(Shown) interface{} { return 1 }})
	a, b := h.Join(Options{}), h.Join(Options{})
	if got := h.Asked(); got.RMS || len(got.Bands) > 0 {
		t.Fatal("wanted before anybody asked")
	}
	a.Show(Shown{RMS: true, Cells: measure.Cells{Bands: []string{"pb/62", "pb/63"}}})
	b.Show(Shown{Cells: measure.Cells{Bands: []string{"pb/62", "1", "madi/65/0/ad/1", "pb/1"}}})
	if got := h.Asked(); !got.RMS || !slices.Equal(got.Bands, []string{"pb/62", "pb/63", "pb/1"}) {
		t.Errorf("got %+v", got)
	}
	// Only the page that shows the RMS is sent it.
	h.Invalidate(RMS)
	h.Flush(time.Now())
	if len(a.sendCh) != 1 || len(b.sendCh) != 0 {
		t.Errorf("%d frames to the page that shows it, %d to the other", len(a.sendCh), len(b.sendCh))
	}
	a.Leave()
	b.Show(Shown{})
	if got := h.Asked(); got.RMS || len(got.Bands) > 0 {
		t.Error("still wanted after the pages stopped")
	}
}

// A quick feed goes out alone: the rest keeps to the tick.
func TestFeedNowSendsOnlyThatFeed(t *testing.T) {
	h := hubWithMirror()
	c := &Client{sendCh: make(chan []byte, 8), stale: map[string]struct{}{}, wholeAt: map[string]time.Time{}}
	h.clients[c] = struct{}{}
	h.Feed(Feed{Name: "quick", Data: func(Shown) any { return 1 }, Wants: func(Options, Shown) bool { return true }})
	h.Invalidate("quick")
	h.Invalidate(Controls)
	h.flushOne("quick", time.Now())
	h.flushOne("quick", time.Now()) // nothing new
	if len(c.sendCh) != 1 {
		t.Fatalf("%d frames, want the feed once", len(c.sendCh))
	}
	if _, waits := h.dirty[Controls]; !waits {
		t.Error("the rest no longer waits for its tick")
	}
}
