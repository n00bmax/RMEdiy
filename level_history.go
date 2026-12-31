package main

import (
	"encoding/base64"
	"encoding/binary"
	"math"
	"net/http"
	"strconv"
	"sync"
	"time"

	"github.com/julienschmidt/httprouter"
	"github.com/n00bmax/RMEdiy/internal/httpjson"
)

// What every channel did in each second of the last half hour: the mean power of
// TotalMix's RMS and the highest peak. RMEdiy keeps it with no page open, so a
// page can show what happened before it was opened. In memory only.

const (
	levelHistorySeconds = 1800
	levelHistoryNone    = math.MinInt16 // nothing was reported in that second
)

type levelRow struct {
	rms, peak [levelHistorySeconds]int16 // tenths of a dB, by second
	power     float64
	n         int
}

type levelHistory struct {
	mu     sync.Mutex
	rows   map[string]*levelRow
	first  int64 // the first second that was kept
	last   int64 // the newest finished one
	second int64 // the one now being filled
}

var levelPast = &levelHistory{}

func tenths(db float64) int16 {
	if math.IsNaN(db) || db < -300 {
		return levelHistoryNone
	}
	return int16(math.Round(min(db, 300) * 10))
}

func (h *levelHistory) row(key string) *levelRow {
	r := h.rows[key]
	if r == nil {
		if h.rows == nil {
			h.rows = map[string]*levelRow{}
		}
		r = &levelRow{}
		for i := range r.rms {
			r.rms[i], r.peak[i] = levelHistoryNone, levelHistoryNone
		}
		h.rows[key] = r
	}
	return r
}

// add takes one frame of the averages, or none, and finishes a second when it is over.
// peaks gives the highest level of each channel since it was last asked. It is
// nil while TotalMix does not answer: the last levels it sent are then not levels.
func (h *levelHistory) add(now time.Time, rms map[string][2]float32, peaks func() map[string]float32) {
	h.mu.Lock()
	defer h.mu.Unlock()
	at := now.Unix()
	if at == h.second-1 { // two callers, and this one looked at the clock first
		at = h.second
	}
	if h.second == 0 {
		h.second, h.first, h.last = at, at, at-1
	}
	if at != h.second {
		h.finish(at, peaks())
	}
	for key, v := range rms {
		r := h.row(key)
		r.power += math.Pow(10, float64(v[0])/10)
		r.n++
	}
}

func (h *levelHistory) finish(at int64, peaks map[string]float32) {
	for key := range peaks {
		h.row(key)
	}
	// The clock was set back: what is kept no longer has a place.
	if at < h.second {
		h.rows, h.second, h.first, h.last = nil, at, at, at-1
		return
	}
	// Seconds that were slept through have no reading.
	blank := min(at-h.second-1, levelHistorySeconds)
	slot := h.second % levelHistorySeconds
	for key, r := range h.rows {
		r.rms[slot], r.peak[slot] = levelHistoryNone, levelHistoryNone
		if r.n > 0 {
			r.rms[slot] = tenths(10 * math.Log10(r.power/float64(r.n)))
		}
		if db, ok := peaks[key]; ok {
			r.peak[slot] = tenths(float64(db))
		}
		r.power, r.n = 0, 0
		for i := int64(1); i <= blank; i++ {
			r.rms[(h.second+i)%levelHistorySeconds], r.peak[(h.second+i)%levelHistorySeconds] = levelHistoryNone, levelHistoryNone
		}
	}
	h.last, h.second = at-1, at
}

// loudest is the highest level of a channel in the last finished seconds.
func (h *levelHistory) loudest(key string, seconds int64) float64 {
	h.mu.Lock()
	defer h.mu.Unlock()
	top := math.Inf(-1)
	if r := h.rows[key]; r != nil {
		for at := max(h.first, h.last-seconds+1); at <= h.last; at++ {
			for _, v := range []int16{r.rms[at%levelHistorySeconds], r.peak[at%levelHistorySeconds]} {
				if v != levelHistoryNone {
					top = max(top, float64(v)/10)
				}
			}
		}
	}
	return top
}

type levelSpan struct {
	RMS  string `json:"rms"`
	Peak string `json:"peak"`
}

// span is every channel from one second to the newest, as tenths of a dB in
// little endian 16 bit words.
func (h *levelHistory) span(from int64) (int64, int64, map[string]levelSpan) {
	h.mu.Lock()
	defer h.mu.Unlock()
	from = max(from, h.first, h.last-levelHistorySeconds+1)
	out := map[string]levelSpan{}
	if from > h.last {
		return from, h.last, out
	}
	pack := func(ring *[levelHistorySeconds]int16) string {
		b := make([]byte, 0, 2*(h.last-from+1))
		for s := from; s <= h.last; s++ {
			b = binary.LittleEndian.AppendUint16(b, uint16(ring[s%levelHistorySeconds]))
		}
		return base64.StdEncoding.EncodeToString(b)
	}
	for key, r := range h.rows {
		out[key] = levelSpan{pack(&r.rms), pack(&r.peak)}
	}
	return from, h.last, out
}

// peaksSince is the highest level of each channel since the last call, or nil
// while TotalMix does not answer. A level that did not change is not sent again,
// so the one now standing counts too.
func (s *TotalMixService) peaksSince() map[string]float32 {
	s.mu.Lock()
	defer s.mu.Unlock()
	top := s.tops
	s.tops = map[string]float32{}
	if !s.online {
		return nil
	}
	out := s.levelsLocked()
	for key, db := range out {
		if t, ok := top[key]; ok && t > db {
			out[key] = t
		}
	}
	return out
}

// StartLevelHistory keeps the levels of the first TotalMix host. This only ends the
// seconds. The averages come from keepRMS, each one once.
func StartLevelHistory() {
	go func() {
		for range time.Tick(100 * time.Millisecond) {
			if totalMix != nil {
				levelPast.add(time.Now(), nil, totalMix.peaksSince)
			}
		}
	}()
}

// keepRMS takes a frame of the averages as it arrives.
func (h *levelHistory) keepRMS(s *TotalMixService) {
	if totalMix != nil && s.totalMixCore == totalMix.totalMixCore {
		h.add(time.Now(), s.rmsSnapshot(), s.peaksSince)
	}
}

// APILevelHistory gives the last seconds, or all after the second named by since.
func APILevelHistory(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	now := time.Now().Unix()
	from := now - 60
	if v := r.URL.Query().Get("seconds"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 1 || n > levelHistorySeconds {
			httpjson.Error(w, http.StatusBadRequest, "seconds has to be from 1 to 1800")
			return
		}
		from = now - int64(n)
	}
	if v := r.URL.Query().Get("since"); v != "" {
		n, err := strconv.ParseInt(v, 10, 64)
		if err != nil {
			httpjson.Error(w, http.StatusBadRequest, "since has to be a second, as in last")
			return
		}
		from = n + 1
	}
	first, last, channels := levelPast.span(from)
	httpjson.Write(w, http.StatusOK, map[string]interface{}{"first": first, "last": last, "channels": channels})
}
