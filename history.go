package main

import (
	"math"
	"net/http"
	"regexp"
	"sync"
	"time"

	"github.com/julienschmidt/httprouter"
	"github.com/n00bmax/RMEdiy/internal/httpjson"
)

// The last changes to the desk, whoever made them. Kept in memory only: it
// answers "what just moved", and nothing on the OSC path may wait for a file.

const (
	historySize = 300
	// One drag is one entry.
	historyMerge = 3 * time.Second
	// More changes than this, each close behind the last, is a snapshot or a
	// scene. It becomes one entry, or it would push everything else out.
	historyBulk    = 40
	historyBulkGap = 300 * time.Millisecond
)

var historyWants = regexp.MustCompile(`^/(` +
	`(input|playback|output)/\d+/([a-z0-9]+/)?[a-z0-9]+|` +
	`mix/(in|pb)/\d+/\d+/(fader|balpan|solo)|` +
	`(controlroom|reverb|echo)/[a-z0-9]+|(mute|solo|fader)group/\d|globalmute|globalsolo|snapshot/load/\d)$`)

// Membership and colour come along with other changes and are not settings
// anyone turned.
var historySkips = regexp.MustCompile(`/(groupflags|color|name|stereo)$`)

type DeskChange struct {
	At      time.Time `json:"at"`
	Address string    `json:"address,omitempty"`
	From    float32   `json:"from"`
	To      float32   `json:"to"`
	By      string    `json:"by"`
	// Count is set on an entry that stands for many changes at once.
	Count int `json:"count,omitempty"`
}

type deskHistory struct {
	mu      sync.Mutex
	changes []DeskChange
	burst   int // entries of the run now arriving
	last    time.Time
}

func (h *deskHistory) note(address string, from, to float32, by string, now time.Time) {
	if math.Abs(float64(from-to)) < 0.005 || !historyWants.MatchString(address) || historySkips.MatchString(address) {
		return
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	if now.Sub(h.last) > historyBulkGap {
		h.burst = 0
	}
	h.last = now
	if n := len(h.changes); n > 0 && h.burst > historyBulk {
		h.changes[n-1].Count++
		h.changes[n-1].At = now
		return
	}
	for i := len(h.changes) - 1; i >= 0; i-- {
		c := &h.changes[i]
		if now.Sub(c.At) > historyMerge {
			break
		}
		// The first writer keeps the entry: TotalMix repeats what it was sent.
		if c.Address == address {
			c.To, c.At = to, now
			return
		}
	}
	h.changes = append(h.changes, DeskChange{At: now, Address: address, From: from, To: to, By: by})
	h.burst++
	if h.burst > historyBulk {
		h.changes = append(h.changes[:len(h.changes)-h.burst], DeskChange{At: now, By: by, Count: h.burst})
	}
	if extra := len(h.changes) - historySize; extra > 0 {
		h.changes = append([]DeskChange(nil), h.changes[extra:]...)
	}
}

// list is the changes, newest first.
func (h *deskHistory) list() []DeskChange {
	h.mu.Lock()
	defer h.mu.Unlock()
	out := make([]DeskChange, 0, len(h.changes))
	for i := len(h.changes) - 1; i >= 0; i-- {
		out = append(out, h.changes[i])
	}
	return out
}

// APIHistory lists the last changes to one desk.
func APIHistory(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	device := sceneDevice(w, r)
	if device == nil {
		return
	}
	httpjson.Write(w, http.StatusOK, map[string]interface{}{"changes": device.history.list()})
}
