package term

import (
	"fmt"
	"math"
	"slices"
	"strings"
	"time"

	"github.com/gdamore/tcell/v2"
)

// Which channels the mixer lists.
const (
	showAll = iota
	showActive
	showRouted
)

var showNames = []string{"all", "active", "routed"}

func (v *view) canFind() bool { return v.page == pageMeters || v.page == pageMixer }

// findKey takes what is typed into the search. It answers false for keys that are not its.
func (v *view) findKey(e *tcell.EventKey) bool {
	set := func(query string) {
		v.query, v.scroll, v.mixAt, v.mixID = query, 0, [3]int{}, [3]string{}
	}
	switch {
	case e.Key() == tcell.KeyEscape && (v.finding || v.query != ""):
		v.finding, v.query, v.scroll = false, "", 0 // the channel that was found stays selected
	case !v.finding:
		return false
	case e.Key() == tcell.KeyEnter:
		v.finding = false
	case e.Key() == tcell.KeyBackspace || e.Key() == tcell.KeyBackspace2:
		if letters := []rune(v.query); len(letters) > 0 {
			set(string(letters[:len(letters)-1]))
		}
	case e.Key() == tcell.KeyRune:
		if len(v.query) < 40 {
			set(v.query + string(e.Rune()))
		}
	default:
		return false
	}
	return true
}

// matching leaves the channels whose name has every word that was searched for.
func (v *view) matching(list []cell) []cell {
	words := strings.Fields(strings.ToLower(v.query))
	if len(words) == 0 {
		return list
	}
	return slices.DeleteFunc(slices.Clone(list), func(c cell) bool {
		name := strings.ToLower(c.name + " " + places[c.bus])
		return slices.ContainsFunc(words, func(w string) bool { return !strings.Contains(name, w) })
	})
}

// nothing says why a list is empty.
func (v *view) nothing() string {
	if v.query != "" {
		return fmt.Sprintf("No channel here is called %q. Esc ends the search.", v.query)
	}
	if v.page == pageMixer && len(v.feed.channels) == 0 {
		return "TotalMix has not sent its channels yet."
	}
	if v.page == pageMixer && v.showing != showAll {
		return "No channel here is " + showNames[v.showing] + ". Press a to show all."
	}
	return "No signal."
}

// chosenAt is where the selected channel stands. It is remembered by what it is: a list
// that gets shorter must not put another channel under the next key.
func (v *view) chosenAt(list []cell) int {
	at, id := &v.mixAt[v.mixRow], &v.mixID[v.mixRow]
	if i := slices.IndexFunc(list, func(c cell) bool { return c.id() == *id }); i >= 0 {
		*at = i
		return i
	}
	*at, *id = max(0, min(*at, len(list)-1)), ""
	if len(list) > 0 {
		*id = list[*at].id()
	}
	return *at
}

// main says how TotalMix's main output stands, or "" when it has not said.
func (v *view) mainOut() (string, bool) {
	at, ok := v.feed.controls["/controlroom/mainout"]
	if !ok || !v.feed.online {
		return "", false
	}
	for _, c := range v.outputs() {
		if c.ch.Index != int(at) {
			continue
		}
		db, _ := v.fader(c, time.Now())
		line, loud := "Main "+faderText(db, true), false
		if v.feed.controls["/controlroom/dim"] > 0.5 {
			line, loud = line+" DIM", true
		}
		if c.ch.Mute {
			line, loud = line+" MUTE", true
		}
		return line, loud
	}
	return "", false
}

// tint marks a whole line as the selected one. What has a colour of its own keeps it.
func tint(s tcell.Screen, y, w int) {
	for x := range w {
		r, marks, ink, _ := s.GetContent(x, y)
		if _, bg, _ := ink.Decompose(); bg == tcell.ColorDefault || bg == well {
			s.SetContent(x, y, r, marks, ink.Background(tcell.NewRGBColor(22, 54, 69)))
		}
	}
}

type helpLine struct{ key, does string }

var helpAll = []helpLine{{"1 to 7, Tab", "another page"}, {"f", "meter scale: 60, 90 or 40 dB"}, {"r", "reset the held peaks"}, {"R", "begin the loudness again"},
	{"z", "fewer pictures a second, for a slow line"}, {"mouse", "click selects, the wheel scrolls; again to change"}, {"q", "quit"}}

var helpFor = map[int][]helpLine{
	pageMeters:   {{"←→", "row"}, {"↑↓ PgUp PgDn", "scroll"}, {"/", "search a channel"}, {"v", "compact, detailed, or a bridge of upright meters"}},
	pageAnalyser: {{"↑↓", "channel"}, {"←→", "cursor along the spectrum"}, {"Space", "freeze the spectrum"}, {"p", "held peaks fall, or stay until r"}, {"v", "the spectrum alone, or with the other cards"}},
	pageMixer: {{"↑↓ PgUp PgDn", "channel"}, {"←→", "inputs, playback, outputs"}, {"o", "the output whose mix is shown"}, {"/", "search a channel"},
		{"a", "all channels, active ones, or those in this mix"}, {"+ -", "1 dB"}, {"Enter", "type a level"}, {"m", "mute"}, {"s", "solo, or cue for an output"}, {"i", "look at this channel in the analyser"}, {"v", "compact or detailed"}},
	pageSpeakers: {{"↑↓", "speaker set"}, {"Enter", "play this set"}, {"+ -", "1 dB for all its speakers"}, {"l", "type a level"}, {"m", "mute"}, {"d", "dim"}, {"s", "subwoofer"}, {"v", "a list, or the speakers as they stand in the room"}},
	pageADI:      {{"←→", "part"}, {"↑↓", "setting"}, {"Enter", "change"}, {"+ -", "one step"}},
	pageBoards: {{"↑↓", "element"}, {"a", "add an element"}, {"c", "its channel"}, {"w t", "wider, taller"}, {"< >", "move"}, {"x", "remove"},
		{"n b", "new or next dashboard"}, {"X", "delete the dashboard"}},
}

func (v *view) drawHelp(s tcell.Screen, w, h int) {
	lines := append(slices.Clone(helpFor[v.page]), helpAll...)
	width, height := min(w, 66), min(h, len(lines)+2)
	a := area{(w - width) / 2, (h - height) / 2, width, height}
	for y := range a.h {
		text(s, a.x, a.y+y, a.w, plain, strings.Repeat(" ", a.w))
	}
	rows := max(0, min(len(lines), height-2))
	v.helpAt = max(0, min(v.helpAt, len(lines)-rows))
	title := "Keys · " + pages[v.page]
	if rows < len(lines) {
		title += fmt.Sprintf(" · %d to %d of %d, ↑↓", v.helpAt+1, v.helpAt+rows, len(lines))
	}
	in := frame(s, a, title)
	for i, one := range lines[v.helpAt : v.helpAt+rows] {
		text(s, in.x, in.y+i, 13, accent, one.key)
		text(s, in.x+15, in.y+i, in.w-15, plain, one.does)
	}
}

// listFor is how long the list stays after the last arrow key.
const listFor = 2 * time.Second

// channelList shows what the arrow keys go through, with the levels, while they are used.
func (v *view) channelList(s tcell.Screen, room area, list []cell, at int, now time.Time) {
	if !now.Before(v.listed) || room.h < 5 {
		return
	}
	rows := min(len(list), room.h-2, 15)
	a := area{room.x + 1, room.y, min(room.w-2, 40), rows + 2}
	for y := range a.h {
		text(s, a.x, a.y+y, a.w, plain, strings.Repeat(" ", a.w))
	}
	in := frame(s, a, fmt.Sprintf("Channel %d of %d", at+1, len(list)))
	first := max(0, min(at-rows/2, len(list)-rows))
	v.takes(a, func(_, y int) {
		if at := first + y - 1; y > 0 && y <= rows {
			v.pickChannel(list[at].id())
		}
	}, v.choose)
	for i, c := range list[first : first+rows] {
		style, faint := plain, dim
		if first+i == at {
			style = accent.Reverse(true)
			faint = style
		}
		text(s, in.x, in.y+i, in.w, style, strings.Repeat(" ", in.w))
		text(s, in.x+1, in.y+i, in.w-18, style, c.name)
		text(s, in.x+in.w-16, in.y+i, 9, faint, places[c.bus])
		top := noLevel
		for _, key := range c.keys {
			top = max(top, v.feed.level(key))
		}
		textRight(s, in.x+in.w-7, in.y+i, 6, faint, figure(top))
	}
}

// moveCursor goes along the spectrum's bands. The first press puts it on the loudest.
func (v *view) moveCursor(step int) {
	v.feed.mu.Lock()
	defer v.feed.mu.Unlock()
	n := len(v.feed.audio.Bands)
	if n == 0 {
		return
	}
	if v.cursor < 0 {
		top := math.Inf(-1)
		for i, p := range v.bands[v.chosen] {
			if p > top {
				v.cursor, top = i, p
			}
		}
		return
	}
	v.cursor = max(0, min(n-1, v.cursor+step))
}

func hertz(f float64) string {
	if f >= 1000 {
		return fmt.Sprintf("%gk", f/1000)
	}
	return fmt.Sprintf("%g", f)
}
