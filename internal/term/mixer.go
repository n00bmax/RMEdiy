package term

import (
	"fmt"
	"math"
	"slices"
	"time"

	"github.com/gdamore/tcell/v2"
)

const (
	faderLow  = -65.0 // at or below this a fader is closed
	faderHigh = 6.0
	keepSent  = 1500 * time.Millisecond // how long a sent value is shown before the desk's own
)

type sent struct {
	value float64
	at    time.Time
}

// into is the output whose mix is shown: the chosen one, else the main output of TotalMix's
// control room, else the first one with a routing.
func (v *view) into() int {
	if v.mix >= 0 {
		return v.mix
	}
	if at, ok := v.feed.controls["/controlroom/mainout"]; ok && at >= 0 {
		return int(at)
	}
	return v.feed.main
}

func (v *view) outputs() (out []cell) {
	for _, c := range v.feed.cells() {
		if c.bus == "out" {
			out = append(out, c)
		}
	}
	return out
}

func (v *view) outputName(n int) string {
	for _, c := range v.outputs() {
		if c.ch.Index == n {
			return c.name
		}
	}
	return "no output yet"
}

// fader is a channel's level: an output's own, or the send into the shown mix.
func (v *view) fader(c cell, now time.Time) (db float64, known bool) {
	if s, ok := v.sent[v.faderID(c)]; ok && now.Sub(s.at) < keepSent {
		return s.value, true
	}
	if c.bus == "out" {
		return c.ch.Level, true
	}
	db, known = v.feed.sends[route{c.keys[0], v.into()}]
	return db, known
}

// levelOf answers with a channel's level at the time it is asked. A send TotalMix has not
// reported counts as closed.
func (v *view) levelOf(c cell) func() float64 {
	return func() float64 {
		for _, one := range v.feed.cells() {
			if one.id() == c.id() {
				c = one
			}
		}
		if db, known := v.fader(c, time.Now()); known {
			return db
		}
		return faderLow
	}
}

func (v *view) faderID(c cell) string {
	if c.bus == "out" {
		return c.keys[0]
	}
	return fmt.Sprintf("%s>%d", c.keys[0], v.into())
}

func (v *view) setFader(c cell, db float64) {
	path := fmt.Sprintf("/api/totalmix/channel/%d/level", c.ch.ID)
	if c.bus != "out" {
		if v.into() < 0 {
			v.out.say("TotalMix has not sent its routing yet.")
			return
		}
		path = fmt.Sprintf("/api/totalmix/mix/%s/%d/%d", c.bus, c.ch.Index, v.into())
	}
	id := v.faderID(c)
	v.sent[id] = sent{db, time.Now()}
	v.out.put(id, func() error { return v.client.call("POST", path, map[string]float64{"value": db}, nil) })
}

func (v *view) mixerList() (list []cell) {
	for _, c := range v.feed.cells() {
		if c.bus != mixerRows[v.mixRow].bus {
			continue
		}
		for _, key := range c.keys {
			if v.feed.level(key) > quiet {
				v.active[c.id()] = time.Now()
			}
		}
		// The selected channel stays, so that it does not go from under a key.
		shown := v.showing == showAll || c.id() == v.mixID[v.mixRow]
		if v.showing == showActive {
			shown = shown || time.Since(v.active[c.id()]) <= keepShown
		} else if db, known := v.fader(c, time.Now()); v.showing == showRouted {
			shown = shown || known && db > faderLow
		}
		if shown {
			list = append(list, c)
		}
	}
	return v.matching(list)
}

var mixerRows = []struct{ name, bus string }{{"Inputs", "in"}, {"Playback", "pb"}, {"Outputs", "out"}}

func (v *view) soloAddress(c cell) string {
	return fmt.Sprintf("/mix/%s/%d/%d/solo", c.bus, c.ch.Index, v.into())
}

// lit says whether a channel is on solo, or an output on cue. All outputs share one address for that.
func (v *view) lit(c cell) bool {
	if c.bus == "out" {
		at, ok := v.feed.controls["/controlroom/cuechan"]
		return ok && int(at) == c.ch.Index
	}
	return v.feed.controls[v.soloAddress(c)] > 0.5
}

func (v *view) mixerKey(e *tcell.EventKey, now time.Time) {
	v.feed.mu.Lock()
	defer v.feed.mu.Unlock()
	list := v.mixerList()
	v.chosenAt(list)
	at := &v.mixAt[v.mixRow]
	switch e.Key() {
	case tcell.KeyLeft:
		v.mixRow = (v.mixRow + len(mixerRows) - 1) % len(mixerRows)
		return
	case tcell.KeyRight:
		v.mixRow = (v.mixRow + 1) % len(mixerRows)
		return
	case tcell.KeyUp:
		*at--
	case tcell.KeyDown:
		*at++
	case tcell.KeyPgUp:
		*at -= 10
	case tcell.KeyPgDn:
		*at += 10
	}
	if e.Rune() == 'a' {
		v.showing = (v.showing + 1) % len(showNames)
		return
	}
	if e.Rune() == 'o' { // also with an empty list, or there is no way out of it
		outputs, names, here := v.outputs(), []string{}, 0
		for i, o := range outputs {
			names = append(names, o.name)
			if o.ch.Index == v.into() {
				here = i
			}
		}
		v.asking = &sheet{title: "Show the mix of", list: names, at: here, pick: func(i int) { v.mix = outputs[i].ch.Index }}
		return
	}
	if len(list) == 0 {
		*at = 0
		return
	}
	*at = max(0, min(*at, len(list)-1))
	c := list[*at]
	v.mixID[v.mixRow] = c.id()
	from, known := v.fader(c, now)
	if e.Key() == tcell.KeyEnter {
		v.asking = typeLevel(c.name+", dB", v.levelOf(c), faderLow, faderHigh, func(db float64) { v.setFader(c, db) })
		return
	}
	switch e.Rune() {
	case '+', '=':
		if known {
			v.setFader(c, min(faderHigh, max(from, faderLow)+1))
		}
	case '-':
		if known {
			v.setFader(c, max(faderLow, from-1))
		}
	case 'i':
		if !slices.ContainsFunc(v.measurable(), func(m cell) bool { return m.id() == c.id() }) {
			v.out.say(c.name + " is not measured: its sound does not reach this computer.")
			return
		}
		v.chosen, v.page = c.id(), pageAnalyser
	case 'm':
		on := !c.ch.Mute
		v.out.put(c.keys[0]+" mute", func() error {
			return v.client.call("POST", fmt.Sprintf("/api/totalmix/channel/%d/mute", c.ch.ID), map[string]bool{"mute": on}, nil)
		})
	case 's':
		address, value := v.soloAddress(c), 1.0
		if v.lit(c) {
			value = 0
		}
		if c.bus == "out" {
			address, value = "/controlroom/cuechan", float64(c.ch.Index)
			if v.lit(c) {
				value = -1
			}
		}
		v.out.put(address, func() error {
			return v.client.call("POST", "/api/totalmix/control", map[string]interface{}{"address": address, "value": value}, nil)
		})
	}
}

func faderText(db float64, known bool) string {
	switch {
	case !known:
		return "not routed"
	case db <= faderLow:
		return "off"
	}
	return fmt.Sprintf("%+.1f dB", db)
}

func (v *view) mixer(s tcell.Screen, room area, now time.Time, dt float64) {
	x := room.x + 1
	for i, r := range mixerRows {
		style := dim
		if i == v.mixRow {
			style = accent.Bold(true)
		}
		wide := text(s, x, room.y, room.w-x, style, r.name)
		v.takes(area{x, room.y, wide, 1}, func(int, int) { v.mixRow = i }, nil)
		x += wide + 3
	}
	if v.mixRow < 2 {
		wide := text(s, x, room.y, room.w-x, bright, "into "+v.outputName(v.into()))
		v.takes(area{x, room.y, wide, 1}, func(int, int) { v.tap('o') }, nil)
	}
	if on, ok := v.feed.controls["/globalmute"]; ok && on < 0.5 && slices.ContainsFunc(v.feed.channels, func(c channel) bool { return c.Mute }) {
		textRight(s, x, room.y, room.w-x-1, alarm, "Global Mute is off: mutes have no effect")
	}
	list, visible := v.mixerList(), max(0, room.h-1)
	at := v.chosenAt(list)
	first := max(0, min(at-visible/2, len(list)-visible))
	for i, c := range list[first:min(len(list), first+visible)] {
		y := room.y + 1 + i
		v.mixerMouse(area{0, y, room.w, 1}, c, first+i, area{21, y, 10, 1}, 33)
		name, mark := plain, " "
		if first+i == at {
			name, mark = accent.Bold(true), "▶"
		}
		text(s, 0, y, 1, accent, mark)
		text(s, 2, y, 18, name, c.name)
		db, known := v.fader(c, now)
		style := bright
		if !known || db <= faderLow {
			style = dim
		}
		textRight(s, 21, y, 10, style, faderText(db, known))
		mute, solo, letter := dim, dim, "S"
		if c.ch.Mute {
			mute = alarm.Reverse(true)
		}
		if c.bus == "out" {
			letter = "C"
		}
		if v.lit(c) {
			solo = accent.Reverse(true)
		}
		text(s, 33, y, 1, mute, "M")
		text(s, 35, y, 1, solo, letter)
		v.lanes(s, area{38, y, room.w - 38 - 8, 1}, c, now, dt)
		textRight(s, room.w-8, y, 7, plain, figure(v.top(c, now)))
		if first+i == at {
			tint(s, y, room.w)
		}
	}
	if len(list) == 0 {
		text(s, 2, room.y+2, room.w-3, dim, v.nothing())
	}
}

// lanes draws a channel's bars beside each other, a pair as two.
func (v *view) lanes(s tcell.Screen, a area, c cell, now time.Time, dt float64) {
	each := a.w / len(c.keys)
	for n, key := range c.keys {
		v.meter(s, area{a.x + n*each, a.y, each - min(1, len(c.keys)-1), 1}, key, now, dt)
	}
}

func (v *view) top(c cell, now time.Time) float64 {
	top := noLevel
	for _, key := range c.keys {
		top = math.Max(top, v.hold(key, v.feed.level(key), now))
	}
	return top
}
