package term

import (
	"fmt"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gdamore/tcell/v2"
)

// writer sends changes one after another. While one is under way only the last value for
// the same control waits, so a key that is held down does not queue up.
type writer struct {
	mu    sync.Mutex
	order []string
	jobs  map[string]func() error
	wake  chan struct{}
	said  string
	at    time.Time
}

func newWriter() *writer {
	return &writer{jobs: map[string]func() error{}, wake: make(chan struct{}, 1)}
}

func (w *writer) put(id string, job func() error) {
	w.mu.Lock()
	if w.jobs[id] == nil {
		w.order = append(w.order, id)
	}
	w.jobs[id] = job
	w.mu.Unlock()
	select {
	case w.wake <- struct{}{}:
	default:
	}
}

func (w *writer) run(stop <-chan struct{}) {
	for {
		select {
		case <-stop:
			return
		case <-w.wake:
		}
		for w.next() {
		}
	}
}

func (w *writer) next() bool {
	w.mu.Lock()
	if len(w.order) == 0 {
		w.mu.Unlock()
		return false
	}
	id := w.order[0]
	job := w.jobs[id]
	w.order = w.order[1:]
	delete(w.jobs, id)
	w.mu.Unlock()
	if err := job(); err != nil {
		w.say(err.Error())
	}
	return true
}

func (w *writer) say(what string) {
	w.mu.Lock()
	w.said, w.at = what, time.Now()
	w.mu.Unlock()
}

func (w *writer) notice(now time.Time) string {
	w.mu.Lock()
	defer w.mu.Unlock()
	if now.Sub(w.at) > 6*time.Second {
		return ""
	}
	return w.said
}

// sheet is a question over the page: a number to type, or a list to choose from.
type sheet struct {
	title  string
	list   []string
	at     int
	typed  string
	note   string
	number func(float64) string // answers with what is wrong, or ""
	pick   func(int)

	whole, lines area // where it was drawn, for the mouse
	first        int
}

// key answers true once the sheet is done with.
func (q *sheet) key(e *tcell.EventKey) bool {
	switch e.Key() {
	case tcell.KeyEscape, tcell.KeyCtrlC:
		return true
	case tcell.KeyUp:
		q.at = max(0, q.at-1)
	case tcell.KeyDown:
		q.at = min(len(q.list)-1, q.at+1)
	case tcell.KeyPgUp:
		q.at = max(0, q.at-10)
	case tcell.KeyPgDn:
		q.at = min(len(q.list)-1, q.at+10)
	case tcell.KeyBackspace, tcell.KeyBackspace2:
		if q.typed != "" {
			q.typed = q.typed[:len(q.typed)-1]
		}
		q.note = ""
	case tcell.KeyRune:
		if q.number != nil && strings.ContainsRune("0123456789.,+-", e.Rune()) && len(q.typed) < 8 {
			q.typed, q.note = q.typed+string(e.Rune()), ""
		}
	case tcell.KeyEnter:
		if q.number == nil {
			if len(q.list) > 0 {
				q.pick(q.at)
			}
			return true
		}
		n, err := strconv.ParseFloat(strings.Replace(q.typed, ",", ".", 1), 64)
		if err != nil {
			q.note = "Type a number."
			return false
		}
		q.note = q.number(n)
		return q.note == ""
	}
	return false
}

func (q *sheet) draw(s tcell.Screen, w, h int) {
	width, rows := len([]rune(q.title))+6, len(q.list)
	for _, line := range append([]string{q.note}, q.list...) {
		width = max(width, len([]rune(line))+6)
	}
	if q.number != nil {
		rows = 2
	}
	width, rows = min(w, max(width, 30)), min(h-4, rows)
	if rows < 1 {
		return
	}
	a := area{(w - width) / 2, max(0, (h-rows-2)/2), width, rows + 2}
	for y := a.y; y < a.y+a.h; y++ {
		text(s, a.x, y, a.w, plain, strings.Repeat(" ", a.w))
	}
	in := frame(s, a, q.title)
	q.whole, q.lines = a, in
	if q.number != nil {
		text(s, in.x, in.y, in.w, bright, q.typed+"▏")
		text(s, in.x, in.y+1, in.w, alarm, q.note)
		return
	}
	first := max(0, min(q.at-rows/2, len(q.list)-rows))
	q.first = first
	for i := range rows {
		style := plain
		if first+i == q.at {
			style = accent.Reverse(true)
		}
		text(s, in.x, in.y+i, in.w, style, fmt.Sprintf(" %-*s", in.w-1, q.list[first+i]))
	}
}

// largeRise is the step up that is asked about, as in the console.
const largeRise = 12.0

// typeLevel asks for a level. One that is much louder than it is by then has to be confirmed.
func typeLevel(title string, from func() float64, low, high float64, set func(float64)) *sheet {
	asked := low - 1
	return &sheet{title: title, number: func(to float64) string {
		if to < low || to > high {
			return fmt.Sprintf("From %g to %g.", low, high)
		}
		if rise := to - max(from(), low); rise > largeRise && to != asked {
			asked = to
			return fmt.Sprintf("%.0f dB louder. Enter again to confirm.", rise)
		}
		set(to)
		return ""
	}}
}
