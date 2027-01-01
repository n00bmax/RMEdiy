package term

import (
	"fmt"
	"math"
	"slices"
	"strings"
	"time"

	"github.com/gdamore/tcell/v2"
)

const (
	pageMeters = iota
	pageAnalyser
	pageMixer
	pageSpeakers
	pageADI
	pageBoards
	pageLog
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
	detail   bool // stacked stereo lanes on Meters and Mixer
	last     time.Time
	bars     map[string]float64
	peaks    map[string]held
	bands    map[string][]float64
	mixed    map[string]sides
	active   map[string]time.Time
	quitting bool
	tag      string            // which card is being drawn: each has its own ballistics
	first    map[string]string // the channel a card without one took
	log      func() []string   // what the server under this terminal says, or nil

	client *client
	out    *writer
	asking *sheet // only the event loop touches it
	// What a worker wants to ask comes through here.
	questions chan louder
	switches  int // how many switches of sets were asked for
	sent      map[string]sent

	mix, mixRow int // the output whose mix is shown, or -1, and the row
	mixAt       [3]int
	mixID       [3]string // the selected channel of each row
	showing     int       // which channels the mixer lists

	query   string
	finding bool // the search is being typed
	helping bool
	helpAt  int // its first line, in a window too low for all of it

	tall    bool // upright meters on Meters
	wide    bool // the analyser is all spectrum
	spatial bool // the speaker set as it stands in the room
	zones   []zone
	pressed bool // the mouse button is down

	cursor int  // the marked band, or -1
	frozen bool // the spectrum stands still
	stay   bool // held peaks of the spectrum stay until they are reset
	most   map[string][]float64
	setAt  int
	listed time.Time // until when the list of channels is open
	calm   bool      // fewer pictures a second

	adi       *adiModel
	adiAsked  bool
	adiLoaded time.Time
	adiPart   int
	adiAt     int

	boards          *boards
	boardAt, cardAt int
}

var (
	pages  = []string{"Meters", "Analyser", "Mixer", "Speakers", "ADI-2", "Dashboards", "Log"}
	buses  = []string{"", "in", "pb", "out", "madi"}
	rows   = []string{"With signal", "Inputs", "Playback", "Outputs", "Converters"}
	places = map[string]string{"in": "input", "pb": "playback", "out": "output", "madi": "converter"}
	floors = []float64{-60, -90, -40}
)

func newView(f *feed) *view {
	b := &boards{}
	b.tidy()
	return &view{feed: f, bars: map[string]float64{}, peaks: map[string]held{}, bands: map[string][]float64{},
		mixed: map[string]sides{}, active: map[string]time.Time{}, first: map[string]string{}, sent: map[string]sent{},
		out: newWriter(), mix: -1, cursor: -1, most: map[string][]float64{}, boards: b, questions: make(chan louder, 1)}
}

// Options say what to show. Log is there when the server runs under this terminal.
type Options struct {
	Address, Key string
	// Calm draws fewer pictures a second, for a slow line.
	Calm bool
	Log  func() []string
}

// Run shows the RMEdiy at an address until somebody presses q.
func Run(o Options) error {
	at, err := socketURL(o.Address)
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
	screen.EnableMouse(tcell.MouseButtonEvents)
	v, stop := newView(newFeed()), make(chan struct{})
	defer close(stop)
	v.client, v.log, v.boards = newClient(at, o.Key), o.Log, loadBoards()
	v.calm = o.Calm
	go v.out.run(stop)
	go v.feed.run(at, o.Key, stop)
	events, tick := make(chan tcell.Event, 16), time.NewTicker(time.Second/30)
	defer tick.Stop()
	go screen.ChannelEvents(events, stop)
	pressed := false // a key is answered at once, however few pictures are drawn
	for !v.quitting {
		select {
		case e, ok := <-events:
			if !ok {
				return nil
			}
			switch e := e.(type) {
			case *tcell.EventKey:
				v.key(e)
				pressed = true
			case *tcell.EventMouse:
				v.mouse(e)
				pressed = true
			case *tcell.EventResize:
				screen.Sync()
			}
		case q := <-v.questions:
			v.askLouder(q)
			pressed = true
		case now := <-tick.C:
			if v.calm && now.Sub(v.last) < time.Second/8 && !pressed {
				continue
			}
			pressed = false
			v.draw(screen, now)
			screen.Show()
		}
	}
	return nil
}

func (v *view) pageCount() int {
	if v.log == nil {
		return len(pages) - 1
	}
	return len(pages)
}

func (v *view) key(e *tcell.EventKey) {
	if v.asking != nil {
		// What an answer does may look at the feed, or ask the next question.
		v.feed.mu.Lock()
		asked := v.asking
		if asked.key(e) && v.asking == asked {
			v.asking = nil
		}
		v.feed.mu.Unlock()
		return
	}
	if e.Key() == tcell.KeyCtrlC {
		v.quitting = true
		return
	}
	if v.helping {
		switch e.Key() {
		case tcell.KeyDown, tcell.KeyPgDn:
			v.helpAt++
		case tcell.KeyUp, tcell.KeyPgUp:
			v.helpAt--
		default:
			v.helping = false
		}
		return
	}
	if v.canFind() && v.findKey(e) {
		return
	}
	was := v.page
	defer func() {
		if v.page != was {
			v.query, v.finding = "", false
		}
	}()
	switch e.Key() {
	case tcell.KeyTab:
		v.page = (v.page + 1) % v.pageCount()
		return
	case tcell.KeyBacktab:
		v.page = (v.page + v.pageCount() - 1) % v.pageCount()
		return
	}
	switch r := e.Rune(); {
	case r == 'q':
		v.quitting = true
		return
	case r >= '1' && int(r-'1') < v.pageCount():
		v.page = int(r - '1')
		return
	case r == 'f':
		v.floorAt = (v.floorAt + 1) % len(floors)
		return
	case r == 'v' && v.page == pageMeters:
		v.detail, v.tall = !v.detail && !v.tall, v.detail && !v.tall
		v.scroll = 0
		return
	case r == 'v' && v.page == pageAnalyser:
		v.wide = !v.wide
		return
	case r == 'v' && v.page == pageMixer:
		v.detail = !v.detail
		return
	case r == 'v' && v.page == pageSpeakers:
		v.spatial = !v.spatial
		return
	case r == '?':
		v.helping, v.helpAt = true, 0
		return
	case r == '/' && v.canFind():
		v.finding = true
		return
	case r == 'z':
		v.calm = !v.calm
		v.out.say(map[bool]string{true: "8 pictures a second", false: "30 pictures a second"}[v.calm])
		return
	case r == 'r':
		v.peaks, v.most = map[string]held{}, map[string][]float64{}
		return
	case r == 'R':
		v.feed.mu.Lock()
		v.feed.loudness = map[string]*loudness{}
		v.feed.mu.Unlock()
		return
	}
	switch v.page {
	case pageMixer:
		v.mixerKey(e, time.Now())
		return
	case pageSpeakers:
		v.speakerKey(e, time.Now())
		return
	case pageADI:
		v.adiKey(e, time.Now())
		return
	case pageBoards:
		v.boardKey(e)
		return
	}
	step := map[tcell.Key]int{tcell.KeyUp: -1, tcell.KeyDown: 1, tcell.KeyPgUp: -10, tcell.KeyPgDn: 10}[e.Key()]
	switch {
	case v.page == pageAnalyser:
		if step != 0 {
			v.choose(step)
		}
		switch {
		case e.Key() == tcell.KeyLeft:
			v.moveCursor(-1)
		case e.Key() == tcell.KeyRight:
			v.moveCursor(1)
		case e.Key() == tcell.KeyEscape:
			v.cursor = -1
		case e.Rune() == ' ':
			v.frozen = !v.frozen
		case e.Rune() == 'p':
			v.stay, v.most = !v.stay, map[string][]float64{}
		}
	case e.Key() == tcell.KeyLeft:
		v.busOf, v.scroll = (v.busOf+len(rows)-1)%len(rows), 0
	case e.Key() == tcell.KeyRight:
		v.busOf, v.scroll = (v.busOf+1)%len(rows), 0
	default:
		v.scroll += step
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
	v.chosen, v.listed = list[max(0, min(len(list)-1, at+step))].id(), time.Now().Add(listFor)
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
	key = v.tag + key
	if had, ok := v.bars[key]; ok {
		db = math.Max(db, had-release*dt)
	}
	v.bars[key] = db
	return db
}

func (v *view) hold(key string, db float64, now time.Time) float64 {
	key = v.tag + key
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
	v.zones = v.zones[:0]
	w, h := s.Size()
	f.mu.Lock()
	compactKeys := w < 110
	x := 1 + text(s, 1, 0, w, accent.Bold(true), "RMEdiy") + 2
	for i, name := range pages[:v.pageCount()] {
		style := dim
		tab := fmt.Sprintf(" %d %s ", i+1, name)
		if i == v.page {
			style = bright.Reverse(true)
		} else if compactKeys {
			tab = fmt.Sprintf(" %d ", i+1)
		}
		wide := text(s, x, 0, w-x, style, tab)
		v.takes(area{x, 0, wide, 1}, func(int, int) { v.tap(rune('1' + i)) }, nil)
		x += wide + 1
	}
	state, style := f.device, accent
	if f.trouble != "" {
		state, style = "not connected: "+f.trouble, alarm
	} else if !f.online {
		state, style = "TotalMix is not answering", alarm
	}
	textRight(s, x, 0, w-x-1, style, state)
	if line, loud := v.mainOut(); f.trouble == "" && line != "" {
		ink := bright
		if loud {
			ink = alarm.Bold(true)
		}
		if left := w - 1 - len([]rune(state)) - 3; left-x > len(line) {
			textRight(s, x, 0, left-x, ink, line)
		} else if w-x-1 > len(line) { // the unit's name gives way
			textRight(s, x, 0, w-x-1, ink, "   "+line)
		}
	}
	room, want := area{0, 1, w, h - 2}, shown{RMS: true}
	detailed := v.detail && w >= 60 && h >= 8
	viewKey := "v detail"
	if detailed {
		viewKey = "v compact"
	} else if w < 60 || h < 8 {
		viewKey = "detail needs 60×8"
	}
	keys := ""
	switch v.page {
	case pageMeters:
		keys = viewKey + "  / search  ←→ row  ↑↓ scroll  f scale  r reset peaks"
		if compactKeys {
			keys = viewKey + "  / search  ←→ bus  ↑↓ scroll"
		}
		switch {
		case v.tall && room.h >= bridgeLeast && room.w >= 40:
			keys = strings.Replace(keys, viewKey, "v compact", 1)
			v.bridge(s, room, now, dt)
		case v.tall:
			keys = strings.Replace(keys, viewKey, "the bridge needs more room", 1)
			v.meters(s, room, now, dt)
		case detailed:
			keys = strings.Replace(keys, viewKey, "v bridge", 1)
			v.detailRows(s, room, now, dt)
		default:
			v.meters(s, room, now, dt)
		}
	case pageAnalyser:
		keys = "v " + map[bool]string{false: "spectrum only", true: "all cards"}[v.wide] + "  ↑↓ channel  ←→ cursor  Space freeze  p peaks stay  r reset peaks  R restart loudness"
		if compactKeys {
			keys = "↑↓ channel  ←→ cursor  Space freeze  R loudness"
		}
		want = v.analyser(s, room, now, dt)
	case pageMixer:
		keys = viewKey + "  / search  a " + showNames[v.showing] + "  o output  ↑↓←→  ± dB  m mute  s solo/cue  Enter type"
		if compactKeys {
			keys = viewKey + "  /  a " + showNames[v.showing] + "  o mix  ± dB  m/s  Enter"
		}
		if detailed {
			v.detailRows(s, room, now, dt)
		} else {
			v.mixer(s, room, now, dt)
		}
	case pageSpeakers:
		keys = "v " + map[bool]string{false: "in the room", true: "as a list"}[v.spatial] + "   ↑↓ set   Enter play it   ± level   l type   m mute   d dim   s sub"
		v.speakerPage(s, room, now, dt)
	case pageADI:
		keys = "←→ part   ↑↓ setting   Enter change   +- step"
		want = shown{}
		v.adiPage(s, room, now)
	case pageBoards:
		keys = "↑↓ element   a add   c channel   w t size   <> move   x remove   n b X dashboard"
		want = v.boardPage(s, room, now, dt)
	case pageLog:
		keys = "The server's own messages"
		want = shown{}
		var lines []string
		if v.log != nil {
			lines = v.log()
		}
		for i, line := range lines[max(0, len(lines)-max(0, room.h)):] {
			text(s, 1, room.y+i, w-2, plain, line)
		}
	}
	if said := v.out.notice(now); said != "" {
		text(s, 1, h-1, w-2, alarm, said)
	} else if v.finding {
		text(s, 1, h-1, w-2, bright, "/"+v.query+"▏  Enter keep   Esc end")
	} else {
		if v.query != "" {
			keys = fmt.Sprintf("Searching %q, Esc ends it   ", v.query) + keys
		}
		suffix := "   ? keys   q quit"
		if compactKeys {
			suffix = "  ? keys"
		}
		text(s, 1, h-1, w-2, dim, keys+suffix)
	}
	if v.asking != nil {
		v.asking.draw(s, w, h)
		v.sheetMouse(w, h)
	} else if v.helping {
		v.drawHelp(s, w, h)
	}
	f.mu.Unlock()
	f.ask(want)
}

func (v *view) meters(s tcell.Screen, room area, now time.Time, dt float64) {
	x := v.rowTabs(s, room)
	head := "hold"
	if v.hasRMS(now) {
		head = "RMS   hold"
	}
	textRight(s, x, room.y, room.w-x-1, dim, head+" dBFS")
	list, visible := v.matching(v.withSignal(buses[v.busOf], now)), max(0, room.h-1)
	v.scroll = max(0, min(v.scroll, len(list)-visible))
	v.meterRows(s, area{room.x + 1, room.y + 1, room.w - 2, visible}, list[v.scroll:], now, dt)
}

// rowTabs are the names of the rows over the meters. It returns where they end.
func (v *view) rowTabs(s tcell.Screen, room area) int {
	x := room.x + 1
	v.scrolls(room)
	for i, name := range rows {
		style := dim
		if i == v.busOf {
			style = accent.Bold(true)
		}
		wide := text(s, x, room.y, room.w-x, style, name)
		v.takes(area{x, room.y, wide, 1}, func(int, int) { v.busOf, v.scroll = i, 0 }, nil)
		x += wide + 3
	}
	return x
}

// scrolls makes the wheel move the list on Meters.
func (v *view) scrolls(room area) {
	v.takes(room, nil, func(step int) { v.scroll = max(0, v.scroll+3*step) })
}

func (v *view) hasRMS(now time.Time) bool {
	return now.Sub(v.feed.rmsAt) < stale && len(v.feed.rms) > 0
}

// withSignal lists a row, or with no row named every channel that had a level lately.
func (v *view) withSignal(bus string, now time.Time) (list []cell) {
	for _, c := range v.feed.cells() {
		for _, k := range c.keys {
			if db := v.feed.level(k); db > quiet {
				v.active[c.id()] = now
			}
		}
		if c.bus == bus || (bus == "" && now.Sub(v.active[c.id()]) <= keepShown) {
			list = append(list, c)
		}
	}
	return list
}

// meterRows draws one channel a line, as many as there is room for.
func (v *view) meterRows(s tcell.Screen, a area, list []cell, now time.Time, dt float64) {
	if len(list) == 0 && a.h > 0 {
		text(s, a.x+1, a.y+min(1, a.h-1), a.w, dim, v.nothing())
	}
	const label, side = 23, 13
	run := max(0, a.w-label-side)
	for i, c := range list[:min(len(list), max(0, a.h))] {
		y := a.y + i
		text(s, a.x, y, 3, dim, map[string]string{"madi": "cnv"}[c.bus]+map[bool]string{true: c.bus}[c.bus != "madi"])
		text(s, a.x+4, y, label-5, plain, c.name)
		if isRange(c.keys[0]) {
			v.meter(s, area{a.x + label, y, run, 1}, c.keys[0], now, dt)
			textRight(s, a.x+a.w-side, y, side, plain, ranges8QS[steps8QS(v.feed.level(c.keys[0]))])
			continue
		}
		lane := run / len(c.keys)
		rms := noLevel
		for n, key := range c.keys {
			v.meter(s, area{a.x + label + n*lane, y, lane - min(1, len(c.keys)-1), 1}, key, now, dt)
			if pair, ok := v.feed.rms[key]; ok {
				rms = math.Max(rms, pair[0])
			}
		}
		peak := v.top(c, now)
		line := figure(peak)
		if v.hasRMS(now) && c.bus != "madi" {
			line = fmt.Sprintf("%s  %5s", figure(rms), line)
		}
		style := plain
		if peak >= -0.05 {
			style = alarm
		}
		textRight(s, a.x+a.w-side, y, side, style, line)
	}
}

// meter draws one bar: the RMS where there is one, else the peak, and the held peak.
func (v *view) meter(s tcell.Screen, a area, key string, now time.Time, dt float64) {
	if a.w < 1 {
		return
	}
	if isRange(key) {
		stepsAcross(s, a, steps8QS(v.feed.level(key)))
		return
	}
	bar, top := v.meterValues(key, now, dt)
	barAcross(s, a.x, a.y, a.w, bar, top, floors[v.floorAt], false)
}

func (v *view) meterValues(key string, now time.Time, dt float64) (float64, float64) {
	db := v.feed.level(key)
	bar, top := v.bar(key, db, dt), v.hold(key, db, now)
	if pair, ok := v.feed.rms[key]; ok && v.hasRMS(now) {
		bar = pair[0]
	}
	return bar, top
}

func (v *view) analyser(s tcell.Screen, room area, now time.Time, dt float64) shown {
	f, want := v.feed, shown{RMS: true}
	list := v.measurable()
	if why := v.whyNot(list); why != "" {
		text(s, 2, room.y+1, room.w-4, dim, why)
		return want
	}
	at := slices.IndexFunc(list, func(c cell) bool { return c.id() == v.chosen })
	if at < 0 { // the loudest one to begin with
		at = v.loudest(list)
		v.chosen = list[at].id()
	}
	c := list[at]
	v.takes(room, func(int, int) { v.listed = now.Add(listFor) }, v.choose)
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
	if v.wide {
		v.spectrum(s, frame(s, room, fmt.Sprintf("Spectrum · %s (%s)%s%s", c.name, places[c.bus], v.inShort(c, now), v.atCursor(c))), c, f.fresh(now, "bands", c.keys...), now, dt)
		v.channelList(s, room, list, at, now)
		return want
	}
	v.spectrum(s, frame(s, area{room.x, room.y, room.w, room.h - lower}, fmt.Sprintf("Spectrum · %s (%s)%s", c.name, places[c.bus], v.atCursor(c))), c, f.fresh(now, "bands", c.keys...), now, dt)
	half := room.w / 2
	v.loudCard(s, frame(s, area{room.x, room.y + room.h - lower, half, lower}, "Loudness"), c, f.fresh(now, "loud", c.id()))
	defer v.channelList(s, room, list, at, now)
	v.sidesCard(s, frame(s, area{room.x + half, room.y + room.h - lower, room.w - half, lower}, "Stereo"), c, f.fresh(now, "sides", c.id()), dt)
	return want
}

// whyNot says why there is nothing to measure, or "".
func (v *view) whyNot(list []cell) string {
	a := v.feed.audio
	switch {
	case len(list) > 0:
		return ""
	case !a.Built && len(a.Bands) == 0:
		return "This RMEdiy was built without the audio measurement."
	case !a.Enabled:
		return "The audio measurement is off. Turn it on in Setup, in the web console."
	}
	return "No channel can be measured. " + a.Problem
}

// loudest is where the loudest channel stands in a list, or -1 in an empty one.
func (v *view) loudest(list []cell) int {
	at, top := -1, math.Inf(-1)
	for i, c := range list {
		for _, key := range c.keys {
			if db := v.feed.level(key); db > top {
				at, top = i, db
			}
		}
	}
	return at
}

func (v *view) spectrum(s tcell.Screen, a area, c cell, fresh bool, now time.Time, dt float64) {
	centres, floor := v.feed.audio.Bands, floors[v.floorAt]
	if a.h < 4 || len(centres) == 0 {
		return
	}
	const scale = 4
	height, wide := a.h-1, max(len(centres), a.w-scale) // what is left over is spread among the bands
	for db := 0.0; db >= floor; db -= 20 {
		y := a.y + height - 1 - min(height-1, int(share(db, floor)*float64(height)))
		textRight(s, a.x, y, scale-1, dim, fmt.Sprintf("%.0f", db))
	}
	had := v.bands[v.tag+c.id()]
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
		still := v.frozen && v.page == pageAnalyser
		if !still {
			had[i] += (power(now1) - had[i]) * (1 - math.Exp(-dt/bandTau))
		}
		db := decibels(had[i])
		x, next := a.x+scale+i*wide/len(centres), a.x+scale+(i+1)*wide/len(centres)
		if next > a.x+a.w {
			break
		}
		top := v.bandTop(c, i, len(centres), db, still, now)
		barUpward(s, x, a.y+height-1, max(1, next-x-1), height, db, top, floor)
		if v.page == pageAnalyser {
			v.takes(area{x, a.y, next - x, a.h}, func(int, int) {
				if v.cursor == i {
					v.cursor = -1
				} else {
					v.cursor = i
				}
			}, nil)
		}
		name, ink := hertz(centres[i]), dim
		if v.page == pageAnalyser && i == v.cursor {
			ink = accent.Reverse(true)
			text(s, x, a.y+height, next-x, ink, strings.Repeat(" ", next-x))
			named = x // the marked band always has its name
		}
		if x >= named && x+len(name) <= a.x+a.w {
			named = x + text(s, x, a.y+height, len(name), ink, name) + 1
		}
	}
	v.bands[v.tag+c.id()] = had
}

// bandTop is a band's held peak: it falls again, or stays until it is reset.
func (v *view) bandTop(c cell, i, n int, db float64, still bool, now time.Time) float64 {
	id := v.tag + c.id()
	most := v.most[id]
	if len(most) != n {
		most = slices.Repeat([]float64{noLevel}, n)
		v.most[id] = most
	}
	if still {
		return most[i]
	}
	held := v.hold(fmt.Sprintf("%s band %d", c.id(), i), db, now)
	if !v.stay {
		most[i] = held
	}
	most[i] = max(most[i], held)
	return most[i]
}

// atCursor is what the marked band reads, for the title.
// inShort is the loudness in the title, for when the spectrum has the page to itself.
func (v *view) inShort(c cell, now time.Time) string {
	l := v.feed.loudness[c.id()]
	if l == nil || !v.feed.fresh(now, "loud", c.id()) {
		return ""
	}
	return fmt.Sprintf(" · %s LUFS, peak %s dBTP", figure(decibels(l.mean(4))), figure(l.peak))
}

func (v *view) atCursor(c cell) string {
	line := ""
	if at := v.cursor; at >= 0 && at < len(v.feed.audio.Bands) && at < len(v.bands[c.id()]) && at < len(v.most[c.id()]) {
		line = fmt.Sprintf(" · %s Hz %s dB, peak %s", hertz(v.feed.audio.Bands[at]), figure(decibels(v.bands[c.id()][at])), figure(v.most[c.id()][at]))
	}
	if v.frozen {
		line += " · frozen"
	}
	return line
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
		delete(v.mixed, v.tag+c.id()) // what comes after the pause is another sound
		text(s, a.x, a.y, a.w, dim, "Not measured now.")
		return
	}
	d := v.feed.frame.Sides[c.id()]
	m, going := v.mixed[v.tag+c.id()]
	k := 1 - math.Exp(-dt/sidesTau)
	if !going {
		k = 1
	}
	m = sides{m.LL + (d.LL-m.LL)*k, m.RR + (d.RR-m.RR)*k, m.LR + (d.LR-m.LR)*k}
	v.mixed[v.tag+c.id()] = m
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
