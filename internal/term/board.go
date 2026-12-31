package term

import (
	"encoding/json"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"slices"
	"time"

	"github.com/gdamore/tcell/v2"
)

// card is one element of a dashboard. What names a channel or a row.
type card struct {
	Kind string `json:"kind"`
	What string `json:"what,omitempty"`
	Wide int    `json:"wide"` // thirds of the width
	Tall int    `json:"tall"` // rows of eight lines
}

type board struct {
	Name  string `json:"name"`
	Cards []card `json:"cards"`
}

// The dashboards belong to this terminal's user, as the web console's belong to a browser.
type boards struct {
	List []board `json:"boards"`
	path string
}

var cardKinds = []struct{ kind, name string }{
	{"meters", "Meters of a row"}, {"spectrum", "Spectrum"}, {"loudness", "Loudness"}, {"stereo", "Phase and stereo balance"}, {"level", "One channel, large"},
}

func loadBoards() *boards {
	b := &boards{}
	if dir, err := os.UserConfigDir(); err == nil {
		b.path = filepath.Join(dir, "rmediy", "terminal.json")
		if raw, err := os.ReadFile(b.path); err == nil && json.Unmarshal(raw, b) != nil {
			b.path = "" // a file that cannot be read is not written over
		}
	}
	b.tidy()
	return b
}

func (b *boards) tidy() {
	if len(b.List) == 0 {
		b.List = []board{{Name: "Dashboard 1", Cards: []card{{"meters", "", 3, 1}, {"spectrum", "", 2, 1}, {"loudness", "", 1, 1}}}}
	}
	for i := range b.List {
		for n := range b.List[i].Cards {
			c := &b.List[i].Cards[n]
			c.Wide, c.Tall = max(1, min(3, c.Wide)), max(1, min(4, c.Tall))
		}
	}
}

func (b *boards) save() error {
	if b.path == "" {
		return fmt.Errorf("the dashboards cannot be saved here")
	}
	raw, err := json.MarshalIndent(b, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(b.path), 0o755); err != nil {
		return err
	}
	if err := os.WriteFile(b.path+".new", raw, 0o644); err != nil {
		return err
	}
	return os.Rename(b.path+".new", b.path)
}

func (v *view) keepBoards() {
	if err := v.boards.save(); err != nil {
		v.out.say(err.Error())
	}
}

func (v *view) board() *board {
	v.boardAt = max(0, min(v.boardAt, len(v.boards.List)-1))
	return &v.boards.List[v.boardAt]
}

func (v *view) boardKey(e *tcell.EventKey) {
	v.feed.mu.Lock()
	defer v.feed.mu.Unlock()
	b := v.board()
	at := max(0, min(v.cardAt, len(b.Cards)-1))
	has := len(b.Cards) > 0
	switch e.Key() {
	case tcell.KeyUp, tcell.KeyLeft:
		v.cardAt = max(0, at-1)
		return
	case tcell.KeyDown, tcell.KeyRight:
		v.cardAt = min(max(0, len(b.Cards)-1), at+1)
		return
	}
	swap := func(to int) {
		if has && to >= 0 && to < len(b.Cards) {
			b.Cards[at], b.Cards[to] = b.Cards[to], b.Cards[at]
			v.cardAt = to
		}
	}
	switch r := e.Rune(); {
	case r == 'a':
		var names []string
		for _, k := range cardKinds {
			names = append(names, k.name)
		}
		v.asking = &sheet{title: "Add", list: names, pick: func(i int) {
			b.Cards = append(b.Cards, card{Kind: cardKinds[i].kind, Wide: 1, Tall: 1})
			v.cardAt = len(b.Cards) - 1
			v.keepBoards()
		}}
		return
	case r == 'n':
		v.boards.List = append(v.boards.List, board{Name: fmt.Sprintf("Dashboard %d", len(v.boards.List)+1)})
		v.boardAt, v.cardAt = len(v.boards.List)-1, 0
	case r == 'b':
		v.boardAt, v.cardAt = (v.boardAt+1)%len(v.boards.List), 0
		return
	case r == 'X':
		v.asking = &sheet{title: "Delete " + b.Name + "?", list: []string{"No", "Yes, delete it"}, pick: func(i int) {
			if i == 1 {
				v.boards.List = slices.Delete(v.boards.List, v.boardAt, v.boardAt+1)
				v.boards.tidy()
				v.boardAt, v.cardAt = 0, 0
				v.keepBoards()
			}
		}}
		return
	case !has:
		return
	case r == 'c':
		v.asking = v.whatFor(&b.Cards[at])
		return
	case r == 'w':
		b.Cards[at].Wide = b.Cards[at].Wide%3 + 1
	case r == 't':
		b.Cards[at].Tall = b.Cards[at].Tall%4 + 1
	case r == '<':
		swap(at - 1)
	case r == '>':
		swap(at + 1)
	case r == 'x':
		b.Cards = slices.Delete(b.Cards, at, at+1)
	default:
		return
	}
	v.keepBoards()
}

// whatFor asks which channel, or which row, a card shows.
func (v *view) whatFor(c *card) *sheet {
	var names, ids []string
	switch c.Kind {
	case "meters":
		names, ids = rows, buses
	default:
		list := v.measurable()
		if c.Kind == "level" {
			list = v.feed.cells()
		}
		names, ids = []string{"The loudest at the start"}, []string{""}
		for _, one := range list {
			names, ids = append(names, fmt.Sprintf("%s (%s)", one.name, places[one.bus])), append(ids, one.id())
		}
	}
	return &sheet{title: "Show", list: names, at: max(0, slices.Index(ids, c.What)), pick: func(i int) {
		c.What = ids[i]
		v.keepBoards()
	}}
}

const cardLines = 8

// placed lays the cards out in reading order, each row as tall as its tallest card.
func placed(cards []card, room area) []area {
	out := make([]area, len(cards))
	x, y, tall := 0, 0, 0
	for i, c := range cards {
		if x+c.Wide > 3 {
			x, y, tall = 0, y+tall, 0
		}
		out[i] = area{room.x + room.w*x/3, room.y + y*cardLines, room.w*(x+c.Wide)/3 - room.w*x/3, c.Tall * cardLines}
		x, tall = x+c.Wide, max(tall, c.Tall)
	}
	return out
}

func (v *view) boardPage(s tcell.Screen, room area, now time.Time, dt float64) shown {
	want, b := shown{RMS: true}, v.board()
	text(s, 1, room.y, room.w-2, accent.Bold(true), fmt.Sprintf("%s  (%d of %d)", b.Name, v.boardAt+1, len(v.boards.List)))
	room.y, room.h = room.y+1, room.h-1
	if len(b.Cards) == 0 {
		text(s, 2, room.y+1, room.w-4, dim, "Press a to add an element.")
		return want
	}
	at := max(0, min(v.cardAt, len(b.Cards)-1))
	areas := placed(b.Cards, room)
	// The chosen card is always in view.
	up := max(0, areas[at].y+areas[at].h-room.y-room.h)
	up = min(up, areas[at].y-room.y)
	for i, c := range b.Cards {
		a := areas[i]
		a.y -= up
		if a.y < room.y || a.y >= room.y+room.h {
			continue
		}
		a.h = min(a.h, room.y+room.h-a.y)
		v.takes(a, func(int, int) { v.cardAt = i }, func(step int) { v.tapKey(map[int]tcell.Key{-1: tcell.KeyUp, 1: tcell.KeyDown}[step]) })
		v.tag = fmt.Sprintf("card %d ", i)
		v.drawCard(s, a, c, i == at, &want, now, dt)
		v.tag = ""
	}
	return want
}

func (v *view) drawCard(s tcell.Screen, a area, c card, chosen bool, want *shown, now time.Time, dt float64) {
	name := map[bool]string{true: "▶ "}[chosen]
	if c.Kind == "meters" {
		title := rows[max(0, slices.Index(buses, c.What))]
		in := frame(s, a, name+title)
		v.meterRows(s, in, v.withSignal(c.What, now), now, dt)
		return
	}
	list := v.measurable()
	if c.Kind == "level" {
		list = v.feed.cells()
	}
	at := slices.IndexFunc(list, func(one cell) bool { return one.id() == c.What })
	if at < 0 && c.What == "" {
		at = slices.IndexFunc(list, func(one cell) bool { return one.id() == v.first[v.tag+c.Kind] })
		if at < 0 {
			if at = v.loudest(list); at >= 0 {
				v.first[v.tag+c.Kind] = list[at].id()
			}
		}
	}
	if at < 0 {
		in := frame(s, a, name+"No channel")
		why := v.whyNot(list)
		if why == "" {
			why = "Its channel is not there now."
		}
		text(s, in.x, in.y, in.w, dim, why)
		return
	}
	one := list[at]
	in := frame(s, a, fmt.Sprintf("%s%s · %s", name, one.name, places[one.bus]))
	f := v.feed
	add := func(to *[]string, ids ...string) {
		for _, id := range ids {
			if !slices.Contains(*to, id) {
				*to = append(*to, id)
			}
		}
	}
	switch c.Kind {
	case "spectrum":
		add(&want.Bands, one.keys...)
		v.spectrum(s, in, one, f.fresh(now, "bands", one.keys...), now, dt)
	case "loudness":
		if !f.together(one) {
			text(s, in.x, in.y, in.w, dim, "Its sides are on different devices.")
			return
		}
		add(&want.Loud, one.id())
		v.loudCard(s, in, one, f.fresh(now, "loud", one.id()))
	case "stereo":
		if len(one.keys) == 2 && f.together(one) {
			add(&want.Sides, one.id())
		}
		v.sidesCard(s, in, one, f.fresh(now, "sides", one.id()), dt)
	case "level":
		v.largeLevel(s, in, one, now, dt)
	}
}

func (v *view) largeLevel(s tcell.Screen, a area, c cell, now time.Time, dt float64) {
	if a.h < 2 {
		return
	}
	for n, key := range c.keys {
		if y := a.y + 1 + n*2; y < a.y+a.h {
			v.meter(s, area{a.x, y, a.w, 1}, key, now, dt)
		}
	}
	if isRange(c.keys[0]) {
		text(s, a.x, a.y, a.w, bright, ranges8QS[steps8QS(v.feed.level(c.keys[0]))]+" dBFS")
		return
	}
	line := "Peak " + figure(v.top(c, now))
	rms := math.Inf(-1)
	for _, key := range c.keys {
		if pair, ok := v.feed.rms[key]; ok && now.Sub(v.feed.rmsAt) < stale {
			rms = max(rms, pair[0])
		}
	}
	if !math.IsInf(rms, -1) {
		line = fmt.Sprintf("RMS %s   %s", figure(rms), line)
	}
	text(s, a.x, a.y, a.w, bright, line+" dBFS")
}
