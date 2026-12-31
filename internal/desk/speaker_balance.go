package desk

import (
	"fmt"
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
	After map[string]float64
	At    time.Time
}

// aboveOff is how far from its lowest level a speaker is kept, or it would count as off
// and be left behind on the way up.
const aboveOff = 0.5

const balanceSettles = 1500 * time.Millisecond

var speakerBalances = map[string]*speakerBalance{} // under speakerMu

// speakersFrom is the levels a set is moved from.
func speakersFrom(s *totalmix.Service, c SpeakerConfig, set SpeakerSet) map[string]float64 {
	now := map[string]float64{}
	for _, sp := range set.Speakers {
		if v, ok := speakerValue(s, sp.Target, "volume"); ok {
			now[sp.Target] = v
		}
	}
	if dim := dimOf(s, c); dim != nil {
		for target := range now {
			if v, ok := dim.Before[target]; ok {
				now[target] = v
			}
		}
		return now
	}
	was := speakerBalances[c.Device]
	if was == nil || was.Set != set.ID || len(was.Ideal) != len(now) {
		return now
	}
	settled := time.Since(was.At) > balanceSettles
	for target, v := range now {
		after, known := was.After[target]
		if !known || settled && (v-after > speakerTolerance || after-v > speakerTolerance) {
			return now // moved by somebody since
		}
	}
	return was.Ideal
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
func moveTogether(s *totalmix.Service, set SpeakerSet, level float64, from map[string]float64) (to map[string]float64, together bool, err error) {
	lead := set.leadAt(from)
	was, known := from[lead.Target]
	if !known {
		return nil, false, fmt.Errorf("%s is not reporting now, so nothing was changed", speakerName(s, lead.Target))
	}
	if isOff(lead.Target, was) {
		return setLevels(s, set, level), false, nil
	}
	by := level + lead.Trim - was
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
	ideal, together, err := moveTogether(s, set, level, speakersFrom(s, c, set))
	if err != nil {
		return nil, nil, err
	}
	next := &speakerBalance{Set: set.ID, Ideal: ideal, After: map[string]float64{}, At: time.Now()}
	for target, v := range ideal {
		next.After[target] = speakerFit(target, v)
	}
	writes := levelWrites(s, set.Speakers, next.After)
	if !together {
		if err := groupedApart(s, writes, set.Speakers); err != nil {
			return nil, nil, err
		}
	}
	return writes, next, nil
}

// restoreTrims gives the writes that put the saved trims back, at the listening level
// that is there.
func restoreTrims(s *totalmix.Service, c SpeakerConfig, set SpeakerSet, confirmed bool) ([]speakerWrite, error) {
	if dimOf(s, c) != nil {
		return nil, fmt.Errorf("nothing was changed: end the dim first")
	}
	now := speakersFrom(s, c, set)
	lead := set.leadAt(now)
	level, known := now[lead.Target]
	if !known || len(now) < len(set.Speakers) {
		return nil, fmt.Errorf("not every output is reporting now, so nothing was changed")
	}
	writes := levelWrites(s, set.Speakers, setLevels(s, set, level-lead.Trim))
	if err := groupedApart(s, writes, set.Speakers); err != nil {
		return nil, err
	}
	if name, by := risesAlone(s, set, writes); by > undoRiseDB && !confirmed {
		return nil, fmt.Errorf("nothing was changed: %s would get %.0f dB louder than the rest of the set, which has to be confirmed", name, by)
	}
	return writes, nil
}
