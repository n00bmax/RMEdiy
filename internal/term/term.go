package term

import (
	"fmt"
	"math"
	"os"
	"slices"
	"time"

	"github.com/gdamore/tcell/v2"
)

const (
	release   = 48.0 // dB a second, as the console's Standard
	holdFor   = 2 * time.Second
	holdFall  = 22.0
	bandTau   = 0.15
	sidesTau  = 0.2
	quiet     = -90.0 // below this a channel counts as silent
	keepShown = 10 * time.Second
)

type held struct {
	db float64
	at time.Time
}

type view struct {
	feed     *feed
	page     int
	busOf    int // which row Meters shows
	chosen   string
	floorAt  int
	scroll   int
	last     time.Time
	bars     map[string]float64
	peaks    map[string]held
	bands    map[string][]float64
	mixed    map[string]sides
	active   map[string]time.Time
	quitting bool
}

var (
	pages  = []string{"Meters", "Analyser"}
	buses  = []string{"", "in", "pb", "out"}
	rows   = []string{"With signal", "Inputs", "Playback", "Outputs"}
	floors = []float64{-60, -90, -40}
)

func newView(f *feed) *view {
	return &view{feed: f, bars: map[string]float64{}, peaks: map[string]held{}, bands: map[string][]float64{},
		mixed: map[string]sides{}, active: map[string]time.Time{}}
}

// Run shows the RMEdiy at address until somebody presses q.
func Run(address string) error {
	at, err := socketURL(address)
	if err != nil {
		return err
	}
	screen, err := tcell.NewScreen()
	if err != nil {
		return err
	}
	if err := screen.Init(); err != nil {
		return err
	}
	defer screen.Fini()
	v, stop := newView(newFeed()), make(chan struct{})
	defer close(stop)
	go v.feed.run(at, os.Getenv("RMEDIY_KEY"), stop)
	events, tick := make(chan tcell.Event, 16), time.NewTicker(time.Second/30)
	defer tick.Stop()
	go screen.ChannelEvents(events, stop)
	for !v.quitting {
		select {
		case e, ok := <-events:
			if !ok {
				return nil
			}
			switch e := e.(type) {
			case *tcell.EventKey:
				v.key(e)
			case *tcell.EventResize:
				screen.Sync()
			}
		case now := <-tick.C:
			v.draw(screen, now)
			screen.Show()
		}
	}
	return nil
}

func (v *view) key(e *tcell.EventKey) {
	step := 0
	switch e.Key() {
	case tcell.KeyCtrlC, tcell.KeyEscape:
		v.quitting = true
	case tcell.KeyTab:
		v.page = (v.page + 1) % len(pages)
	case tcell.KeyUp:
		step = -1
	case tcell.KeyDown:
		step = 1
	case tcell.KeyPgUp:
		step = -10
	case tcell.KeyPgDn:
		step = 10
	case tcell.KeyLeft:
		v.busOf, v.scroll = (v.busOf+len(rows)-1)%len(rows), 0
	case tcell.KeyRight:
		v.busOf, v.scroll = (v.busOf+1)%len(rows), 0
	case tcell.KeyRune:
		switch r := e.Rune(); r {
		case 'q':
			v.quitting = true
		case '1', '2':
			v.page = int(r - '1')
		case 'f':
			v.floorAt = (v.floorAt + 1) % len(floors)
		case 'r':
			v.peaks = map[string]held{}
			v.feed.mu.Lock()
			v.feed.loudness = map[string]*loudness{}
			v.feed.mu.Unlock()
		}
	}
	if step != 0 && v.page == 0 {
		v.scroll += step
	} else if step != 0 {
		v.choose(step)
	}
}

// choose moves to another channel among those that can be measured.
func (v *view) choose(step int) {
	v.feed.mu.Lock()
	defer v.feed.mu.Unlock()
	list := v.measurable()
	if len(list) == 0 {
		return
	}
	at := slices.IndexFunc(list, func(c cell) bool { return c.id() == v.chosen })
	v.chosen = list[max(0, min(len(list)-1, at+step))].id()
}

func (v *view) measurable() (out []cell) {
	for _, c := range v.feed.cells() {
		if !slices.ContainsFunc(c.keys, func(k string) bool { return !slices.Contains(v.feed.audio.Channels, k) }) {
			out = append(out, c)
		}
	}
	return out
}

// bar falls at a set speed and rises at once.
func (v *view) bar(key string, db, dt float64) float64 {
	if had, ok := v.bars[key]; ok {
		db = math.Max(db, had-release*dt)
	}
	v.bars[key] = db
	return db
}

func (v *view) hold(key string, db float64, now time.Time) float64 {
	h, ok := v.peaks[key]
	if ok {
		if over := now.Sub(h.at) - holdFor; over > 0 {
			h.db -= holdFall * over.Seconds()
		}
	}
	if !ok || db >= h.db {
		v.peaks[key] = held{db, now}
		return db
	}
	return h.db
}

func (v *view) draw(s tcell.Screen, now time.Time) {
	f := v.feed
	dt := math.Min(now.Sub(v.last).Seconds(), 0.25)
	v.last = now
	s.Clear()
	w, h := s.Size()
	f.mu.Lock()
	x := 1 + text(s, 1, 0, w, accent.Bold(true), "RMEdiy") + 2
	for i, name := range pages {
		style := dim
		if i == v.page {
			style = bright.Reverse(true)
		}
		x += text(s, x, 0, w-x, style, fmt.Sprintf(" %d %s ", i+1, name)) + 1
	}
	state, style := f.device, accent
	if f.trouble != "" {
		state, style = "not connected: "+f.trouble, alarm
	} else if !f.online {
		state, style = "TotalMix is not answering", alarm
	}
	textRight(s, x, 0, w-x-1, style, state)
	room, want := area{0, 1, w, h - 2}, shown{RMS: true}
	keys := "Tab page   ←→ row   ↑↓ scroll   f scale   r reset peaks   q quit"
	if v.page == 0 {
		v.meters(s, room, now, dt)
	} else {
		keys = "Tab page   ↑↓ channel   f scale   r start again   q quit"
		want = v.analyser(s, room, now, dt)
	}
	text(s, 1, h-1, w-2, dim, keys)
	f.mu.Unlock()
	f.ask(want)
}

func (v *view) meters(s tcell.Screen, room area, now time.Time, dt float64) {
	x := room.x + 1
	for i, name := range rows {
		style := dim
		if i == v.busOf {
			style = accent.Bold(true)
		}
		x += text(s, x, room.y, room.w-x, style, name) + 3
	}
	f := v.feed
	hasRMS := now.Sub(f.rmsAt) < stale && len(f.rms) > 0
	head := "peak"
	if hasRMS {
		head = "RMS   peak"
	}
	textRight(s, room.x, room.y, room.w-1, dim, head+" dBFS")
	var list []cell
	for _, c := range f.cells() {
		if v.busOf > 0 && c.bus != buses[v.busOf] {
			continue
		}
		top := noLevel
		for _, k := range c.keys {
			top = math.Max(top, f.level(k))
		}
		if top > quiet {
			v.active[c.id()] = now
		}
		if v.busOf == 0 && now.Sub(v.active[c.id()]) > keepShown {
			continue
		}
		list = append(list, c)
	}
	visible := max(0, room.h-1)
	v.scroll = max(0, min(v.scroll, len(list)-visible))
	if len(list) == 0 {
		text(s, 2, room.y+2, room.w, dim, "No signal.")
	}
	const label, side = 20, 13
	run := max(0, room.w-label-side-4)
	for i, c := range list[v.scroll:min(len(list), v.scroll+visible)] {
		y := room.y + 1 + i
		mark, colour := map[string]string{"in": "in ", "pb": "pb ", "out": "out"}[c.bus], dim
		text(s, 1, y, 3, colour, mark)
		text(s, 5, y, label-4, plain, c.name)
		lane := run / len(c.keys)
		peak, rms := noLevel, noLevel
		for n, key := range c.keys {
			db := v.bar(key, f.level(key), dt)
			top := v.hold(key, f.level(key), now)
			if pair, ok := f.rms[key]; hasRMS && ok {
				db = pair[0]
				rms = math.Max(rms, db)
			}
			peak = math.Max(peak, top)
			barAcross(s, label+2+n*lane, y, lane-min(1, len(c.keys)-1), db, top, floors[v.floorAt])
		}
		line := figure(peak)
		if hasRMS {
			line = fmt.Sprintf("%s  %5s", figure(rms), line)
		}
		style := plain
		if peak >= -0.05 {
			style = alarm
		}
		textRight(s, room.w-side-1, y, side, style, line)
	}
}

func (v *view) analyser(s tcell.Screen, room area, now time.Time, dt float64) shown {
	f, want := v.feed, shown{RMS: true}
	list := v.measurable()
	why := ""
	switch {
	case !f.audio.Built && len(f.audio.Bands) == 0:
		why = "This RMEdiy was built without the audio measurement."
	case !f.audio.Enabled:
		why = "The audio measurement is off. Turn it on in Setup, in the web console."
	case len(list) == 0:
		why = "No channel can be measured. " + f.audio.Problem
	}
	if why != "" {
		text(s, 2, room.y+1, room.w-4, dim, why)
		return want
	}
	at := slices.IndexFunc(list, func(c cell) bool { return c.id() == v.chosen })
	if at < 0 { // the loudest one to begin with
		top := math.Inf(-1)
		for i, c := range list {
			for _, key := range c.keys {
				if db := f.level(key); db > top {
					at, top = i, db
				}
			}
		}
		v.chosen = list[at].id()
	}
	c := list[at]
	want.Bands = c.keys
	if f.together(c) {
		want.Loud = []string{c.id()}
		if len(c.keys) == 2 {
			want.Sides = want.Loud
		}
	}
	lower := 8
	if room.h < 20 {
		lower = 6
	}
	place := map[string]string{"in": "input", "pb": "playback", "out": "output"}[c.bus]
	v.spectrum(s, frame(s, area{room.x, room.y, room.w, room.h - lower}, fmt.Sprintf("Spectrum · %s (%s)", c.name, place)), c, f.fresh(now, "bands", c.keys...), now, dt)
	half := room.w / 2
	v.loudCard(s, frame(s, area{room.x, room.y + room.h - lower, half, lower}, "Loudness"), c, f.fresh(now, "loud", c.id()))
	v.sidesCard(s, frame(s, area{room.x + half, room.y + room.h - lower, room.w - half, lower}, "Stereo"), c, f.fresh(now, "sides", c.id()), dt)
	return want
}

func (v *view) spectrum(s tcell.Screen, a area, c cell, fresh bool, now time.Time, dt float64) {
	centres, floor := v.feed.audio.Bands, floors[v.floorAt]
	if a.h < 4 || len(centres) == 0 {
		return
	}
	const scale = 4
	height, pitch := a.h-1, max(1, (a.w-scale)/len(centres))
	for db := 0.0; db >= floor; db -= 20 {
		y := a.y + height - 1 - min(height-1, int(share(db, floor)*float64(height)))
		textRight(s, a.x, y, scale-1, dim, fmt.Sprintf("%.0f", db))
	}
	had := v.bands[c.id()]
	if len(had) != len(centres) {
		had = make([]float64, len(centres))
	}
	named := 0
	for i := range centres {
		now1 := noLevel
		for _, key := range c.keys {
			if b := v.feed.frame.Bands[key]; fresh && i < len(b) {
				now1 = math.Max(now1, b[i]) // the louder side, as the console does
			}
		}
		had[i] += (power(now1) - had[i]) * (1 - math.Exp(-dt/bandTau))
		db := decibels(had[i])
		x := a.x + scale + i*pitch
		if x+pitch > a.x+a.w {
			break
		}
		barUpward(s, x, a.y+height-1, max(1, pitch-1), height, db, v.hold(fmt.Sprintf("%s band %d", c.id(), i), db, now), floor)
		name := fmt.Sprintf("%g", centres[i])
		if centres[i] >= 1000 {
			name = fmt.Sprintf("%gk", centres[i]/1000)
		}
		if x >= named && x+len(name) <= a.x+a.w {
			named = x + text(s, x, a.y+height, len(name), dim, name) + 1
		}
	}
	v.bands[c.id()] = had
}

func (v *view) loudCard(s tcell.Screen, a area, c cell, fresh bool) {
	l := v.feed.loudness[c.id()]
	if l == nil {
		l = &loudness{peak: noLevel}
	}
	moment, short := noLevel, noLevel
	if fresh {
		moment, short = decibels(l.mean(4)), decibels(l.mean(30))
	}
	for i, row := range []struct {
		name string
		db   float64
		unit string
	}{{"Momentary (0.4 s)", moment, "LUFS"}, {"Short term (3 s)", short, "LUFS"}, {"Since the start", l.integrated(), "LUFS"}, {"True peak", l.peak, "dBTP"}} {
		if i >= a.h {
			return
		}
		text(s, a.x, a.y+i, a.w, dim, row.name)
		style := bright
		if row.unit == "dBTP" && row.db > -1 {
			style = alarm
		}
		textRight(s, a.x, a.y+i, min(a.w, 32), style, fmt.Sprintf("%s %s", figure(row.db), row.unit))
	}
}

func (v *view) sidesCard(s tcell.Screen, a area, c cell, fresh bool, dt float64) {
	if a.h < 4 {
		return
	}
	if len(c.keys) != 2 {
		text(s, a.x, a.y, a.w, dim, "A mono channel has no second side.")
		return
	}
	if !v.feed.together(c) {
		text(s, a.x, a.y, a.w, dim, "Its sides are on different devices.")
		return
	}
	if !fresh {
		delete(v.mixed, c.id()) // what comes after the pause is another sound
		text(s, a.x, a.y, a.w, dim, "Not measured now.")
		return
	}
	d := v.feed.frame.Sides[c.id()]
	m, going := v.mixed[c.id()]
	k := 1 - math.Exp(-dt/sidesTau)
	if !going {
		k = 1
	}
	m = sides{m.LL + (d.LL-m.LL)*k, m.RR + (d.RR-m.RR)*k, m.LR + (d.LR-m.LR)*k}
	v.mixed[c.id()] = m
	if m.LL < power(-80) && m.RR < power(-80) {
		text(s, a.x, a.y, a.w, dim, "Silent.")
		return
	}
	together, style := 0.0, accent
	if m.LL > 0 && m.RR > 0 {
		together = m.LR / math.Sqrt(m.LL*m.RR)
	}
	if together < 0 {
		style = alarm
	}
	run := min(a.w, 40)
	text(s, a.x, a.y, a.w, dim, "Phase correlation")
	textRight(s, a.x, a.y, run, bright, fmt.Sprintf("%+.2f", together))
	pointer(s, a.x, a.y+1, run, together, style)
	lean := decibels(m.RR) - decibels(m.LL)
	side := "centre"
	if lean <= -0.1 {
		side = fmt.Sprintf("L +%.1f dB", -lean)
	} else if lean >= 0.1 {
		side = fmt.Sprintf("R +%.1f dB", lean)
	}
	text(s, a.x, a.y+2, a.w, dim, "Stereo balance")
	textRight(s, a.x, a.y+2, run, bright, side)
	pointer(s, a.x, a.y+3, run, lean/12, accent)
}
