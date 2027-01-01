package measure

import (
	"slices"
	"time"
)

// Cells is what is to be measured. A cell is a channel, such as "pb/0", or a pair of
// them, "pb/0,pb/1".
type Cells struct {
	Bands []string `json:"bands"`
	Fine  []string `json:"fine"` // channels with a spectrogram
	Loud  []string `json:"loud"`
	Phase []string `json:"phase"`
	Sides []string `json:"sides"` // pairs of which only the correlation is wanted
}

// All is every cell, for whatever it is wanted.
func (c Cells) All() []string { return slices.Concat(c.Bands, c.Fine, c.Loud, c.Phase, c.Sides) }

// Any says whether there is something to measure.
func (c Cells) Any() bool { return len(c.All()) > 0 }

// Each changes the five lists in the same way.
func (c Cells) Each(change func([]string) []string) Cells {
	return Cells{Bands: change(c.Bands), Fine: change(c.Fine), Loud: change(c.Loud), Phase: change(c.Phase), Sides: change(c.Sides)}
}

// AddUpTo joins two lists without repeats, up to a length.
func AddUpTo(most int, list, more []string) []string {
	for _, key := range more {
		if len(list) < most && !slices.Contains(list, key) {
			list = append(list, key)
		}
	}
	return list
}

// Reading is what was measured since the one before. Bands are the power in each
// band, in dBFS where a full scale sine reads 0.
type Reading struct {
	Bands map[string][]float64    `json:"bands"`
	Low   map[string][]float64    `json:"low"` // BandBank.Lowest, for the same cells
	Fine  map[string]FineReading  `json:"fine"`
	Loud  map[string]LoudReading  `json:"loud"`
	Phase map[string]PhaseReading `json:"phase"`
	Sides map[string]SidesReading `json:"sides"`
}

// NewReading is one that Add can fill.
func NewReading() Reading {
	return Reading{Bands: map[string][]float64{}, Low: map[string][]float64{}, Fine: map[string]FineReading{}, Loud: map[string]LoudReading{}, Phase: map[string]PhaseReading{}, Sides: map[string]SidesReading{}}
}

// For is the reading for some cells. Where a cell is measured under another name,
// from gives that name.
func (r Reading) For(c Cells, from func(string) string) Reading {
	return Reading{Bands: pick(r.Bands, c.Bands, from), Low: pick(r.Low, c.Bands, from), Fine: pick(r.Fine, c.Fine, from), Loud: pick(r.Loud, c.Loud, from),
		Phase: pick(r.Phase, c.Phase, from), Sides: pick(r.Sides, c.Sides, from)}
}

func pick[T any](got map[string]T, cells []string, from func(string) string) map[string]T {
	out := make(map[string]T, len(cells))
	for _, cell := range cells {
		if v, ok := got[from(cell)]; ok {
			out[cell] = v
		}
	}
	return out
}

// Add takes over the cells of another reading that are wanted from it.
func (r Reading) Add(more Reading, wanted func(cell string) bool) {
	add(r.Bands, more.Bands, wanted)
	add(r.Low, more.Low, wanted)
	add(r.Fine, more.Fine, wanted)
	add(r.Loud, more.Loud, wanted)
	add(r.Phase, more.Phase, wanted)
	add(r.Sides, more.Sides, wanted)
}

func add[T any](into, more map[string]T, wanted func(string) bool) {
	for cell, v := range more {
		if wanted(cell) {
			into[cell] = v
		}
	}
}

// A device that plays nothing sends nothing, which is not the same as a packet that is
// a little late.
const late = 150 * time.Millisecond

// Engine measures one stream of audio. It knows nothing of where the audio comes from:
// whoever has it calls Push from one goroutine, and Polled when there was a chance for
// audio and all there was has been pushed.
type Engine struct {
	rate   int
	keys   []string    // whose audio each channel is; "" is not known
	heard  []time.Time // when each channel last had a sound
	bands  []*BandBank // per channel, nil while nobody wants it
	fine   map[string]*FineBank
	loud   map[string]*LoudBank
	phase  map[string]*PhaseBank
	sides  map[string]*PhaseBank
	frames int // since the last reading
	begun  bool
	last   time.Time // of the last packet
	polled time.Time
}

// NewEngine is for a stream with these channels.
func NewEngine(rate int, keys []string, now time.Time) *Engine {
	return &Engine{rate: rate, keys: slices.Clone(keys), heard: make([]time.Time, len(keys)), bands: make([]*BandBank, len(keys)), last: now, polled: now}
}

// Name says whose audio each channel is. What was measured under another name is
// dropped.
func (e *Engine) Name(keys []string) {
	for c := range e.keys {
		if keys[c] != e.keys[c] {
			e.keys[c], e.bands[c] = keys[c], nil
			e.fine, e.loud, e.phase, e.sides = nil, nil, nil, nil
		}
	}
}

// Configure sets what is measured. What was measured already goes on, and cells
// that are not in this stream are left out.
func (e *Engine) Configure(want Cells) {
	e.fine = cellsHere(e.fine, want.Fine, e.keys, 1, func([]int) *FineBank { return NewFineBank(e.rate) })
	e.loud = cellsHere(e.loud, want.Loud, e.keys, 1, func(at []int) *LoudBank { return NewLoudBank(at, e.rate) })
	e.phase = cellsHere(e.phase, want.Phase, e.keys, 2, func(at []int) *PhaseBank { return NewPhaseBank(at, e.rate) })
	e.sides = cellsHere(e.sides, want.Sides, e.keys, 2, func(at []int) *PhaseBank { return &PhaseBank{Left: at[0], Right: at[1]} })
	for c, key := range e.keys {
		if key == "" || !slices.Contains(want.Bands, key) {
			e.bands[c] = nil
		} else if e.bands[c] == nil {
			e.bands[c] = NewBandBank(e.rate)
		}
	}
}

// Has says whether a cell is in this stream.
func (e *Engine) Has(cell string) bool { return CellChannels(cell, e.keys) != nil }

// Heard says whether a cell had a sound after a moment.
func (e *Engine) Heard(cell string, after time.Time) bool {
	return slices.ContainsFunc(CellChannels(cell, e.keys), func(c int) bool { return e.heard[c].After(after) })
}

// Polled notes that all the audio there was has been pushed.
func (e *Engine) Polled(now time.Time) { e.polled = now }

// TakeOver starts the loudness of a cell anew that was measured on another stream
// before, with the tenth of a second it is in.
func (e *Engine) TakeOver(cell string) {
	if bank := e.loud[cell]; bank != nil {
		bank.TakeOver()
	}
}

// Push measures one packet of interleaved samples. Without samples it is silence, for
// which the time goes on as well. The samples are not kept.
func (e *Engine) Push(samples []float32, frames int, gap bool, now time.Time) {
	// A device goes on after a pause as if there had been none. Only a gap without a
	// pause before it is a loss.
	if paused := e.polled.Sub(e.last) > late; gap || paused {
		e.broken(gap && !paused && e.begun)
	}
	e.begun = true
	e.frames += frames
	e.last = now
	size := len(e.keys)
	for i, v := range samples {
		if v > 1e-5 || v < -1e-5 {
			e.heard[i%size] = now
		}
	}
	for c, bank := range e.bands {
		if bank != nil {
			channel(bank, samples, frames, c, size)
		}
	}
	for cell, bank := range e.fine {
		channel(bank, samples, frames, slices.Index(e.keys, cell), size)
	}
	if len(e.loud)+len(e.phase)+len(e.sides) == 0 {
		return
	}
	frame := make([]float32, size) // silence, when there are no samples
	for i := range frames {
		if samples != nil {
			if (i+1)*size > len(samples) {
				return
			}
			frame = samples[i*size : (i+1)*size]
		}
		for _, bank := range e.loud {
			bank.Add(frame)
		}
		for _, bank := range e.phase {
			bank.Add(frame)
		}
		for _, bank := range e.sides {
			bank.Add(frame)
		}
	}
}

// channel gives one channel of a packet to a bank.
func channel(bank interface {
	Add(float64)
	Silence(int)
}, samples []float32, frames, c, size int) {
	if samples == nil {
		bank.Silence(frames)
		return
	}
	for i := c; c >= 0 && i < len(samples); i += size {
		bank.Add(Sample(samples[i]))
	}
}

// broken tells every measurement that what comes next does not follow what it had.
func (e *Engine) broken(lost bool) {
	for _, bank := range e.bands {
		if bank != nil {
			bank.Reset()
		}
	}
	for _, bank := range e.fine {
		bank.Reset()
	}
	for _, bank := range e.loud {
		bank.Broken(lost)
	}
}

// Read is what was measured since the last time. A stream that has stopped says once
// what its last packet had, and then nothing about loudness and phase.
func (e *Engine) Read(now time.Time) Reading {
	wait := e.frames == 0 && now.Sub(e.last) < late
	stopped := e.frames == 0 && !wait && e.begun
	if stopped {
		e.broken(false)
		e.begun = false
	}
	r := NewReading()
	for c, bank := range e.bands {
		if bank != nil {
			r.Bands[e.keys[c]] = bank.Read(wait)
			r.Low[e.keys[c]] = bank.Lowest()
		}
	}
	for cell, bank := range e.fine {
		r.Fine[cell] = bank.Read(wait)
	}
	if e.frames > 0 || stopped {
		for cell, bank := range e.loud {
			r.Loud[cell] = bank.Read()
		}
	}
	if e.frames > 0 {
		for cell, bank := range e.phase {
			r.Phase[cell] = bank.Read()
		}
		for cell, bank := range e.sides {
			r.Sides[cell] = bank.Read().SidesReading
		}
	}
	e.frames = 0
	return r
}
