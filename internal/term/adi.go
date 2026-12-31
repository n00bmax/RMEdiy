package term

import (
	"fmt"
	"strings"
	"time"

	"github.com/gdamore/tcell/v2"
)

// The model lists every setting of the connected unit, with its range and choices. It is
// read when the page is first opened, and again once a unit answers that was not there then.
func (v *view) loadADI() {
	if v.adiAsked || v.client == nil {
		return
	}
	v.adiAsked, v.adiLoaded = true, time.Now()
	go func() {
		var m adiModel
		err := v.client.call("GET", "/api/adi/model", nil, &m)
		v.feed.mu.Lock()
		defer v.feed.mu.Unlock()
		if err != nil {
			v.out.say(err.Error())
			time.AfterFunc(3*time.Second, func() { v.feed.mu.Lock(); v.adiAsked = false; v.feed.mu.Unlock() })
			return
		}
		v.adi = &m
	}()
}

func (v *view) adiList() []setting {
	if v.adi == nil || len(v.adi.Sections) == 0 {
		return nil
	}
	v.adiPart = max(0, min(v.adiPart, len(v.adi.Sections)-1))
	return v.adi.Params[fmt.Sprint(v.adi.Sections[v.adiPart].Address)]
}

func (v *view) adiValue(p setting, now time.Time) (float64, bool) {
	if s, ok := v.sent[p.id()]; ok && now.Sub(s.at) < keepSent {
		return s.value, true
	}
	raw, ok := v.feed.adi[fmt.Sprint(p.Address)][fmt.Sprint(p.Index)]
	if !ok {
		return 0, false
	}
	return (raw - p.Offset) / max(p.Scale, 1), true
}

func (v *view) setADI(p setting, value float64) {
	v.sent[p.id()] = sent{value, time.Now()}
	v.out.put(p.id(), func() error {
		return v.client.call("POST", "/api/adi/value", map[string]interface{}{"address": p.Address, "index": p.Index, "value": value}, nil)
	})
}

func (p setting) say(value float64) string {
	switch {
	case p.Kind == "toggle":
		return map[bool]string{true: "On", false: "Off"}[value > 0.5]
	case p.Kind == "enum":
		if i := int(value); i >= 0 && i < len(p.Options) {
			return p.Options[i]
		}
	}
	return strings.TrimSpace(fmt.Sprintf("%g %s", value, p.Unit))
}

func (v *view) adiKey(e *tcell.EventKey, now time.Time) {
	v.feed.mu.Lock()
	defer v.feed.mu.Unlock()
	switch e.Key() {
	case tcell.KeyLeft:
		v.adiPart, v.adiAt = max(0, v.adiPart-1), 0
	case tcell.KeyRight:
		v.adiPart, v.adiAt = v.adiPart+1, 0
	case tcell.KeyUp:
		v.adiAt--
	case tcell.KeyDown:
		v.adiAt++
	case tcell.KeyPgUp:
		v.adiAt -= 10
	case tcell.KeyPgDn:
		v.adiAt += 10
	}
	list := v.adiList()
	v.adiAt = max(0, min(v.adiAt, len(list)-1))
	if len(list) == 0 || !v.feed.adiOn {
		return
	}
	p := list[v.adiAt]
	value, known := v.adiValue(p, now)
	if !known {
		return
	}
	step := 0.0
	switch {
	case e.Key() == tcell.KeyEnter && p.Kind == "number":
		set := func(to float64) { v.setADI(p, to) }
		if p.Name == "Volume" {
			v.asking = typeLevel(p.Name+", dB", func() float64 {
				at, _ := v.adiValue(p, time.Now())
				return at
			}, p.Min, p.Max, set)
			return
		}
		v.asking = &sheet{title: strings.TrimSpace(p.Name + " " + p.Unit), number: func(to float64) string {
			if to < p.Min || to > p.Max {
				return fmt.Sprintf("From %g to %g.", p.Min, p.Max)
			}
			set(to)
			return ""
		}}
	case e.Key() == tcell.KeyEnter && p.Kind == "enum":
		v.asking = &sheet{title: p.Name, list: p.Options, at: int(value), pick: func(i int) { v.setADI(p, float64(i)) }}
	case p.Kind == "toggle" && (e.Key() == tcell.KeyEnter || e.Rune() == ' '):
		v.setADI(p, map[bool]float64{true: 0, false: 1}[value > 0.5])
	case e.Rune() == '+' || e.Rune() == '=':
		step = max(p.Step, 0.5)
	case e.Rune() == '-':
		step = -max(p.Step, 0.5)
	}
	if step != 0 && p.Kind == "number" {
		if to := max(p.Min, min(p.Max, value+step)); to != value {
			v.setADI(p, to)
		}
	}
}

func (v *view) adiPage(s tcell.Screen, room area, now time.Time) {
	if v.adi != nil && !v.adi.Available && v.feed.adiOn && now.Sub(v.adiLoaded) > 5*time.Second {
		v.adiAsked = false
	}
	v.loadADI()
	if v.adi == nil {
		text(s, 2, room.y+1, room.w, dim, "Loading the settings.")
		return
	}
	if !v.adi.Available || len(v.adi.Sections) == 0 {
		text(s, 2, room.y+1, room.w, dim, "No ADI-2 is connected.")
		return
	}
	list := v.adiList()
	x := room.x + 1
	for i, part := range v.adi.Sections {
		style := dim
		if i == v.adiPart {
			style = accent.Bold(true)
		}
		// The names wrap, since a terminal is seldom wide enough for thirteen.
		if x+len(part.Name) >= room.w {
			x, room.y, room.h = room.x+1, room.y+1, room.h-1
		}
		wide := text(s, x, room.y, room.w-x, style, part.Name)
		v.takes(area{x, room.y, wide, 1}, func(int, int) { v.adiPart, v.adiAt = i, 0 }, nil)
		x += wide + 2
	}
	room.y, room.h = room.y+1, room.h-1
	if !v.feed.adiOn {
		text(s, 1, room.y, room.w-2, alarm, v.adi.Device+" is not answering. These are the last values it sent.")
		room.y, room.h = room.y+1, room.h-1
	}
	visible := max(0, room.h)
	v.adiAt = max(0, min(v.adiAt, len(list)-1))
	first := max(0, min(v.adiAt-visible/2, len(list)-visible))
	v.takes(room, func(_, y int) {
		if at := first + y; at == v.adiAt {
			v.tapKey(tcell.KeyEnter)
		} else if at < len(list) {
			v.adiAt = at
		}
	}, func(step int) { v.tapKey(map[int]tcell.Key{-1: tcell.KeyUp, 1: tcell.KeyDown}[step]) })
	group := ""
	for i, p := range list[first:min(len(list), first+visible)] {
		y, name, mark := room.y+i, plain, " "
		if first+i == v.adiAt {
			name, mark = accent.Bold(true), "▶"
		}
		text(s, 0, y, 1, accent, mark)
		if p.Group != group {
			text(s, 2, y, 16, dim, p.Group)
			group = p.Group
		}
		text(s, 19, y, 26, name, p.Name)
		value, known := v.adiValue(p, now)
		said, style := "not reported", dim
		if known {
			said, style = p.say(value), bright
			if p.Kind == "toggle" && value > 0.5 {
				style = accent.Bold(true)
			}
		}
		text(s, 46, y, 22, style, said)
		if known && p.Kind == "number" && p.Max > p.Min && room.w > 72 {
			slider(s, 70, y, min(40, room.w-71), (value-p.Min)/(p.Max-p.Min))
		}
	}
}
