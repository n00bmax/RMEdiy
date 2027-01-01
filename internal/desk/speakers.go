package desk

import (
	"encoding/json"
	"fmt"
	"github.com/n00bmax/RMEdiy/internal/hub"
	"math"
	"net/http"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/julienschmidt/httprouter"
	"github.com/n00bmax/RMEdiy/internal/adi"
	"github.com/n00bmax/RMEdiy/internal/auth"
	"github.com/n00bmax/RMEdiy/internal/devices"
	"github.com/n00bmax/RMEdiy/internal/httpjson"
	"github.com/n00bmax/RMEdiy/internal/store"
	"github.com/n00bmax/RMEdiy/internal/totalmix"
	"github.com/n00bmax/RMEdiy/pkg/osc"
)

// Speaker sets: several pairs, or a whole surround system, of which one plays.
// TotalMix knows a main out and a speaker B.
//
// A set is a list of outputs, of TotalMix and of the ADI-2. Choosing one mutes
// what only the other sets use and then opens its own, so for a moment nothing
// plays rather than both. What is wired to an output is not reported anywhere:
// the sets are what the user says they are. An output in no set is not written.

const (
	maxSpeakerSets   = 8
	maxSetSpeakers   = 24
	defaultDim       = 20
	speakerRoleLFE   = "LFE"
	speakerTolerance = 0.3 // dB, for the rounding a device does
)

type Speaker struct {
	Target string  `json:"target"` // "ch:out/6", or "adi:3" for Line Out
	Role   string  `json:"role,omitempty"`
	Trim   float64 `json:"trim"`
	// Swap says that the speaker is wired to the other side of its stereo output.
	Swap bool `json:"swap,omitempty"`
}

type SpeakerSet struct {
	ID       string    `json:"id"`
	Name     string    `json:"name"`
	Layout   string    `json:"layout,omitempty"`
	Speakers []Speaker `json:"speakers"`
	// Ref is a listening level to come back to.
	Ref *float64 `json:"ref,omitempty"`
	// SubOff keeps the subwoofer muted when the set is opened.
	SubOff bool `json:"sub_off,omitempty"`
}

type SpeakerConfig struct {
	Device string       `json:"device"`
	Sets   []SpeakerSet `json:"sets"`
	// Match carries the listening level over to the next set, with its trims.
	// Without it every set keeps the level it had.
	Match    bool    `json:"match"`
	DimDB    float64 `json:"dim_db"`
	Selected string  `json:"selected"`
}

// speakerDim is a dim RMEdiy did itself, by lowering the levels. It ends when a
// level is somewhere else than the dim left it.
type speakerDim struct {
	Set    string             `json:"set"`
	Before map[string]float64 `json:"-"`
	After  map[string]float64 `json:"after"`
}

var (
	speakerMu     sync.Mutex // the file and speakerDims
	speakerDims   = map[string]*speakerDim{}
	speakerTarget = regexp.MustCompile(`^(ch:out/(\d{1,4})|adi:([369]))$`)
	// adiAnswers is replaced in tests.
	adiAnswers = func() bool { return devices.AdiEntry().Online }
)

func speakerPath() string {
	return filepath.Join(filepath.Dir(store.StatePath), "rmediy-speakers.json")
}

func loadSpeakers(device string) (SpeakerConfig, error) {
	list, err := store.ReadList[SpeakerConfig](speakerPath())
	for _, c := range list {
		if c.Device == device {
			return c, err
		}
	}
	return SpeakerConfig{Device: device, Sets: []SpeakerSet{}, DimDB: defaultDim}, err
}

func saveSpeakers(c SpeakerConfig) error {
	list, err := store.ReadList[SpeakerConfig](speakerPath())
	if err != nil {
		return err
	}
	if at := slices.IndexFunc(list, func(o SpeakerConfig) bool { return o.Device == c.Device }); at >= 0 {
		list[at] = c
	} else {
		list = append(list, c)
	}
	return store.WriteList(speakerPath(), list)
}

func finite(v, low, high float64) bool { return !math.IsNaN(v) && v >= low && v <= high }

func (c *SpeakerConfig) check() error {
	if len(c.Sets) > maxSpeakerSets {
		return fmt.Errorf("there can be up to %d sets", maxSpeakerSets)
	}
	if !finite(c.DimDB, 1, 60) {
		return fmt.Errorf("dim goes from 1 to 60 dB")
	}
	ids := map[string]bool{}
	for i := range c.Sets {
		set := &c.Sets[i]
		set.Name = strings.TrimSpace(set.Name)
		if set.Name == "" || len(set.Name) > 40 {
			return fmt.Errorf("a set needs a name of up to 40 characters")
		}
		if set.ID == "" {
			set.ID = fmt.Sprintf("p%d", time.Now().UnixNano()+int64(i))
		}
		if ids[set.ID] {
			return fmt.Errorf("two sets have the id %q", set.ID)
		}
		ids[set.ID] = true
		if len(set.Speakers) == 0 || len(set.Speakers) > maxSetSpeakers {
			return fmt.Errorf("%s needs 1 to %d outputs", set.Name, maxSetSpeakers)
		}
		if set.Ref != nil && !finite(*set.Ref, -114.5, 6) {
			return fmt.Errorf("the reference level of %s is out of range", set.Name)
		}
		seen := map[string]bool{}
		for _, sp := range set.Speakers {
			if !speakerTarget.MatchString(sp.Target) {
				return fmt.Errorf("%q is not an output", sp.Target)
			}
			if seen[sp.Target] {
				return fmt.Errorf("%s has the same output twice", set.Name)
			}
			seen[sp.Target] = true
			if !finite(sp.Trim, -40, 12) || len(sp.Role) > 8 || len(set.Layout) > 16 {
				return fmt.Errorf("a trim in %s is out of range: -40 to +12 dB", set.Name)
			}
		}
	}
	if !ids[c.Selected] {
		c.Selected = ""
	}
	return nil
}

// onTotalMix says whether a set has an output of TotalMix. The ADI-2 mutes by itself.
func (c SpeakerConfig) onTotalMix() bool {
	for _, set := range c.Sets {
		for _, sp := range set.Speakers {
			if m := speakerTarget.FindStringSubmatch(sp.Target); m != nil && m[3] == "" {
				return true
			}
		}
	}
	return false
}

func (c SpeakerConfig) set(id string) (SpeakerSet, bool) {
	at := slices.IndexFunc(c.Sets, func(s SpeakerSet) bool { return s.ID == id })
	if at < 0 {
		return SpeakerSet{}, false
	}
	return c.Sets[at], true
}

func (s SpeakerSet) has(target string) bool {
	return slices.ContainsFunc(s.Speakers, func(sp Speaker) bool { return sp.Target == target })
}

// lead is the speaker the listening level is read from: the first that is not
// the subwoofer.
func (s SpeakerSet) lead() Speaker {
	for _, sp := range s.Speakers {
		if sp.Role != speakerRoleLFE {
			return sp
		}
	}
	return s.Speakers[0]
}

// --- one output, of either device ---------------------------------------------

func speakerValue(s *totalmix.Service, target, what string) (float64, bool) {
	m := speakerTarget.FindStringSubmatch(target)
	if m == nil {
		return 0, false
	}
	if m[3] != "" {
		meta, ok := adiSpeakerParam(m[3], what)
		raw, known := adiRawValue(meta.Address, meta.Index)
		return meta.Display(raw), ok && known && adiAnswers()
	}
	return s.ValueOf("/output/" + m[2] + "/" + what)
}

func adiSpeakerParam(address, what string) (adi.ParamMeta, bool) {
	index := 12 // Volume
	if what == "mute" {
		index = 15
	}
	return adi.LookupParam(atoiOr(address, -1), index)
}

// speakerFit is the level an output ends at when db is asked for.
func speakerFit(target string, db float64) float64 {
	m := speakerTarget.FindStringSubmatch(target)
	if m[3] != "" {
		meta, _ := adiSpeakerParam(m[3], "volume")
		db = min(max(db, meta.Min), meta.Max)
		return meta.Display(adi.Limit(meta.Address, meta.Index, meta.Raw(db)))
	}
	return float64(totalmix.LimitOutput(float32(min(max(db, float64(totalmix.MinDB)), float64(totalmix.MaxDB)))))
}

type speakerWrite struct {
	Target string
	What   string // "volume" or "mute"
	Value  float64
}

func writeSpeakers(s *totalmix.Service, writes []speakerWrite) error {
	// With no mute set yet the master of all mutes can be off. It has to be on for these.
	if s.MutesIdle() && slices.ContainsFunc(writes, func(w speakerWrite) bool {
		return w.What == "mute" && w.Value > 0.5 && !strings.HasPrefix(w.Target, "adi:")
	}) {
		if err := s.SetControl("/globalmute", 1); err != nil {
			return err
		}
	}
	for i, one := range writes {
		m := speakerTarget.FindStringSubmatch(one.Target)
		var err error
		if m[3] != "" {
			meta, _ := adiSpeakerParam(m[3], one.What)
			err = SendRecorded(s.Recorder(), meta, meta.Raw(one.Value))
		} else {
			err = s.SetControl("/output/"+m[2]+"/"+one.What, float32(one.Value))
		}
		if err != nil {
			return fmt.Errorf("stopped after %d of %d: %w", i, len(writes), err)
		}
	}
	return nil
}

// muteWrites sets the mutes of some outputs, those that differ.
func muteWrites(s *totalmix.Service, speakers []Speaker, on bool) []speakerWrite {
	writes := []speakerWrite{}
	for _, sp := range speakers {
		if now, ok := speakerValue(s, sp.Target, "mute"); ok && (now > 0.5) != on {
			writes = append(writes, speakerWrite{sp.Target, "mute", float64(osc.BoolInt(on))})
		}
	}
	return writes
}

// mutesKnown is an error when a mute that a switch depends on is not reported. An ADI-2
// that does not answer is no reason to refuse, or a unit that is switched off would
// block every switch. The answer says that it was left out (missedADI).
func mutesKnown(s *totalmix.Service, speakers []Speaker) error {
	for _, sp := range speakers {
		if _, ok := speakerValue(s, sp.Target, "mute"); !ok && !silentADI(sp.Target) {
			return fmt.Errorf("the mute of %s is not reported now, so nothing was changed", speakerName(s, sp.Target))
		}
	}
	return nil
}

// silentADI says whether a speaker is on an ADI-2 that does not answer.
func silentADI(target string) bool {
	return strings.HasPrefix(target, "adi:") && !adiAnswers()
}

func levelWrites(s *totalmix.Service, speakers []Speaker, levels map[string]float64) []speakerWrite {
	writes := []speakerWrite{}
	for _, sp := range speakers {
		to, wanted := levels[sp.Target]
		if now, ok := speakerValue(s, sp.Target, "volume"); wanted && ok && math.Abs(now-to) > 0.01 {
			writes = append(writes, speakerWrite{sp.Target, "volume", to})
		}
	}
	return writes
}

// audible is the speakers a set opens: all, or all but the subwoofer.
func (s SpeakerSet) audible() []Speaker {
	out := []Speaker{}
	for _, sp := range s.Speakers {
		if !s.SubOff || sp.Role != speakerRoleLFE {
			out = append(out, sp)
		}
	}
	return out
}

// dimOf is the dim that is on, or nil once a level is not where it left it.
func dimOf(s *totalmix.Service, c SpeakerConfig) *speakerDim {
	dim := speakerDims[c.Device]
	if dim == nil || dim.Set != c.Selected {
		return nil
	}
	for target, after := range dim.After {
		if now, ok := speakerValue(s, target, "volume"); ok && math.Abs(now-after) > speakerTolerance {
			return nil
		}
	}
	return dim
}

// --- what can be done -----------------------------------------------------------

// planSelect is what opening a set writes, in order, and the dim that goes with
// it. The rise is the largest step up among its levels.
func planSelect(s *totalmix.Service, c SpeakerConfig, set SpeakerSet) (writes []speakerWrite, dim *speakerDim, rise float64, err error) {
	others := []Speaker{}
	for _, o := range c.Sets {
		for _, sp := range o.Speakers {
			if o.ID != set.ID && !set.has(sp.Target) {
				others = append(others, sp)
			}
		}
	}
	if err := mutesKnown(s, append(slices.Clone(others), set.Speakers...)); err != nil {
		return nil, nil, 0, err
	}
	writes = muteWrites(s, others, true)
	if set.SubOff {
		for _, sp := range set.Speakers {
			if sp.Role == speakerRoleLFE {
				writes = append(writes, muteWrites(s, []Speaker{sp}, true)...)
			}
		}
	}

	was := dimOf(s, c)
	old, had := c.set(c.Selected)
	level := math.NaN()
	if had {
		lead := old.lead()
		if now, ok := speakerValue(s, lead.Target, "volume"); ok {
			if was != nil {
				now = was.Before[lead.Target]
			}
			level = now - lead.Trim
		}
	}
	// The set that is left gets its levels back, now that it is muted.
	if was != nil {
		for _, sp := range old.Speakers {
			if !set.has(sp.Target) {
				writes = append(writes, levelWrites(s, []Speaker{sp}, was.Before)...)
			}
		}
	}

	levels := map[string]float64{}
	if c.Match && had && old.ID != set.ID && !math.IsNaN(level) {
		levels = setLevels(s, set, level)
	}
	for _, sp := range set.Speakers {
		now, ok := speakerValue(s, sp.Target, "volume")
		if !ok {
			return nil, nil, 0, fmt.Errorf("%s is not reporting now, so nothing was changed", speakerName(s, sp.Target))
		}
		if _, planned := levels[sp.Target]; !planned {
			levels[sp.Target] = now
			if was != nil && old.has(sp.Target) {
				levels[sp.Target] = was.Before[sp.Target]
			}
		}
	}
	if was != nil {
		dim = newSpeakerDim(set, levels, c.DimDB)
		levels = dim.After
	}
	for _, one := range levelWrites(s, set.Speakers, levels) {
		now, _ := speakerValue(s, one.Target, "volume")
		rise = max(rise, one.Value-max(now, speakerFit(one.Target, -200)))
		writes = append(writes, one)
	}
	return append(writes, muteWrites(s, set.audible(), false)...), dim, rise, nil
}

// groupedApart is an error when a fader group that is on holds outputs whose
// levels would have to move by different amounts. TotalMix moves the members
// together, so they could not end where they should.
func groupedApart(s *totalmix.Service, writes []speakerWrite, speakers []Speaker) error {
	on := s.GroupsOn()
	moves := map[string]float64{}
	for _, one := range writes {
		if now, ok := speakerValue(s, one.Target, "volume"); ok && one.What == "volume" {
			moves[one.Target] = one.Value - now
		}
	}
	first := map[int]float64{}
	for _, sp := range speakers {
		m := speakerTarget.FindStringSubmatch(sp.Target)
		if m[2] == "" {
			continue
		}
		groups := faderGroupsAt(s, "/output/"+m[2]+"/volume", on)
		for bit := 1 << 12; bit <= 1<<16; bit <<= 1 {
			if groups&bit == 0 {
				continue
			}
			if by, seen := first[bit]; seen && math.Abs(by-moves[sp.Target]) > speakerTolerance {
				return fmt.Errorf("nothing was changed: a fader group in TotalMix moves these outputs together. Turn the group off first")
			}
			first[bit] = moves[sp.Target]
		}
	}
	return nil
}

// risesAlone is the output that a change of the listening level would raise most beyond
// the set's first speaker, and by how much. It happens where the levels were moved
// apart from the trims.
func risesAlone(s *totalmix.Service, set SpeakerSet, writes []speakerWrite) (string, float64) {
	moves := map[string]float64{}
	for _, one := range writes {
		if now, ok := speakerValue(s, one.Target, "volume"); ok && one.What == "volume" {
			moves[one.Target] = one.Value - now
		}
	}
	lead := set.Speakers[0].Target
	for _, sp := range set.Speakers {
		if sp.Role != speakerRoleLFE {
			lead = sp.Target
			break
		}
	}
	name, most := "", 0.0
	for _, sp := range set.Speakers {
		if by := moves[sp.Target] - max(moves[lead], 0); by > most {
			name, most = speakerName(s, sp.Target), by
		}
	}
	return name, most
}

// setLevels puts a set at a listening level. When one output would pass its top
// all stay below it by as much, so the balance between them is kept.
func setLevels(s *totalmix.Service, set SpeakerSet, level float64) map[string]float64 {
	for _, sp := range set.Speakers {
		level = min(level, speakerFit(sp.Target, 200)-sp.Trim)
	}
	levels := map[string]float64{}
	for _, sp := range set.Speakers {
		levels[sp.Target] = speakerFit(sp.Target, level+sp.Trim)
	}
	return levels
}

func newSpeakerDim(set SpeakerSet, before map[string]float64, db float64) *speakerDim {
	dim := &speakerDim{Set: set.ID, Before: map[string]float64{}, After: map[string]float64{}}
	for _, sp := range set.Speakers {
		if level, ok := before[sp.Target]; ok {
			dim.Before[sp.Target], dim.After[sp.Target] = level, speakerFit(sp.Target, level-db)
		}
	}
	return dim
}

func speakerName(s *totalmix.Service, target string) string {
	m := speakerTarget.FindStringSubmatch(target)
	if m == nil {
		return target
	}
	if m[3] != "" {
		return "the ADI-2"
	}
	return s.OutputName(atoiOr(m[2], -1))
}

// SpeakerAct is one thing to do. Set is the one it is about; without it, the
// chosen one.
type SpeakerAct struct {
	Select bool     `json:"select"`
	Set    string   `json:"set"`
	Level  *float64 `json:"level"`
	// Trims puts the saved trims back at the present level.
	Trims bool `json:"trims"`
	// Plan is where the trims were said to put each output. Another result is refused.
	Plan    map[string]float64 `json:"plan"`
	Dim     *bool              `json:"dim"`
	Mute    *bool              `json:"mute"`
	Sub     *bool              `json:"sub"`
	Confirm bool               `json:"confirm"`
}

// errRise asks for the same thing again, confirmed.
type errRise float64

func (e errRise) Error() string { return fmt.Sprintf("that is %.0f dB louder", float64(e)) }

// actSpeakers carries one act out. On an error the code is the HTTP status.
func actSpeakers(s *totalmix.Service, act SpeakerAct) (int, error) {
	RecallMu.Lock()
	defer RecallMu.Unlock()
	speakerMu.Lock()
	defer speakerMu.Unlock()
	if err := s.Answering(); err != nil {
		return http.StatusServiceUnavailable, err
	}
	c, err := loadSpeakers(s.ID())
	if err != nil {
		return http.StatusInternalServerError, err
	}
	if act.Set == "" {
		act.Set = c.Selected
	}
	set, ok := c.set(act.Set)
	if !ok {
		return http.StatusNotFound, fmt.Errorf("no such speaker set")
	}
	defer hub.Invalidate(hub.Speakers)

	// Sets are switched with mutes, so without them every set would play at once.
	if (act.Select || act.Sub != nil || act.Mute != nil && *act.Mute) && s.MutesWaiting() && c.onTotalMix() {
		return http.StatusConflict, errMutesIdle
	}
	if act.Select {
		writes, dim, rise, err := planSelect(s, c, set)
		if err != nil {
			return http.StatusConflict, err
		}
		both := set.Speakers
		if old, had := c.set(c.Selected); had {
			both = append(slices.Clone(both), old.Speakers...)
		}
		if err := groupedApart(s, writes, both); err != nil {
			return http.StatusConflict, err
		}
		if rise > undoRiseDB && !act.Confirm {
			return http.StatusOK, errRise(rise)
		}
		// Chosen only once it plays. After a failure the earlier set still is, so the
		// next level or mute goes to the outputs that are open.
		if err := writeSpeakers(s, writes); err != nil {
			return http.StatusBadGateway, fmt.Errorf("%s was not chosen: %w", set.Name, err)
		}
		c.Selected = set.ID
		delete(speakerBalances, c.Device)
		speakerDims[c.Device] = dim
		if err := saveSpeakers(c); err != nil {
			return http.StatusInternalServerError, fmt.Errorf("%s plays now, but that could not be saved: %w", set.Name, err)
		}
		return http.StatusOK, nil
	}
	if set.ID != c.Selected {
		return http.StatusConflict, fmt.Errorf("%s is not the chosen set", set.Name)
	}

	var writes []speakerWrite
	dimEnds := false // once everything was written
	var begun *speakerDim
	var moved *speakerBalance
	switch {
	case act.Level != nil:
		if !finite(*act.Level, -200, 20) {
			return http.StatusBadRequest, fmt.Errorf("the level is out of range")
		}
		if writes, moved, err = changeLevel(s, c, set, *act.Level); err != nil {
			return http.StatusConflict, err
		}
		dimEnds = true
	case act.Trims:
		if writes, err = restoreTrims(s, c, set, act.Confirm, act.Plan); err != nil {
			return http.StatusConflict, err
		}
	case act.Dim != nil:
		dim := dimOf(s, c)
		switch {
		case *act.Dim && dim == nil:
			now := map[string]float64{}
			for _, sp := range set.Speakers {
				if v, ok := speakerValue(s, sp.Target, "volume"); ok {
					now[sp.Target] = v
				}
			}
			begun = newSpeakerDim(set, now, c.DimDB)
			writes = levelWrites(s, set.Speakers, begun.After)
		case !*act.Dim:
			// Without a dim of ours there is nothing to raise again.
			dimEnds = true
			if dim != nil {
				writes = levelWrites(s, set.Speakers, dim.Before)
			}
		}
	case act.Mute != nil:
		if *act.Mute {
			writes = muteWrites(s, set.Speakers, true)
		} else {
			writes = muteWrites(s, set.audible(), false)
		}
	case act.Sub != nil:
		subs := slices.DeleteFunc(slices.Clone(set.Speakers), func(sp Speaker) bool { return sp.Role != speakerRoleLFE })
		if len(subs) == 0 {
			return http.StatusConflict, fmt.Errorf("%s has no subwoofer", set.Name)
		}
		for i := range c.Sets {
			if c.Sets[i].ID == set.ID {
				c.Sets[i].SubOff = !*act.Sub
			}
		}
		if err := saveSpeakers(c); err != nil {
			return http.StatusInternalServerError, err
		}
		writes = muteWrites(s, subs, !*act.Sub)
	default:
		return http.StatusBadRequest, fmt.Errorf("give select, level, trims, dim, mute or sub")
	}
	if act.Dim != nil {
		if err := groupedApart(s, writes, set.Speakers); err != nil {
			return http.StatusConflict, err
		}
	}
	if act.Mute == nil && act.Sub == nil {
		speakerBalances[c.Device] = moved // nil after a dim or the trims
	}
	if begun != nil {
		speakerDims[c.Device] = begun // before the writes: half a dim can be taken back too
	}
	if err := writeSpeakers(s, writes); err != nil {
		delete(speakerBalances, c.Device) // not all of it was done
		return http.StatusBadGateway, err
	}
	if dimEnds {
		delete(speakerDims, c.Device)
	}
	return http.StatusOK, nil
}

// speakerView is what the console gets: the sets and the dim that is on.
func SpeakerView(s *totalmix.Service) (map[string]interface{}, error) {
	speakerMu.Lock()
	defer speakerMu.Unlock()
	c, err := loadSpeakers(s.ID())
	if err != nil {
		return nil, err
	}
	return map[string]interface{}{"sets": c.Sets, "match": c.Match, "dim_db": c.DimDB,
		"selected": c.Selected, "dim": dimOf(s, c)}, nil
}

// --- requests ---------------------------------------------------------------------

// APISpeakers is the speaker sets and which was chosen.
func APISpeakers(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	device := sceneDevice(w, r)
	if device == nil {
		return
	}
	view, err := SpeakerView(device)
	if err != nil {
		httpjson.Error(w, http.StatusInternalServerError, err.Error())
		return
	}
	httpjson.Write(w, http.StatusOK, view)
}

// APISpeakersSave replaces the sets and the settings they share. It changes
// nothing on the desk.
func APISpeakersSave(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	if !auth.RequireAPIKey(w, r) {
		return
	}
	device := sceneDevice(w, r)
	if device == nil {
		return
	}
	var next SpeakerConfig
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&next); err != nil {
		httpjson.Error(w, http.StatusBadRequest, "invalid JSON request")
		return
	}
	speakerMu.Lock()
	was, err := loadSpeakers(device.ID())
	if err == nil {
		next.Device, next.Selected = device.ID(), was.Selected
		if next.Sets == nil {
			next.Sets = []SpeakerSet{}
		}
		if bad := next.check(); bad != nil {
			speakerMu.Unlock()
			httpjson.Error(w, http.StatusBadRequest, bad.Error())
			return
		}
		err = saveSpeakers(next)
	}
	speakerMu.Unlock()
	if err != nil {
		httpjson.Error(w, http.StatusInternalServerError, err.Error())
		return
	}
	hub.Invalidate(hub.Speakers)
	APISpeakers(w, r, nil)
}

// APISpeakersAct chooses a set, or changes the chosen one's level, dim, mute or
// subwoofer.
func APISpeakersAct(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	if !auth.RequireAPIKey(w, r) {
		return
	}
	device := sceneDevice(w, r)
	if device == nil {
		return
	}
	var act SpeakerAct
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10)).Decode(&act); err != nil {
		httpjson.Error(w, http.StatusBadRequest, "invalid JSON request")
		return
	}
	code, err := actSpeakers(device, act)
	if rise, asks := err.(errRise); asks {
		httpjson.Write(w, http.StatusOK, map[string]interface{}{"ok": false, "rise": float64(rise)})
		return
	}
	if err != nil {
		httpjson.Error(w, code, err.Error())
		return
	}
	out := map[string]interface{}{"ok": true}
	if act.Level != nil {
		if level, known := appliedLevel(device); known {
			out["level"] = level // an output at its limit holds the set back
		}
	}
	if act.Select && missedADI(device) {
		out["note"] = "The ADI-2 does not answer, so its outputs were not muted"
	}
	httpjson.Write(w, http.StatusOK, out)
}

// appliedLevel is the listening level the last change came to.
func appliedLevel(s *totalmix.Service) (float64, bool) {
	speakerMu.Lock()
	defer speakerMu.Unlock()
	c, _ := loadSpeakers(s.ID())
	set, ok := c.set(c.Selected)
	was := speakerBalances[s.ID()]
	if !ok || was == nil || was.Set != set.ID {
		return 0, false
	}
	lead := set.leadAt(was.Ideal)
	v, known := was.Ideal[lead.Target]
	return speakerFit(lead.Target, v) - lead.Trim, known
}

// APISpeakerTrims says what restoring the saved trims of the chosen set would do.
func APISpeakerTrims(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	device := sceneDevice(w, r)
	if device == nil {
		return
	}
	speakerMu.Lock()
	defer speakerMu.Unlock()
	c, err := loadSpeakers(device.ID())
	if err != nil {
		httpjson.Error(w, http.StatusInternalServerError, err.Error())
		return
	}
	set, ok := c.set(c.Selected)
	if !ok {
		httpjson.Error(w, http.StatusNotFound, "no speaker set is chosen")
		return
	}
	plan, err := planTrims(device, c, set)
	if err != nil {
		httpjson.Error(w, http.StatusConflict, err.Error())
		return
	}
	httpjson.Write(w, http.StatusOK, map[string]interface{}{"set": set.ID, "outputs": plan})
}

// missedADI says whether a set that is not chosen has an output on a silent ADI-2.
func missedADI(s *totalmix.Service) bool {
	speakerMu.Lock()
	defer speakerMu.Unlock()
	c, _ := loadSpeakers(s.ID())
	return slices.ContainsFunc(c.Sets, func(set SpeakerSet) bool {
		return set.ID != c.Selected && slices.ContainsFunc(set.Speakers, func(sp Speaker) bool { return silentADI(sp.Target) })
	})
}
