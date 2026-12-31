package tmremote

import (
	"context"
	"errors"
	"math"
	"sync"
	"time"
)

// Trim moves every open send of one input or playback channel by the same number of
// dB, as the T button in TotalMix does. The host does the work: it takes a new value
// for the channel's highest send and moves the others along, except into outputs set
// to No Trim. It is the one mixer control this client sends.

const (
	faderTop  = 6
	trimTries = 4
	trimWait  = 120 * time.Millisecond
	closeTo   = 0.02 // dB
)

// Link is the open session, for whoever wants to send something over it.
type Link struct {
	turn sync.Mutex // one trim at a time

	mu     sync.Mutex
	mixer  map[uint32][4]byte // nil while there is no session
	write  func([]byte) error
	id     uint16
	number uint16
	moved  chan struct{} // closed and replaced when the host reports a change
	// Where the channel stood when the drag began. Every step is judged from there, so
	// one confirmation that comes late does not make the next steps look refused.
	drag  string
	base  float32
	stood map[int]float32
	// The source whose last trim was not confirmed. Its summary may be out of date.
	unsure uint32
}

func (l *Link) open(id uint16, mixer map[uint32][4]byte, write func([]byte) error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.id, l.mixer, l.write, l.number, l.drag, l.unsure = id, mixer, write, 1, "", 0
	l.moved = make(chan struct{})
}

func (l *Link) close() {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.mixer, l.write = nil, nil
}

// merge takes over what the host reported.
func (l *Link) merge(rec map[uint32][4]byte) {
	l.mu.Lock()
	defer l.mu.Unlock()
	for key, v := range rec {
		l.mixer[key] = v
	}
	close(l.moved)
	l.moved = make(chan struct{})
}

func (l *Link) state() State {
	l.mu.Lock()
	defer l.mu.Unlock()
	return parseState(l.mixer)
}

func level(v [4]byte) float32 { return math.Float32frombits(le.Uint32(v[:])) }

// sendsOf is the open sends of a source, by output. The caller holds the lock.
func (l *Link) sendsOf(source uint32) map[int]float32 {
	out := map[int]float32{}
	for d := uint32(2); d < 256; d++ {
		if v, ok := l.mixer[source|d<<8]; ok && level(v) > off {
			out[int(d-2)] = level(v)
		}
	}
	return out
}

var (
	ErrNoSession = errors.New("TotalMix's Network Remote is not answering")
	ErrClosed    = errors.New("this channel feeds no output, so there is nothing to trim")
	ErrNoAnswer  = errors.New("TotalMix did not confirm the trim")
)

// Trim moves the sends of a source by `by` dB and gives their levels as the host then
// reports them. With a drag name, `by` counts from where the drag began, so a step that
// was skipped is made up by the next.
func (l *Link) Trim(ctx context.Context, row, source int, by float32, drag string) (map[int]float32, error) {
	if row < 0 || row > 1 || source < 0 || source > 255 || math.IsNaN(float64(by)) || math.IsInf(float64(by), 0) {
		return nil, errors.New("trim needs an input or playback channel and a number of dB")
	}
	l.turn.Lock()
	defer l.turn.Unlock()
	l.mu.Lock()
	if l.mixer == nil {
		l.mu.Unlock()
		return nil, ErrNoSession
	}
	key := uint32(0x40+row)<<24 | uint32(source)<<16
	top, known := l.mixer[key]
	before := l.sendsOf(key)
	if !known || level(top) <= off || len(before) == 0 {
		l.mu.Unlock()
		return nil, ErrClosed
	}
	now := level(top)
	if l.unsure == key {
		now = off
		for _, v := range before {
			now = max(now, v)
		}
	}
	if drag == "" || l.drag != drag {
		l.drag, l.base, l.stood = drag, now, before
	}
	want := min(max(l.base+by, off), faderTop)
	if l.unsure != key && math.Abs(float64(want-now)) < 0.001 {
		l.mu.Unlock()
		return before, nil
	}
	stood, change := l.stood, want-l.base
	if l.number++; l.number < 2 { // 1 is the Post FX setting
		l.number = 2
	}
	b := []byte{5, 0x5a, 0, 0, 0, 0, 16, 0}
	le.PutUint16(b[2:], l.id)
	le.PutUint16(b[4:], l.number)
	b = le.AppendUint32(le.AppendUint32(b, withParity(key)), math.Float32bits(want))
	mixer := l.mixer
	l.mu.Unlock()

	// The same number again changes nothing, so a lost packet may be repeated.
	for range trimTries {
		l.mu.Lock()
		write, moved := l.write, l.moved
		l.mu.Unlock()
		if write == nil {
			return nil, ErrNoSession
		}
		if err := write(b); err != nil {
			return nil, err
		}
		late := time.After(trimWait)
		for waiting := true; waiting; {
			select {
			case <-ctx.Done():
				return nil, ctx.Err()
			case <-late:
				waiting = false
			case <-moved:
			}
			l.mu.Lock()
			moved = l.moved
			if l.mixer == nil {
				l.mu.Unlock()
				return nil, ErrNoSession
			}
			if l.follows(key, stood, before, change) {
				l.unsure = 0
				mixer[key] = [4]byte(le.AppendUint32(nil, math.Float32bits(want))) // the host repeats it a second later
				levels := map[int]float32{}
				for d := range before {
					levels[d] = max(level(l.mixer[key|uint32(d+2)<<8]), off)
				}
				l.mu.Unlock()
				return levels, nil
			}
			l.mu.Unlock()
		}
	}
	l.mu.Lock()
	l.unsure = key
	l.mu.Unlock()
	return nil, ErrNoAnswer
}

// follows says whether a send stands where the drag wants it. One is enough: the host
// reports them together, and those into a No Trim output stay. It has to have moved
// since the step began or since the drag did, or an output that stays would count.
func (l *Link) follows(key uint32, stood, before map[int]float32, change float32) bool {
	for d, was := range stood {
		want := max(was+change, off)
		now := max(level(l.mixer[key|uint32(d+2)<<8]), off)
		if math.Abs(float64(now-want)) < closeTo && (math.Abs(float64(now-was)) > 0.0005 || now != before[d]) {
			return true
		}
	}
	return false
}

// withParity sets the top bit so that a key has an odd number of ones, as all have.
func withParity(key uint32) uint32 {
	ones := 0
	for v := key; v != 0; v &= v - 1 {
		ones++
	}
	if ones%2 == 0 {
		return key | 1<<31
	}
	return key
}
