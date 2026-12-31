package main

import (
	"encoding/json"
	"math"
	"net/http"
	"sort"
	"sync"
	"time"

	"github.com/julienschmidt/httprouter"
	"github.com/n00bmax/RMEdiy/internal/httpjson"
)

// Console render statistics.
//
// "The meters feel laggy" is not something that can be settled from the
// server side: the levels leaving here can be perfectly timely while the page
// still stutters, and the reverse is just as possible. So the console
// measures itself - how often a frame actually runs, how long the paint takes,
// and how stale the newest data was when it was painted - and posts a summary
// here every couple of seconds. GET /api/console/stats then shows what the
// browser is really doing, which is the only honest way to tell a slow
// renderer from a slow source.
//
// This is diagnostics, not state: it is kept in memory, bounded, and dropped
// when a page stops reporting.

type ConsoleStats struct {
	// Identity and context.
	Client string `json:"client"`
	// AssetVersion is the hash of the app.js the page loaded. Compared with
	// the server's own below, so a tab running a stale build is obvious.
	AssetVersion string `json:"asset_version,omitempty"`
	View         string `json:"view"`
	Agent        string `json:"user_agent,omitempty"`

	// Frame cadence, measured across the reporting window.
	Frames        int     `json:"frames"`
	WindowMS      float64 `json:"window_ms"`
	FPS           float64 `json:"fps"`
	FrameP50MS    float64 `json:"frame_p50_ms"`
	FrameP95MS    float64 `json:"frame_p95_ms"`
	FrameWorstMS  float64 `json:"frame_worst_ms"`
	LongFrames    int     `json:"long_frames"`
	PaintP50MS    float64 `json:"paint_p50_ms"`
	PaintP95MS    float64 `json:"paint_p95_ms"`
	PaintWorstMS  float64 `json:"paint_worst_ms"`
	DroppedFrames int     `json:"dropped_frames"`

	// How fresh the data was. DataAge is the age of the newest meter frame at
	// paint time, so a high value with a healthy FPS means the source is slow,
	// not the renderer.
	MeterFrames  int     `json:"meter_frames"`
	MeterHz      float64 `json:"meter_hz"`
	DataAgeP50MS float64 `json:"data_age_p50_ms"`
	DataAgeMaxMS float64 `json:"data_age_max_ms"`

	// Socket health, as the page sees it.
	SocketOpen bool      `json:"socket_open"`
	Reconnects int       `json:"reconnects"`
	Channels   int       `json:"channels"`
	MeterKeys  int       `json:"meter_keys"`
	ReportedAt time.Time `json:"reported_at"`

	// Closing is sent as the page unloads, and removes it from the list.
	Closing bool `json:"closing,omitempty"`
}

var consoleStats = struct {
	sync.RWMutex
	byClient map[string]ConsoleStats
}{byClient: map[string]ConsoleStats{}}

// consoleStatsTTL drops a page that has stopped reporting, so a stale tab
// from an hour ago does not sit in the output looking current.
const consoleStatsTTL = 30 * time.Second

// APIConsoleStatsReport takes one report from a console page.
//
// Deliberately unauthenticated and not a device write: it changes nothing on
// any hardware, and requiring a key here would mean the diagnostics stopped
// working in exactly the setup most likely to need them.
func APIConsoleStatsReport(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	var in ConsoleStats
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192)).Decode(&in); err != nil {
		http.Error(w, "invalid stats body: "+err.Error(), http.StatusBadRequest)
		return
	}
	if in.Client == "" {
		http.Error(w, "stats body needs a client id", http.StatusBadRequest)
		return
	}
	if in.Closing {
		consoleStats.Lock()
		delete(consoleStats.byClient, in.Client)
		consoleStats.Unlock()
		w.WriteHeader(http.StatusNoContent)
		return
	}
	in.ReportedAt = time.Now()
	if in.Agent == "" {
		in.Agent = r.UserAgent()
	}

	consoleStats.Lock()
	if _, known := consoleStats.byClient[in.Client]; known || len(consoleStats.byClient) < 64 {
		consoleStats.byClient[in.Client] = in
	}
	for id, s := range consoleStats.byClient {
		if time.Since(s.ReportedAt) > consoleStatsTTL {
			delete(consoleStats.byClient, id)
		}
	}
	consoleStats.Unlock()

	w.WriteHeader(http.StatusNoContent)
}

// serverStarted is when this process came up. A restart is the thing most
// often mistaken for a bug on this page - a console that reconnected and lost
// its history looks like a console that stopped working - so the uptime is
// worth saying out loud.
var serverStarted = time.Now()

// APIConsoleStats serves what the open console pages last reported.
func APIConsoleStats(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	consoleStats.RLock()
	pages := make([]ConsoleStats, 0, len(consoleStats.byClient))
	for _, s := range consoleStats.byClient {
		if time.Since(s.ReportedAt) <= consoleStatsTTL {
			pages = append(pages, s)
		}
	}
	consoleStats.RUnlock()

	sort.Slice(pages, func(i, j int) bool {
		return pages[i].ReportedAt.After(pages[j].ReportedAt)
	})

	current := AssetVersion()
	// An empty version is a page old enough not to report one, which makes
	// it stale by definition - counting it as fine is how a browser running
	// yesterday's JavaScript gets mistaken for a renderer that is too slow.
	stale := 0
	for _, p := range pages {
		if p.AssetVersion != current {
			stale++
		}
	}

	// A page too old to carry the reporting code reports nothing at all, so it
	// is counted as neither a page nor a stale page - the open browser shows
	// up only as a websocket client. Comparing the two is the one way to see
	// it: 2 browser sockets and 0 reporting pages means cached JavaScript. A page
	// that has just opened has had no time to report yet and does not count.
	cached := 0
	if hub != nil {
		if b := hub.Stats().Settled; b > len(pages) {
			cached = b - len(pages)
		}
	}

	out := map[string]interface{}{
		"pages":          pages,
		"count":          len(pages),
		"asset_version":  current,
		"started_at":     serverStarted.Format(time.RFC3339),
		"uptime_seconds": int(time.Since(serverStarted).Seconds()),
		"stale_pages":    stale,
		"cached_pages":   cached,
		// The server's half of the same question: a page that paints fine
		// but is being starved by the hub looks identical, from the page, to
		// a page whose renderer is slow.
		"hub": hubStatsOrNil(),
		"stale_note": "a stale page is running an older app.js; reload it " +
			"(ctrl-shift-R) before trusting anything it reports",
		"cached_note": "cached_pages counts browser websockets that never " +
			"report at all - a page cached from before the reporting code " +
			"existed. It is invisible in stale_pages. Hard-reload it.",
		"note": "frame_* is how often the page painted; paint_* is how long a " +
			"paint took; data_age_* is how stale the newest meter frame was " +
			"when painted. High data_age with healthy fps means the source " +
			"is slow, not the renderer.",
	}

	// The source rate, alongside, so both halves are in one answer: the page
	// can only be as fresh as what reaches it.
	if svc := totalMixFor(r); svc != nil {
		rate, window := svc.LevelRate()
		keys := len(svc.Meters())
		source := map[string]interface{}{
			"level_messages": svc.levelMessages.Load(),
			"meter_keys":     keys,
			// A rate, not just a counter. Every measurement of the source
			// in this repo had to poll level_messages twice and subtract,
			// and the meter settings sheet told people to read a meter_hz
			// that was never served - so the figure quoted there went
			// uncorrected for a long time while being wrong by more than
			// a decade (it said 1.5 Hz a channel; it is about 20).
			"level_rate_hz": round1(rate),
			"rate_window_s": round1(window),
		}
		// Per channel, which is the number a meter is actually read at.
		// Averaged over the keys that exist, so it describes the desk
		// rather than any one channel - a silent channel and a busy one
		// do not arrive at the same rate.
		if keys > 0 {
			source["meter_hz"] = round1(rate / float64(keys))
		}
		out["source"] = source
	}

	httpjson.Write(w, http.StatusOK, out)
}

// hubStatsOrNil reports the websocket fan-out counters when a hub is running.
func hubStatsOrNil() interface{} {
	if hub == nil {
		return nil
	}
	return hub.Stats()
}

// round1 keeps a rate readable: these are measurements, not identities, and
// a figure like 20.766666666666666 invites a precision that is not there.
func round1(v float64) float64 {
	return math.Round(v*10) / 10
}
