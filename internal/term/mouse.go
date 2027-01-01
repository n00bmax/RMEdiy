package term

import (
	"slices"
	"time"

	"github.com/gdamore/tcell/v2"
)

// zone is a part of the screen that takes the mouse. Zones are noted while a page is drawn,
// so they are always where the things are. The last one drawn is on top.
type zone struct {
	area
	click func(x, y int) // from the zone's own corner
	wheel func(step int) // -1 up, +1 down
}

func (v *view) takes(a area, click func(x, y int), wheel func(step int)) {
	v.zones = append(v.zones, zone{a, click, wheel})
}

func (v *view) tap(r rune)         { v.key(tcell.NewEventKey(tcell.KeyRune, r, tcell.ModNone)) }
func (v *view) tapKey(k tcell.Key) { v.key(tcell.NewEventKey(k, 0, tcell.ModNone)) }

// mouse does what a click or the wheel asks for. As in the web console a first click only
// selects, and what changes the desk is on a key, a letter such as M, or a second click.
func (v *view) mouse(e *tcell.EventMouse) {
	x, y := e.Position()
	buttons := e.Buttons()
	pressed := buttons&tcell.Button1 != 0
	click := pressed && !v.pressed
	v.pressed = pressed
	step := 0
	switch {
	case buttons&tcell.WheelUp != 0:
		step = -1
	case buttons&tcell.WheelDown != 0:
		step = 1
	}
	if !click && step == 0 {
		return
	}
	if v.helping {
		v.helping = !click
		v.helpAt += step
		return
	}
	for _, z := range slices.Backward(v.zones) {
		if x < z.x || y < z.y || x >= z.x+z.w || y >= z.y+z.h {
			continue
		}
		if click && z.click != nil {
			z.click(x-z.x, y-z.y)
			return
		}
		if step != 0 && z.wheel != nil {
			z.wheel(step)
			return
		}
	}
}

// sheetMouse makes a question the only thing that takes the mouse. A click beside it
// closes it, as Esc does.
func (v *view) sheetMouse(w, h int) {
	q := v.asking
	v.zones = nil
	v.takes(area{0, 0, w, h}, func(int, int) { v.tapKey(tcell.KeyEscape) }, func(step int) {
		v.tapKey(map[int]tcell.Key{-1: tcell.KeyUp, 1: tcell.KeyDown}[step])
	})
	v.takes(q.whole, func(int, int) {}, nil)
	if q.number == nil {
		v.takes(q.lines, func(_, y int) {
			if at := q.first + y; at < len(q.list) {
				q.at = at
				v.tapKey(tcell.KeyEnter)
			}
		}, nil)
	}
}

// mixerMouse gives a channel's row its actions. Letters is where M stands, with S two after it.
func (v *view) mixerMouse(row area, c cell, at int, level area, letters int) {
	pick := func() { v.mixAt[v.mixRow], v.mixID[v.mixRow] = at, c.id() }
	chosen := v.mixID[v.mixRow] == c.id()
	move := func(step int) { v.tapKey(map[int]tcell.Key{-1: tcell.KeyUp, 1: tcell.KeyDown}[step]) }
	v.takes(row, func(int, int) { pick() }, move)
	if chosen { // on the selected channel the level takes the wheel, and a click to type
		v.takes(level, func(int, int) { v.tapKey(tcell.KeyEnter) }, func(step int) {
			v.tap(map[int]rune{-1: '+', 1: '-'}[step])
		})
	}
	v.takes(area{letters, row.y, 1, 1}, func(int, int) { pick(); v.tap('m') }, move)
	v.takes(area{letters + 2, row.y, 1, 1}, func(int, int) { pick(); v.tap('s') }, move)
}

// pickChannel shows another channel on the Analyser, and keeps the list open for the next.
func (v *view) pickChannel(id string) {
	v.chosen, v.listed = id, time.Now().Add(listFor)
}
