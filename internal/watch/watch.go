// Package watch judges the channels the user asked to have watched, with no page open.
package watch

import (
	"encoding/json"
	"fmt"
	"github.com/n00bmax/RMEdiy/internal/hub"
	"math"
	"net/http"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/julienschmidt/httprouter"
	"github.com/n00bmax/RMEdiy/internal/auth"
	"github.com/n00bmax/RMEdiy/internal/desk"
	"github.com/n00bmax/RMEdiy/internal/httpjson"
	"github.com/n00bmax/RMEdiy/internal/store"
	"github.com/n00bmax/RMEdiy/internal/totalmix"
)

// Watches RMEdiy keeps running with no page open: a channel that has gone
// silent, one whose average has been high for a while, or a pair with one side
// louder than the other. The alerts on the
// Meters page belong to that page; these are for Home Assistant and for pages
// that were not open at the time.

const (
	maxWatches     = 32
	maxWatchEvents = 100
	watchTick      = 100 * time.Millisecond
	// A loud channel stays loud until its average has fallen this far, or music
	// around the limit would switch it on every beat.
	watchBack = 1.0
	// Under this average there is nothing to compare the sides of.
	watchQuiet = -60.0
)

type LevelWatch struct {
	ID      string   `json:"id"`
	Name    string   `json:"name"`
	Channel []string `json:"channels"` // one channel, or both sides of a pair
	Kind    string   `json:"kind"`     // silent, loud or balance
	DB      float64  `json:"db"`       // a level, or for balance a difference
	Seconds int      `json:"seconds"`
}

func (w LevelWatch) check() error {
	switch {
	case w.Name == "" || len(w.Name) > 60:
		return fmt.Errorf("a watch needs a name of up to 60 characters")
	case len(w.Channel) == 0 || len(w.Channel) > 2:
		return fmt.Errorf("a watch needs one channel, or the two sides of a pair")
	case w.Kind != "silent" && w.Kind != "loud" && w.Kind != "balance":
		return fmt.Errorf("kind is silent, loud or balance")
	case w.Kind == "balance" && len(w.Channel) != 2:
		return fmt.Errorf("balance needs the two sides of a pair")
	case w.Kind == "balance" && !(w.DB >= 0.5 && w.DB <= 24):
		return fmt.Errorf("db has to be from 0.5 to 24 for balance")
	case w.Kind != "balance" && !(w.DB >= -90 && w.DB <= 0):
		return fmt.Errorf("db has to be from -90 to 0")
	case w.Seconds < 2 || w.Seconds > 3600:
		return fmt.Errorf("seconds has to be from 2 to 3600")
	}
	for _, key := range w.Channel {
		if !desk.GroupMember.MatchString(key) {
			return fmt.Errorf("%q is not a channel", key)
		}
	}
	return nil
}

// WatchEvent is one watch that began or ended.
type WatchEvent struct {
	At   time.Time `json:"at"`
	Name string    `json:"name"`
	Text string    `json:"text"`
	On   bool      `json:"on"`
}

// watchState is what one watch has seen.
type watchState struct {
	watch  LevelWatch
	active bool
	since  time.Time
	// silent: when it was last heard. Zero until it has been looked at.
	heard time.Time
	// loud and balance: the power in each second, per side.
	second time.Time
	sums   []float64
	counts int
	past   [][]float64
	// Why it cannot be judged now, or "".
	problem string
}

type watchList struct {
	mu     sync.Mutex
	list   []*watchState
	events []WatchEvent
}

var All = &watchList{}

func watchPath() string { return filepath.Join(filepath.Dir(store.StatePath), "rmediy-watches.json") }

func (l *watchList) load() error {
	saved, err := store.ReadList[LevelWatch](watchPath())
	if err != nil {
		return err
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	l.list = nil
	for _, w := range saved {
		if w.check() == nil {
			l.list = append(l.list, &watchState{watch: w})
		}
	}
	return nil
}

func (l *watchList) saveLocked() error {
	out := make([]LevelWatch, 0, len(l.list))
	for _, s := range l.list {
		out = append(out, s.watch)
	}
	return store.WriteList(watchPath(), out)
}

// step takes one look at a watch. levels are the peaks, one for each side, and
// rms the averages; either is nil when it is not known now.
func (s *watchState) step(now time.Time, levels, rms []float64) {
	w := s.watch
	if w.Kind == "silent" {
		if levels == nil {
			s.reset("TotalMix sends no level for it")
			return
		}
		s.problem = ""
		if s.heard.IsZero() || slices.Max(levels) > w.DB {
			s.heard = now
		}
		s.set(now.Sub(s.heard) >= time.Duration(w.Seconds)*time.Second, now)
		return
	}
	if rms == nil {
		s.reset("needs TotalMix's RMS: set the Network Remote port in Setup")
		return
	}
	s.problem = ""
	if s.sums == nil {
		s.second, s.sums = now, make([]float64, len(rms))
	}
	for i, db := range rms {
		s.sums[i] += math.Pow(10, db/10)
	}
	s.counts++
	if now.Sub(s.second) < time.Second {
		return
	}
	for i := range s.sums {
		s.sums[i] /= float64(s.counts)
	}
	s.past = append(s.past, s.sums)
	if len(s.past) > w.Seconds {
		s.past = s.past[1:]
	}
	s.second, s.sums, s.counts = now, make([]float64, len(rms)), 0
	if len(s.past) < w.Seconds {
		return
	}
	means := make([]float64, len(rms))
	for i := range rms {
		for _, p := range s.past {
			means[i] += p[i] / float64(len(s.past))
		}
		means[i] = 10 * math.Log10(means[i])
	}
	value, limit, back := slices.Max(means), w.DB, watchBack
	if w.Kind == "balance" {
		// A pause has no sides.
		if value < watchQuiet {
			s.set(false, now)
			return
		}
		value, back = math.Abs(means[0]-means[1]), min(watchBack, w.DB/3)
	}
	if s.active {
		limit -= back
	}
	s.set(value > limit, now)
}

// reset forgets what was seen. Nothing is judged across a gap: a desk that was
// asleep was not silent.
func (s *watchState) reset(problem string) {
	*s = watchState{watch: s.watch, problem: problem}
}

func (s *watchState) set(on bool, now time.Time) {
	if on != s.active {
		s.active, s.since = on, now
	}
}

func (w LevelWatch) text(on bool) string {
	switch {
	case w.Kind == "silent" && on:
		return fmt.Sprintf("silent for %d s", w.Seconds)
	case w.Kind == "silent":
		return "has a signal again"
	case w.Kind == "balance" && on:
		return fmt.Sprintf("had one side over %g dB louder for %d s", w.DB, w.Seconds)
	case w.Kind == "balance":
		return "has both sides about equal again"
	case on:
		return fmt.Sprintf("averaged over %g dBFS for %d s", w.DB, w.Seconds)
	}
	return fmt.Sprintf("back under %g dBFS", w.DB)
}

// look takes one look at every watch, and says whether anything changed.
func (l *watchList) look(now time.Time, online bool, peaks map[string]float32, rms map[string][2]float32) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	changed := false
	for _, s := range l.list {
		levels, means := make([]float64, 0, 2), make([]float64, 0, 2)
		for _, key := range s.watch.Channel {
			if v, ok := peaks[key]; ok {
				levels = append(levels, float64(v))
			}
			if v, ok := rms[key]; ok {
				means = append(means, float64(v[0]))
			}
		}
		if !online || len(levels) < len(s.watch.Channel) {
			levels = nil
		}
		if !online || len(means) < len(s.watch.Channel) {
			means = nil
		}
		active, problem := s.active, s.problem
		s.step(now, levels, means)
		if s.active != active {
			text := s.watch.text(s.active)
			if s.problem != "" { // it did not get better, it is not known any more
				text = "cannot be judged now: " + s.problem
			}
			l.events = append(l.events, WatchEvent{now, s.watch.Name, text, s.active})
			l.events = l.events[max(0, len(l.events)-maxWatchEvents):]
		}
		changed = changed || s.active != active || s.problem != problem
	}
	return changed
}

func (l *watchList) empty() bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	return len(l.list) == 0
}

// Status goes out with the rest of the state.
func (l *watchList) Status() []map[string]interface{} {
	l.mu.Lock()
	defer l.mu.Unlock()
	out := []map[string]interface{}{}
	for _, s := range l.list {
		out = append(out, map[string]interface{}{
			"id": s.watch.ID, "name": s.watch.Name, "channels": s.watch.Channel, "kind": s.watch.Kind,
			"db": s.watch.DB, "seconds": s.watch.Seconds, "active": s.active, "since": httpjson.TimeOrNil(s.since),
			"problem": s.problem, "text": s.watch.text(true),
		})
	}
	return out
}

// StartLevelWatches runs the watches of the first TotalMix host.
func Start() error {
	err := All.load()
	go func() {
		for now := range time.Tick(watchTick) {
			if All.empty() || totalmix.Main == nil {
				continue
			}
			if All.look(now, totalmix.Main.Online(), totalmix.Main.Meters(), totalmix.Main.RmsSnapshot()) {
				hub.Invalidate(hub.Status)
			}
		}
	}()
	return err
}

// APIWatches lists the watches, and when they last began and ended.
func APIWatches(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	All.mu.Lock()
	events := append([]WatchEvent{}, All.events...)
	All.mu.Unlock()
	httpjson.Write(w, http.StatusOK, map[string]interface{}{"watches": All.Status(), "events": events})
}

// APIWatchSave makes a watch, or changes the one named by its id.
func APIWatchSave(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	if !auth.RequireAPIKey(w, r) {
		return
	}
	var watch LevelWatch
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10)).Decode(&watch); err != nil {
		httpjson.Error(w, http.StatusBadRequest, "invalid JSON request")
		return
	}
	watch.Name = strings.TrimSpace(watch.Name)
	if err := watch.check(); err != nil {
		httpjson.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	l := All
	l.mu.Lock()
	defer l.mu.Unlock()
	was := slices.Clone(l.list)
	at := slices.IndexFunc(l.list, func(s *watchState) bool { return s.watch.ID == watch.ID })
	switch {
	case watch.ID != "" && at < 0:
		httpjson.Error(w, http.StatusNotFound, "no such watch")
		return
	case watch.ID != "":
		l.list[at] = &watchState{watch: watch}
	case len(l.list) >= maxWatches:
		httpjson.Error(w, http.StatusBadRequest, fmt.Sprintf("there are already %d watches, which is the limit", maxWatches))
		return
	default:
		watch.ID = fmt.Sprintf("w%d", time.Now().UnixNano())
		l.list = append(l.list, &watchState{watch: watch})
	}
	if err := l.saveLocked(); err != nil {
		l.list = was
		httpjson.Error(w, http.StatusInternalServerError, err.Error())
		return
	}
	hub.Invalidate(hub.Status)
	httpjson.Write(w, http.StatusOK, watch)
}

func APIWatchDelete(w http.ResponseWriter, r *http.Request, p httprouter.Params) {
	if !auth.RequireAPIKey(w, r) {
		return
	}
	l := All
	l.mu.Lock()
	defer l.mu.Unlock()
	was := slices.Clone(l.list)
	l.list = slices.DeleteFunc(l.list, func(s *watchState) bool { return s.watch.ID == p.ByName("id") })
	if len(l.list) == len(was) {
		httpjson.Error(w, http.StatusNotFound, "no such watch")
		return
	}
	if err := l.saveLocked(); err != nil {
		l.list = was
		httpjson.Error(w, http.StatusInternalServerError, err.Error())
		return
	}
	hub.Invalidate(hub.Status)
	httpjson.Write(w, http.StatusOK, map[string]interface{}{"ok": true})
}
