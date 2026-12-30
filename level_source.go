package main

import (
	"time"
)

// Where the levels come from.
//
// TotalMix sends them twice: over OSC, uneven in time, and over its Network Remote,
// twenty times a second beside the RMS. The peak of the second is a held one. TotalMix's
// Peak Hold Time (F2, Level Meters) sets for how long. At 0.1 s it is a live level in
// which nothing between two frames is lost, and is used for everything. At the usual 2 s
// it stands still, and the levels are OSC's. Without the Remote feed they are OSC's too.

const (
	holdIsShort = 250 * time.Millisecond
	// OSC reports silence as no less than this, and Remote as -200.
	levelSilence = -144
)

// holdWatch finds out whether a stream of peaks is held. A held peak cannot fall right
// after it rose, a live one does so all the time.
type holdWatch struct {
	last  map[string]float32
	rose  map[string]time.Time
	quick int // falls right after a rise, no more than a second apart
	falls int // other falls since the last of those
	at    time.Time
	short bool
}

func (h *holdWatch) note(key string, db float32, now time.Time) {
	if h.last == nil {
		h.last, h.rose = map[string]float32{}, map[string]time.Time{}
	}
	had, known := h.last[key]
	if d := db - had; known && d < 0.1 && d > -0.1 {
		return
	}
	h.last[key] = db
	switch rose, ok := h.rose[key]; {
	case !known:
	case db > had:
		h.rose[key] = now
	case ok && now.Sub(rose) < holdIsShort:
		if now.Sub(h.at) > time.Second {
			h.quick = 0
		}
		h.quick++
		h.falls, h.at = 0, now
		h.short = h.short || h.quick >= 5
	default:
		h.falls++
		if h.falls >= 20 && now.Sub(h.at) > 3*time.Second {
			h.short, h.quick = false, 0
		}
	}
}

// remoteLevelsLocked says whether the levels are Remote's. They have to be taken after
// the effects, as OSC's are.
func (s *TotalMixService) remoteLevelsLocked() bool {
	return s.rms.hold.short && s.rms.post && s.rmsLiveLocked()
}

// noteRemoteLevelsLocked takes in one frame. A channel counts from the first time
// something is heard on it, so that unused ones do not fill every list.
func (s *TotalMixService) noteRemoteLevelsLocked(now time.Time) {
	r := &s.rms
	s.eachRemoteLocked(func(key string, _, peak float32) {
		r.hold.note(key, peak, now)
		if peak > -100 && !r.heard[key] {
			if r.heard == nil {
				r.heard = map[string]bool{}
			}
			r.heard[key] = true
		}
	})
	if !s.remoteLevelsLocked() {
		return
	}
	for key, db := range s.levelsLocked() {
		s.noteTopLocked(key, db)
	}
}

func (s *TotalMixService) noteTopLocked(key string, db float32) {
	if top, ok := s.tops[key]; !ok || db > top {
		if s.tops == nil {
			s.tops = map[string]float32{}
		}
		s.tops[key] = db
	}
}

// levelsLocked is the level of every channel now, as a new map.
func (s *TotalMixService) levelsLocked() map[string]float32 {
	out := make(map[string]float32, len(s.meters))
	for key, db := range s.meters {
		out[key] = db
	}
	if s.remoteLevelsLocked() {
		s.eachRemoteLocked(func(key string, _, peak float32) {
			if _, known := out[key]; known || s.rms.heard[key] {
				out[key] = max(peak, levelSilence)
			}
		})
	}
	return out
}
