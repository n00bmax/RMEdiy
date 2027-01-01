package desk

import (
	"fmt"
	"math"
	"slices"
	"time"

	"github.com/n00bmax/RMEdiy/internal/totalmix"
)

// The listening level moves every speaker of a set by the same number of dB. So the
// balance that is there stays, a fader group can stay on, and the saved trims are only
// used when they are asked for.

// speakerBalance is where the last change of the level put a set. A drag is many writes,
// and what the devices report in between is a mix of the old levels and the new. Read
// from that, the balance would drift.
type speakerBalance struct {
	Set   string
	Ideal map[string]float64 // before the rounding a device does
	Path  map[string][]levelAt
}

// levelAt is a level an output was sent to, and when. The last of a path is where it
// should be, and the ones before it may still come back as late reports.
type levelAt struct {
	DB float64
	At time.Time
}

// aboveOff is how far from its lowest level a speaker is kept, or it would count as off
// and be left behind on the way up.
const aboveOff = 0.5

const balanceSettles = 1500 * time.Millisecond

var speakerBalances = map[string]*speakerBalance{} // under speakerMu

// explains says whether a reported level can come from our own writes: it lies where the
// output was sent lately. Anything else was done by somebody in the meantime.
func (b *speakerBalance) explains(target string, db float64) bool {
	path := b.Path[target]
	if len(path) == 0 {
		return false
	}
	last := path[len(path)-1].DB
	low, high := last, last
	for _, p := range path {
		if time.Since(p.At) <= balanceSettles {
			low, high = min(low, p.DB), max(high, p.DB)
		}
	}
	return db >= low-speakerTolerance && db <= high+speakerTolerance
}

// speakersFrom is the levels a set is moved from. Meant is where our own last change put
// them, or nil. The two differ for an output that somebody else has moved since: it goes on
// from where it is now.
func speakersFrom(s *totalmix.Service, c SpeakerConfig, set SpeakerSet) (from, meant map[string]float64) {
	from = map[string]float64{}
	for _, sp := range set.Speakers {
		if v, ok := speakerValue(s, sp.Target, "volume"); ok {
			from[sp.Target] = v
		}
	}
	if dim := dimOf(s, c); dim != nil {
		for target := range from {
			if v, ok := dim.Before[target]; ok {
				from[target] = v
			}
		}
		return from, nil
	}
	was := speakerBalances[c.Device]
	if was == nil || was.Set != set.ID || len(was.Ideal) != len(from) {
		return from, nil
	}
	for target, v := range from {
		if was.explains(target, v) {
			from[target] = was.Ideal[target]
		}
	}
	return from, was.Ideal
}

// isOff says whether a level is the lowest an output has. Such a speaker is switched off
// and not part of the balance.
func isOff(target string, db float64) bool { return db <= speakerFit(target, -200)+0.01 }

// leadAt is the speaker the listening level is read from: the first that is on and not
// the subwoofer.
func (s SpeakerSet) leadAt(levels map[string]float64) Speaker {
	on := slices.DeleteFunc(slices.Clone(s.Speakers), func(sp Speaker) bool {
		v, known := levels[sp.Target]
		return !known || isOff(sp.Target, v)
	})
	if len(on) == 0 {
		return s.lead()
	}
	return SpeakerSet{Speakers: on}.lead()
}

// moveTogether is where a set goes for a listening level, before rounding. All stop where
// the first of them reaches an end of its range. Together is false when no speaker was on:
// then there is no balance to keep and the trims are used.
func moveTogether(s *totalmix.Service, set SpeakerSet, level float64, from, meant map[string]float64) (to map[string]float64, together bool, err error) {
	lead := set.leadAt(from)
	was, known := from[lead.Target]
	if !known {
		return nil, false, fmt.Errorf("%s is not reporting now, so nothing was changed", speakerName(s, lead.Target))
	}
	if isOff(lead.Target, was) {
		return setLevels(s, set, level), false, nil
	}
	by := level + lead.Trim - was
	// When the lead itself was moved by somebody, the level asked for may count from before
	// that or from after it. The smaller step is right or at least harmless.
	if old, ok := meant[lead.Target]; ok && math.Abs(level+lead.Trim-old) < math.Abs(by) {
		by = level + lead.Trim - old
	}
	for target, v := range from {
		if !isOff(target, v) {
			by = max(by, min(0, speakerFit(target, -200)+aboveOff-v))
		}
	}
	for target, v := range from { // last, so the top always counts
		if !isOff(target, v) {
			by = min(by, speakerFit(target, 200)-v)
		}
	}
	to = map[string]float64{}
	for target, v := range from {
		to[target] = v
		if !isOff(target, v) {
			to[target] = v + by
		}
	}
	return to, true, nil
}

// changeLevel gives the writes for a listening level, and what to remember of them.
func changeLevel(s *totalmix.Service, c SpeakerConfig, set SpeakerSet, level float64) ([]speakerWrite, *speakerBalance, error) {
	from, meant := speakersFrom(s, c, set)
	ideal, together, err := moveTogether(s, set, level, from, meant)
	if err != nil {
		return nil, nil, err
	}
	next, now, after := &speakerBalance{Set: set.ID, Ideal: ideal, Path: map[string][]levelAt{}}, time.Now(), map[string]float64{}
	old := speakerBalances[c.Device]
	for target, v := range ideal {
		after[target] = speakerFit(target, v)
		reported, _ := speakerValue(s, target, "volume")
		path := []levelAt{{reported, now}}
		if old != nil && old.Set == set.ID && old.explains(target, reported) {
			path = slices.DeleteFunc(slices.Clone(old.Path[target]), func(p levelAt) bool { return now.Sub(p.At) > balanceSettles })
			path = append(path, levelAt{reported, now})
		}
		next.Path[target] = append(path, levelAt{after[target], now})
	}
	writes := levelWrites(s, set.Speakers, after)
	if !together {
		if err := groupedApart(s, writes, set.Speakers); err != nil {
			return nil, nil, err
		}
	}
	return writes, next, nil
}

// trimPlan is what restoring the saved trims would do to one output.
type trimPlan struct {
	Target string  `json:"target"`
	Now    float64 `json:"now"`
	To     float64 `json:"to"`
}

// planTrims is where every output of a set would go with the saved trims, at the listening
// level that is there. Nothing is written.
func planTrims(s *totalmix.Service, c SpeakerConfig, set SpeakerSet) ([]trimPlan, error) {
	now, _ := speakersFrom(s, c, set)
	lead := set.leadAt(now)
	level, known := now[lead.Target]
	if !known || len(now) < len(set.Speakers) {
		return nil, fmt.Errorf("not every output is reporting now, so nothing was changed")
	}
	to := setLevels(s, set, level-lead.Trim)
	plan := make([]trimPlan, 0, len(set.Speakers))
	for _, sp := range set.Speakers {
		reported, _ := speakerValue(s, sp.Target, "volume")
		plan = append(plan, trimPlan{sp.Target, reported, to[sp.Target]})
	}
	return plan, nil
}

// restoreTrims gives the writes that put the saved trims back, at the listening level
// that is there. Seen is the plan somebody agreed to, or nil: when the desk has changed
// since, it is refused.
func restoreTrims(s *totalmix.Service, c SpeakerConfig, set SpeakerSet, confirmed bool, seen map[string]float64) ([]speakerWrite, error) {
	if dimOf(s, c) != nil {
		return nil, fmt.Errorf("nothing was changed: end the dim first")
	}
	plan, err := planTrims(s, c, set)
	if err != nil {
		return nil, err
	}
	to := map[string]float64{}
	for _, one := range plan {
		to[one.Target] = one.To
		if was, ok := seen[one.Target]; seen != nil && (!ok || math.Abs(was-one.To) > speakerTolerance) {
			return nil, fmt.Errorf("nothing was changed: the levels have moved since the trims were shown")
		}
	}
	writes := levelWrites(s, set.Speakers, to)
	if err := groupedApart(s, writes, set.Speakers); err != nil {
		return nil, err
	}
	if name, by := risesAlone(s, set, writes); by > undoRiseDB && !confirmed {
		return nil, fmt.Errorf("nothing was changed: %s would get %.0f dB louder than the rest of the set, which has to be confirmed", name, by)
	}
	return writes, nil
}
