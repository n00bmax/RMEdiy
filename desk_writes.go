package main

import (
	"errors"
	"slices"
	"strings"
)

// The order in which several settings go out. Every one of them is a moment the
// desk plays at, and any of them can be the last that arrives.

// errDeskAway is why nothing is written: what the mirror holds may be old, and a
// datagram to a program that is not there is lost without an error.
var errDeskAway = errors.New("TotalMix does not answer, so nothing was changed")

// answering is an error unless TotalMix is there now.
func (s *TotalMixService) answering() error {
	if !s.Online() {
		return errDeskAway
	}
	return nil
}

const (
	stepClose   = iota // mutes that go on
	stepDown           // levels and sends that go down
	stepShape          // EQ, pan and everything else
	stepUp             // levels and sends that go up
	stepRelease        // mutes that go off
)

// writeStep says when a setting is written. In this order no moment is louder than
// both the state before and the state after, and a stop half way leaves it quiet.
func writeStep(address string, now float64, known bool, to float64) int {
	last := address[strings.LastIndexByte(address, '/')+1:]
	switch {
	case address == "/globalmute" || last == "mute":
		if to > 0.5 {
			return stepClose
		}
		return stepRelease
	case last == "volume" || last == "fader" || last == "faderlin":
		if known && to < now {
			return stepDown
		}
		return stepUp
	}
	return stepShape
}

// quietOrder sorts settings by writeStep, and leaves equal ones as they were.
func (s *TotalMixService) quietOrder(writes []sceneWrite) []sceneWrite {
	var steps [stepRelease + 1][]sceneWrite
	for _, one := range writes {
		now, known := s.controlValue(one.Address)
		at := writeStep(one.Address, float64(now), known, float64(one.Value))
		steps[at] = append(steps[at], one)
	}
	return slices.Concat(steps[:]...)
}

// closedFirst is for a desk whose settings are not known, after a snapshot. What goes
// up and what goes down cannot be told then, so the outputs a scene unmutes are muted
// until everything else is in place. The second result is how many writes that adds.
func closedFirst(writes []sceneWrite) ([]sceneWrite, int) {
	var shut []sceneWrite
	for _, one := range writes {
		if strings.HasSuffix(one.Address, "/mute") && one.Value < 0.5 {
			shut = append(shut, sceneWrite{one.Address, 1})
		}
	}
	return append(shut, writes...), len(shut)
}
