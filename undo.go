package main

import (
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/julienschmidt/httprouter"
	"github.com/n00bmax/RMEdiy/internal/adi"
	"github.com/n00bmax/RMEdiy/internal/auth"
	"github.com/n00bmax/RMEdiy/internal/httpjson"
)

// Undo for what was changed in the console.
//
// The console names itself and, for a change made of several writes, the step
// they belong to. What a request changes is recorded where the write leaves, so
// the value before it is the one the device really had. Changes from anywhere
// else carry no such name and are not recorded: they are somebody else's.
//
// A TotalMix snapshot is not covered, because it changes the desk without
// saying what it was before. The lists are in memory and end with the server.

const (
	undoPageHeader  = "X-RMEdiy-Page"
	undoStepHeader  = "X-RMEdiy-Step"
	undoLabelHeader = "X-RMEdiy-Label"

	maxUndoSteps = 100
	maxUndoPages = 32
	// Writes of one control closer together than this are one drag.
	undoDragGap = time.Second
	undoRiseDB  = 12
	// How much of a step the list shows.
	undoShown = 6
)

// undoEntry is one setting of a step. For the ADI-2 the values are raw.
type undoEntry struct {
	Device  string // the TotalMix host, or "" for the ADI-2
	Address string // the OSC address, or "3.12"
	Param   [2]int
	From    float64
	To      float64
}

func (e undoEntry) same(o undoEntry) bool { return e.Device == o.Device && e.Address == o.Address }

type undoStep struct {
	ID      string
	Label   string
	At      time.Time
	Named   bool // the console said which writes belong together
	Entries []undoEntry
}

type undoLists struct {
	undo, redo []*undoStep
	used       time.Time
}

type undoStore struct {
	mu    sync.Mutex
	pages map[string]*undoLists
	next  int
}

var consoleUndo undoStore

func (st *undoStore) page(id string) *undoLists {
	if st.pages == nil {
		st.pages = map[string]*undoLists{}
	}
	p := st.pages[id]
	if p == nil {
		if len(st.pages) >= maxUndoPages {
			oldest := ""
			for k, v := range st.pages {
				if oldest == "" || v.used.Before(st.pages[oldest].used) {
					oldest = k
				}
			}
			delete(st.pages, oldest)
		}
		p = &undoLists{}
		st.pages[id] = p
	}
	p.used = time.Now()
	return p
}

// undoRecorder adds what one request changes to its page's list.
type undoRecorder struct {
	store       *undoStore
	page        string
	step, label string
}

// recorderFor is nil when the request did not come from a console page.
func recorderFor(r *http.Request) *undoRecorder {
	page := r.Header.Get(undoPageHeader)
	if r.Method != http.MethodPost || page == "" || len(page) > 64 {
		return nil
	}
	step := r.Header.Get(undoStepHeader)
	if len(step) > 64 {
		step = ""
	}
	label, err := url.PathUnescape(r.Header.Get(undoLabelHeader))
	if err != nil || len(label) > 200 {
		label = ""
	}
	return &undoRecorder{store: &consoleUndo, page: page, step: step, label: label}
}

func isSwitchValue(v float64) bool { return v == 0 || v == 1 }

func (rec *undoRecorder) note(e undoEntry, now time.Time) {
	if rec == nil {
		return
	}
	rec.store.mu.Lock()
	defer rec.store.mu.Unlock()
	p := rec.store.page(rec.page)

	var step *undoStep
	if rec.step != "" {
		for _, s := range p.undo {
			if s.Named && s.ID == rec.step {
				step = s
			}
		}
	} else if len(p.undo) > 0 {
		last := p.undo[len(p.undo)-1]
		if !last.Named && now.Sub(last.At) < undoDragGap && last.Entries[0].same(e) &&
			!(isSwitchValue(e.From) && isSwitchValue(e.To)) {
			step = last
		}
	}
	if step == nil {
		if e.From == e.To {
			return
		}
		step = &undoStep{ID: rec.step, Label: rec.label, Named: rec.step != ""}
		if step.ID == "" {
			rec.store.next++
			step.ID = fmt.Sprintf("a%d", rec.store.next)
		}
		p.undo = append(p.undo, step)
		if len(p.undo) > maxUndoSteps {
			p.undo = slices.Delete(p.undo, 0, len(p.undo)-maxUndoSteps)
		}
	}
	p.redo = nil
	step.At = now
	if i := slices.IndexFunc(step.Entries, e.same); i >= 0 {
		step.Entries[i].To = e.To
		return
	}
	if e.From != e.To {
		step.Entries = append(step.Entries, e)
	}
}

// recorded is the same mixer, noting what is changed through it.
func (s *TotalMixService) recorded(rec *undoRecorder) *TotalMixService {
	if s == nil || rec == nil {
		return s
	}
	return &TotalMixService{totalMixCore: s.totalMixCore, rec: rec}
}

// valueOf is what the mirror holds. A send TotalMix has not reported is closed.
func (s *TotalMixService) valueOf(address string) (float64, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	if control := s.controls[address]; control != nil {
		v, ok := mirroredNumber(control)
		return float64(v), ok
	}
	if strings.HasPrefix(address, "/mix/") {
		if strings.HasSuffix(address, "/fader") {
			return float64(totalMixOffDB), true
		}
		return 0, true
	}
	return 0, false
}

func adiRawValue(address, index int) (int, bool) {
	return adi.StatusValue(address, index)
}

// sendRecorded writes one ADI-2 setting and notes it for rec. Choosing an EQ
// preset is left out: it loads the preset over the bands, and choosing the
// earlier number would not bring the earlier bands back.
func sendRecorded(rec *undoRecorder, meta adi.ParamMeta, raw int) error {
	before, known := adiRawValue(meta.Address, meta.Index)
	if err := adi.SendCommand(meta.Address, meta.Index, raw); err != nil {
		return err
	}
	if known && meta.Name != "EQ Preset Select" {
		rec.note(undoEntry{Address: fmt.Sprintf("%d.%d", meta.Address, meta.Index),
			Param: [2]int{meta.Address, meta.Index}, From: float64(before), To: float64(raw)}, time.Now())
	}
	return nil
}

func (e undoEntry) current() (float64, bool) {
	if e.Device == "" {
		v, ok := adiRawValue(e.Param[0], e.Param[1])
		return float64(v), ok
	}
	s := totalMixByID(e.Device)
	if s == nil || !s.Enabled() {
		return 0, false
	}
	return s.valueOf(e.Address)
}

func (e undoEntry) write(v float64) error {
	if e.Device == "" {
		return adi.SendCommand(e.Param[0], e.Param[1], int(v))
	}
	s := totalMixByID(e.Device)
	if s == nil {
		return fmt.Errorf("that TotalMix is not configured any more")
	}
	return s.SetControl(e.Address, float32(v))
}

func (e undoEntry) isLevel() bool {
	return e.Device != "" && (strings.HasSuffix(e.Address, "/volume") || strings.HasSuffix(e.Address, "/fader"))
}

// matches says whether a is still b, allowing for the rounding a device does to
// what it was sent.
func (e undoEntry) matches(a, b float64) bool {
	if e.Device == "" {
		return a == b
	}
	if e.isLevel() && a <= float64(totalMixMinDB) && b <= float64(totalMixMinDB) {
		return true
	}
	return math.Abs(a-b) <= math.Max(0.011, 0.005*math.Abs(b))
}

// rank orders the writes of a step: what makes it quieter first, then what decides the
// meaning of the rest, and what makes it louder last (desk_writes.go).
func (e undoEntry) rank(to float64) int {
	now, known := e.current()
	if e.Device != "" {
		return 2 * writeStep(e.Address, now, known, to)
	}
	meta, _ := adi.LookupParam(e.Param[0], e.Param[1])
	switch {
	case e.Param[0] == 12:
		return 2*stepShape - 1
	case meta.Name == "Volume":
		return 2 * writeStep("/volume", now, known, to)
	case meta.Name == "Mute" || meta.Name == "Dim":
		return 2 * writeStep("/mute", now, known, to)
	}
	return 2 * stepShape
}

// undoValue is one setting as the console shows it, in display units.
type undoValue struct {
	Device  string  `json:"device,omitempty"`
	Address string  `json:"address"`
	From    float64 `json:"from"`
	To      float64 `json:"to"`
}

func (e undoEntry) shown(v float64) float64 {
	if e.Device == "" {
		if meta, ok := adi.LookupParam(e.Param[0], e.Param[1]); ok {
			return meta.Display(int(v))
		}
	}
	return v
}

func (e undoEntry) value(from, to float64) undoValue {
	return undoValue{Device: e.Device, Address: e.Address, From: e.shown(from), To: e.shown(to)}
}

type undoStepView struct {
	ID      string      `json:"id"`
	Label   string      `json:"label,omitempty"`
	At      time.Time   `json:"at"`
	Count   int         `json:"count"`
	Changes []undoValue `json:"changes"`
}

// changed is a step's entries that ended somewhere else than they began.
func (s *undoStep) changed() []undoEntry {
	out := []undoEntry{}
	for _, e := range s.Entries {
		if math.Abs(e.From-e.To) > 1e-4 {
			out = append(out, e)
		}
	}
	return out
}

func (st *undoStore) view(page string) map[string]interface{} {
	st.mu.Lock()
	defer st.mu.Unlock()
	p := st.page(page)
	list := func(steps []*undoStep) []undoStepView {
		out := []undoStepView{}
		for _, s := range slices.Backward(steps) {
			changes := s.changed()
			if len(changes) == 0 { // a drag that came back to where it began
				continue
			}
			v := undoStepView{ID: s.ID, Label: s.Label, At: s.At, Count: len(changes)}
			for _, e := range changes[:min(len(changes), undoShown)] {
				v.Changes = append(v.Changes, e.value(e.From, e.To))
			}
			out = append(out, v)
		}
		return out
	}
	return map[string]interface{}{"undo": list(p.undo), "redo": list(p.redo)}
}

// undoReason is why a step is not carried out without being asked for twice.
type undoReason struct {
	Why string `json:"why"` // changed, phantom, rise, or snapshot
	undoValue
}

type undoWrite struct {
	entry undoEntry
	value float64
}

// plan is what taking a step back, or doing it again, has to write, and what
// speaks against doing so unasked.
func (s *undoStep) plan(redo bool) ([]undoWrite, []undoReason, error) {
	writes := []undoWrite{}
	reasons := []undoReason{}
	snapshot := false
	for _, e := range s.changed() {
		target, left := e.From, e.To
		if redo {
			target, left = left, target
		}
		now, known := e.current()
		if e.Device != "" {
			if err := totalMixByID(e.Device).answering(); err != nil {
				return nil, nil, err
			}
		}
		if !known {
			return nil, nil, fmt.Errorf("the device is not reporting this setting now")
		}
		if e.Device != "" && !snapshot && totalMixByID(e.Device).snapshotLoaded.Load() {
			snapshot = true
			reasons = append(reasons, undoReason{Why: "snapshot"})
		}
		if math.Abs(now-target) < 1e-4 {
			// Written all the same after a snapshot: the mirror may be wrong.
			if snapshot {
				writes = append(writes, undoWrite{e, target})
			}
			continue
		}
		if !e.matches(now, left) {
			reasons = append(reasons, undoReason{"changed", e.value(now, target)})
		}
		if e.Device != "" && strings.HasSuffix(e.Address, "/48v") && target > 0.5 {
			reasons = append(reasons, undoReason{"phantom", e.value(now, target)})
		}
		if e.rises(now, target) {
			reasons = append(reasons, undoReason{"rise", e.value(now, target)})
		}
		writes = append(writes, undoWrite{e, target})
	}
	slices.SortStableFunc(writes, func(a, b undoWrite) int { return a.entry.rank(a.value) - b.entry.rank(b.value) })
	return writes, reasons, nil
}

func (e undoEntry) rises(now, target float64) bool {
	if e.Device == "" {
		meta, _ := adi.LookupParam(e.Param[0], e.Param[1])
		return meta.Name == "Volume" && meta.Display(int(target))-meta.Display(int(now)) > undoRiseDB
	}
	return e.isLevel() && target-math.Max(now, float64(totalMixMinDB)) > undoRiseDB
}

// APIUndoList is what a page can take back and do again, the next one first.
func APIUndoList(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	page := r.Header.Get(undoPageHeader)
	if page == "" || len(page) > 64 {
		httpjson.Write(w, http.StatusOK, map[string]interface{}{"undo": []undoStepView{}, "redo": []undoStepView{}})
		return
	}
	httpjson.Write(w, http.StatusOK, consoleUndo.view(page))
}

// APIUndo takes back the named step, or does it again. The step has to be the
// next one, so a press never undoes something other than what was on the button.
func APIUndo(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	if !auth.RequireAPIKey(w, r) {
		return
	}
	page := r.Header.Get(undoPageHeader)
	if page == "" || len(page) > 64 {
		httpjson.Error(w, http.StatusBadRequest, undoPageHeader+" is missing: undo covers the changes of one browser")
		return
	}
	var req struct {
		Step    string `json:"step"`
		Redo    bool   `json:"redo"`
		Confirm bool   `json:"confirm"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<10)).Decode(&req); err != nil {
		httpjson.Error(w, http.StatusBadRequest, "invalid JSON request")
		return
	}
	recallMu.Lock()
	defer recallMu.Unlock()
	step := consoleUndo.top(page, req.Redo)
	if step == nil || step.ID != req.Step {
		httpjson.Error(w, http.StatusConflict, "that is not the next step any more")
		return
	}
	writes, reasons, err := step.plan(req.Redo)
	if err != nil {
		httpjson.Error(w, http.StatusConflict, err.Error())
		return
	}
	if len(reasons) > 0 && !req.Confirm {
		httpjson.Write(w, http.StatusOK, map[string]interface{}{
			"ok": false, "count": len(reasons), "confirm": reasons[:min(len(reasons), undoShown)]})
		return
	}
	for i, one := range writes {
		if err := one.entry.write(one.value); err != nil {
			// The step stays where it is, so the rest can be tried again.
			httpjson.Error(w, http.StatusBadGateway, fmt.Sprintf("stopped after %d of %d, at %s: %v", i, len(writes), one.entry.Address, err))
			return
		}
		if i%16 == 15 {
			time.Sleep(5 * time.Millisecond) // UDP has no flow control
		}
	}
	consoleUndo.move(page, req.Step, req.Redo)
	httpjson.Write(w, http.StatusOK, map[string]interface{}{"ok": true, "written": len(writes)})
}

// top is a copy of the next step, past those that changed nothing.
func (st *undoStore) top(page string, redo bool) *undoStep {
	st.mu.Lock()
	defer st.mu.Unlock()
	p := st.page(page)
	list := p.undo
	if redo {
		list = p.redo
	}
	for _, s := range slices.Backward(list) {
		if len(s.changed()) > 0 {
			c := *s
			c.Entries = slices.Clone(s.Entries)
			return &c
		}
	}
	return nil
}

// move puts a step that was carried out on the other list.
func (st *undoStore) move(page, id string, redo bool) {
	st.mu.Lock()
	defer st.mu.Unlock()
	p := st.page(page)
	from, to := &p.undo, &p.redo
	if redo {
		from, to = to, from
	}
	i := slices.IndexFunc(*from, func(s *undoStep) bool { return s.ID == id })
	if i < 0 {
		return
	}
	step := (*from)[i]
	*from = slices.Delete(*from, i, i+1)
	// Writes that come later must not join a step that was already moved.
	step.At = time.Time{}
	*to = append(*to, step)
}
