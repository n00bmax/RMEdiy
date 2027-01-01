package term

import (
	"fmt"
	"math"
	"strings"
	"time"

	"github.com/gdamore/tcell/v2"
)

// The pictures with upright meters: a bridge of all channels, and a speaker set as it
// stands in the room.

const (
	stripWide   = 9 // with its gap
	scaleWide   = 4
	bridgeLeast = 9 // lines: two of figures, two of names, and a meter worth looking at
)

// bridge has a strip for each channel, as a meter bridge over a desk does.
func (v *view) bridge(s tcell.Screen, room area, now time.Time, dt float64) {
	v.rowTabs(s, room)
	list := v.matching(v.withSignal(buses[v.busOf], now))
	fit := max(1, (room.w-scaleWide-1)/stripWide)
	v.scroll = max(0, min(v.scroll, len(list)-fit))
	shown := list[v.scroll:min(len(list), v.scroll+fit)]
	if len(list) == 0 {
		text(s, 2, room.y+2, room.w-3, dim, v.nothing())
		return
	}
	textRight(s, 1, room.y, room.w-2, dim, fmt.Sprintf("%d–%d of %d   dBFS", v.scroll+1, v.scroll+len(shown), len(list)))
	top, high := room.y+2, room.h-5 // the tabs, the figures, and three lines below
	bottom := top + high - 1
	v.scaleUpward(s, area{0, top, scaleWide, high})
	text(s, 0, room.y+1, scaleWide, dim, "hold")
	if v.hasRMS(now) {
		text(s, 0, bottom+1, scaleWide, dim, "RMS")
	}
	for i, c := range shown {
		x := scaleWide + 1 + i*stripWide
		v.upright(s, area{x, top, stripWide - 2, high}, c, now, dt)
		if isRange(c.keys[0]) {
			text(s, x, room.y+1, stripWide-1, plain, ranges8QS[steps8QS(v.feed.level(c.keys[0]))])
		} else {
			peak := v.top(c, now)
			textRight(s, x, room.y+1, stripWide-2, levelStyle(peak), figure(peak))
			if rms, ok := v.average(c, now); ok {
				textRight(s, x, bottom+1, stripWide-2, plain, figure(rms))
			}
		}
		first, rest := twoLines(c.name, stripWide-1)
		text(s, x, bottom+2, stripWide-1, bright, first)
		text(s, x, bottom+3, stripWide-1, bright, rest)
	}
}

// twoLines breaks a name at a space or before a bracket where it can.
func twoLines(name string, wide int) (string, string) {
	r := []rune(name)
	if len(r) <= wide {
		return name, ""
	}
	at := wide
	for i := wide; i > 1; i-- {
		if r[i] == ' ' || r[i] == '(' {
			at = i
			break
		}
	}
	return string(r[:at]), strings.TrimSpace(string(r[at:]))
}

// upright draws a channel's sides beside each other, filling the width.
func (v *view) upright(s tcell.Screen, a area, c cell, now time.Time, dt float64) {
	n := len(c.keys)
	wide := (a.w - (n - 1)) / n
	for i, key := range c.keys {
		x := a.x + i*(wide+1)
		if isRange(key) {
			stepsUpward(s, area{x, a.y, wide, a.h}, steps8QS(v.feed.level(key)))
			continue
		}
		bar, held := v.meterValues(key, now, dt)
		barUpward(s, x, a.y+a.h-1, wide, a.h, bar, held, floors[v.floorAt])
	}
}

// stepsUpward is the ADI-8 QS's ladder on its side: eight steps, equally high.
func stepsUpward(s tcell.Screen, a area, lit int) {
	for y := range a.h {
		step := y * len(edges8QS) / a.h
		style := plain.Background(well)
		if step < lit {
			style = plain.Background(levelColour(edges8QS[step]))
		}
		for x := range a.w {
			s.SetContent(a.x+x, a.y+a.h-1-y, ' ', nil, style)
		}
	}
}

// scaleUpward writes the dB beside upright meters, as close as they can be read.
func (v *view) scaleUpward(s tcell.Screen, a area) {
	floor, last := floors[v.floorAt], math.MaxInt
	for db := 0.0; db >= floor; db -= 10 {
		y := a.y + a.h - 1 - min(a.h-1, int(share(db, floor)*float64(a.h)))
		if last != math.MaxInt && y-last < 2 {
			continue
		}
		last = y
		textRight(s, a.x, y, a.w, dim, fmt.Sprint(int(db)))
	}
}

// average is a channel's RMS, of the louder side.
func (v *view) average(c cell, now time.Time) (float64, bool) {
	rms, any := noLevel, false
	for _, key := range c.keys {
		if pair, ok := v.feed.rms[key]; ok && v.hasRMS(now) {
			rms, any = math.Max(rms, pair[0]), true
		}
	}
	return rms, any
}

// Where a speaker stands, clockwise from straight ahead, as on the web console's scope.
func standsAt(role, layout string) (float64, bool) {
	at := map[string]float64{"C": 0, "L": -30, "R": 30, "SL": -110, "SR": 110, "RL": -150, "RR": 150}
	switch layout {
	case "quad":
		at["L"], at["R"], at["SL"], at["SR"] = -45, 45, -135, 135
	case "7.1":
		at["SL"], at["SR"] = -90, 90
	}
	angle, ok := at[role]
	return angle, ok
}

// bothSides gives each speaker of a stereo output its own side, and its own place also to
// the one that the set does not name.
func bothSides(list []speaker) (out []speaker) {
	named := map[string]bool{}
	for _, o := range list {
		named[o.role] = true
	}
	for _, o := range list {
		end := len(o.role) - 1
		if o.cell == nil || len(o.cell.keys) != 2 || end < 0 || o.role[end] != 'L' && o.role[end] != 'R' {
			out = append(out, o)
			continue
		}
		side := func(role string) speaker {
			one, c := o, *o.cell
			at := 0
			if (role[end] == 'R') != o.swap {
				at = 1
			}
			c.keys = c.keys[at : at+1]
			one.role, one.cell = role, &c
			return one
		}
		other := o.role[:end] + map[byte]string{'L': "R", 'R': "L"}[o.role[end]]
		out = append(out, side(o.role))
		if !named[other] {
			out = append(out, side(other))
		}
	}
	return out
}

const spotWide, spotHigh = 11, 6

// around shows the marked set from above: each speaker where it stands, with its level.
// It says false when there is no room for it, or nothing that has a place.
func (v *view) around(s tcell.Screen, room area, list []speaker, layout string, now time.Time, dt float64) bool {
	if room.w < 64 || room.h < 3*spotHigh {
		return false
	}
	list, placed := bothSides(list), 0
	for _, o := range list {
		if _, ok := standsAt(o.role, layout); ok {
			placed++
		}
	}
	if placed == 0 {
		return false
	}
	wide := math.Min(float64(room.w-spotWide)/2, float64(room.h-spotHigh)*1.6) // a cell is twice as high as wide
	cx, cy, high := float64(room.w)/2, float64(room.h-spotHigh)/2, float64(room.h-spotHigh)/2
	left := 0
	for _, o := range list {
		angle, ok := standsAt(o.role, layout)
		x, y := 1, room.y+left*spotHigh
		switch {
		case ok:
			a := angle * math.Pi / 180
			x = int(cx+math.Sin(a)*wide) - spotWide/2
			y = room.y + int(math.Round(cy-math.Cos(a)*high))
		case o.role == "LFE": // it has no direction, so it stands in the middle
			x, y = int(cx)-spotWide/2, room.y+int(math.Round(cy))
		case y+spotHigh > room.y+room.h:
			continue
		default:
			left++
		}
		v.spot(s, area{x, y, spotWide, spotHigh}, o, now, dt)
	}
	return true
}

// spot is one speaker: its role, a meter, and the highest level.
func (v *view) spot(s tcell.Screen, a area, o speaker, now time.Time, dt float64) {
	name := o.role
	if name == "" {
		name = o.name
	}
	text(s, a.x, a.y, a.w-2, accent.Bold(true), name)
	if o.mute {
		text(s, a.x+a.w-3, a.y, 1, alarm.Reverse(true), "M")
	}
	if o.cell == nil {
		text(s, a.x, a.y+1, a.w, dim, "no level")
		return
	}
	v.upright(s, area{a.x, a.y + 1, a.w - 2, a.h - 3}, *o.cell, now, dt)
	peak := v.top(*o.cell, now)
	textRight(s, a.x, a.y+a.h-2, a.w-2, levelStyle(peak), figure(peak))
}
