package main

import (
	"math"
	"math/bits"
	"math/cmplx"
)

// The fine spectrum is for the spectrogram, where two bass notes have to be told apart and
// a drum has to stand at its own moment. No single window does both, so there are four:
// long ones for the bass, short ones for the treble. How closely two tones can stand
// depends on how long is listened, and not on the sample rate.
//
// Each bin of a transform says, by how its phase moves, at which frequency its sound really
// is. The power goes there and not to the middle of the bin ("reassignment", as RME's
// Spectroscope does it). Power is only moved, so the sum over a tone is its level.
const (
	fineFrom     = 20.0
	finePer      = 48 // steps in an octave
	fineSteps    = 480
	audioMaxFine = 4 // channels, over all pages
)

type fineZone struct {
	from, to float64 // Hz
	seconds  float64 // how long is listened, about
}

var fineZones = []fineZone{{0, 120, 1.365}, {120, 500, 0.683}, {500, 4000, 0.171}, {4000, 1e9, 0.085}}

func fineStep(hz float64) float64 { return finePer * math.Log2(hz/fineFrom) }

// fineReading is one slice. V has a byte for each step: 0 is silence, else half decibels
// above -127 dBFS. The steps below Ends[i] come from window i, whose middle is Late[i]
// seconds ago.
type fineReading struct {
	V    []byte    `json:"v"`
	Ends []int     `json:"ends"`
	Late []float64 `json:"late"`
}

// fineWindow is one zone: a lowpass, every step-th sample of it, and the transform.
type fineWindow struct {
	fineZone
	low        []bandStage
	step, wait int
	ring       []float64
	at         int
	hz         float64 // width of a bin
	hann, sine []float64
	turn       []complex128
	work       []complex128
}

func newFineWindow(z fineZone, rate float64) *fineWindow {
	w := &fineWindow{fineZone: z, step: 1}
	// What folds back into the zone lies more than twenty times higher, where the lowpass
	// has taken over 80 dB away.
	for rate/float64(2*w.step) >= 24*z.to {
		w.step *= 2
	}
	slow := rate / float64(w.step)
	size := 1 << int(math.Round(math.Log2(z.seconds*slow)))
	w.hz = slow / float64(size)
	if w.step > 1 {
		w.low = fineLowpass(5*z.to, rate)
	}
	w.ring, w.work = make([]float64, size), make([]complex128, size)
	w.hann, w.sine, w.turn = make([]float64, size), make([]float64, size), make([]complex128, size/2)
	for i := range size {
		a := 2 * math.Pi * float64(i) / float64(size)
		w.hann[i], w.sine[i] = 0.5-0.5*math.Cos(a), math.Sin(a)
		if i < size/2 {
			w.turn[i] = cmplx.Rect(1, -a)
		}
	}
	return w
}

// fineLowpass is a Butterworth of the eighth order. A stage here has b1 = 2*b0 and b2 = b0.
func fineLowpass(hz, rate float64) []bandStage {
	k := math.Tan(math.Pi * hz / rate)
	out := make([]bandStage, 4)
	for i := range out {
		q := 1 / (2 * math.Cos(math.Pi*float64(2*i+1)/16))
		n := 1 / (1 + k/q + k*k)
		out[i] = bandStage{b0: k * k * n, a1: 2 * (k*k - 1) * n, a2: (1 - k/q + k*k) * n}
	}
	return out
}

func (w *fineWindow) add(x float64) {
	for i := range w.low {
		s := &w.low[i]
		y := s.b0*x + s.z1
		s.z1 = 2*s.b0*x - s.a1*y + s.z2
		s.z2 = s.b0*x - s.a2*y
		x = y
	}
	if w.wait++; w.wait < w.step {
		return
	}
	w.wait = 0
	w.ring[w.at] = x
	w.at = (w.at + 1) & (len(w.ring) - 1)
}

func (w *fineWindow) reset() {
	clear(w.ring)
	for i := range w.low {
		w.low[i].z1, w.low[i].z2 = 0, 0
	}
}

func (w *fineWindow) late() float64 { return 0.5 / w.hz }

// spread adds the zone's power to the steps, where a full scale sine sums to 1.
func (w *fineWindow) spread(power []float64) {
	size := len(w.ring)
	// Two real transforms in one: with the window, and with the window's slope.
	for i := range size {
		x := w.ring[(w.at+i)&(size-1)]
		w.work[i] = complex(x*w.hann[i], x*w.sine[i])
	}
	fourier(w.work, w.turn)
	unit := 32 / (3 * float64(size) * float64(size))
	first, last := max(1, int(w.from/w.hz)-3), min(size/2-1, int(math.Min(w.to, 1e6)/w.hz)+3)
	for k := first; k <= last; k++ {
		z, mirror := w.work[k], cmplx.Conj(w.work[size-k])
		a, b := (z+mirror)/2, (z-mirror)/complex(0, 2)
		p := real(a)*real(a) + imag(a)*imag(a)
		if p*unit < 1e-14 {
			continue
		}
		move := (imag(b)*real(a) - real(b)*imag(a)) / p / 2
		if math.Abs(move) > 2.5 {
			move = 0 // between two sounds the phase says nothing
		}
		hz := (float64(k) - move) * w.hz
		if hz < w.from || hz >= w.to {
			continue // the zone beside it has this
		}
		// As wide as one bin, or the bass would have empty steps between two of them.
		lo, hi := fineStep(math.Max(1, hz-w.hz/2)), fineStep(hz+w.hz/2)
		each := p * unit / (hi - lo)
		for s := max(0, int(math.Floor(lo))); s < fineSteps && float64(s) < hi; s++ {
			power[s] += each * (math.Min(hi, float64(s+1)) - math.Max(lo, float64(s)))
		}
	}
}

// fourier is the plain transform in place, for a length that is a power of two.
func fourier(x, turn []complex128) {
	n := len(x)
	shift := bits.LeadingZeros64(uint64(n)) + 1
	for i := range x {
		if j := int(bits.Reverse64(uint64(i)) >> shift); j > i {
			x[i], x[j] = x[j], x[i]
		}
	}
	for half := 1; half < n; half *= 2 {
		stride := n / (2 * half)
		for from := 0; from < n; from += 2 * half {
			for i := range half {
				a, b := x[from+i], x[from+i+half]*turn[i*stride]
				x[from+i], x[from+i+half] = a+b, a-b
			}
		}
	}
}

// fineBank is the fine spectrum of one channel.
type fineBank struct {
	windows []*fineWindow
	ends    []int
	late    []float64
	power   []float64
	frames  int
	quiet   int
	ring    int // frames after which the longest window holds only silence
	last    []byte
}

func newFineBank(rate int) *fineBank {
	b := &fineBank{power: make([]float64, fineSteps), last: make([]byte, fineSteps), ring: 3 * rate}
	b.quiet = b.ring
	for _, z := range fineZones {
		w := newFineWindow(z, float64(rate))
		b.windows = append(b.windows, w)
		b.ends = append(b.ends, min(fineSteps, int(math.Ceil(fineStep(z.to)))))
		b.late = append(b.late, math.Round(1000*w.late())/1000)
	}
	return b
}

func (b *fineBank) add(v float64) {
	b.frames++
	if v != 0 {
		b.quiet = 0
	} else if b.quiet >= b.ring {
		return
	} else if b.quiet++; b.quiet == b.ring {
		b.reset()
	}
	for _, w := range b.windows {
		w.add(v)
	}
}

func (b *fineBank) silence(frames int) {
	for range frames {
		b.add(0)
	}
}

func (b *fineBank) reset() {
	b.quiet = b.ring
	for _, w := range b.windows {
		w.reset()
	}
}

// read gives the newest slice. late keeps the previous one: the next packet is on its way.
func (b *fineBank) read(late bool) fineReading {
	if !late {
		b.last = make([]byte, fineSteps)
		if b.frames > 0 && b.quiet < b.ring {
			clear(b.power)
			for _, w := range b.windows {
				w.spread(b.power)
			}
			for i, p := range b.power {
				if p > 0 {
					b.last[i] = byte(min(255, max(0, math.Round(2*(10*math.Log10(p)+127)))))
				}
			}
		}
	}
	b.frames = 0
	return fineReading{V: b.last, Ends: b.ends, Late: b.late}
}
