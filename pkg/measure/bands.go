package measure

import (
	"math"
	"math/cmplx"
)

// The spectrum is 31 bandpass filters a third of an octave apart, the usual row from
// 20 Hz to 20 kHz, and not a Fourier transform. The analyser in the ADI-2 works this way
// too. The bins of a transform are equally wide in Hz, so it has very few for the bass and
// far too many for the treble, and would need most of a second to tell the lowest bands
// apart.
var BandCentres = []float64{
	20, 25, 31.5, 40, 50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800,
	1000, 1250, 1600, 2000, 2500, 3150, 4000, 5000, 6300, 8000, 10000, 12500, 16000, 20000,
}

const bandStages = 3

type bandStage struct {
	B0, A1, A2 float64 // b1 is 0 and b2 is -b0
	z1, z2     float64
}

type BandFilter struct {
	Stage [bandStages]bandStage
	sum   float64
}

type BandBank struct {
	Filters []BandFilter
	frames  int
	quiet   int // frames of silence in a row
	ring    int // frames after which nothing rings any more
	Last    []float64
	low     lowestBank
	lowest  []float64
}

func NewBandBank(rate int) *BandBank {
	b := &BandBank{Filters: make([]BandFilter, len(BandCentres)), Last: make([]float64, len(BandCentres)), ring: 4 * rate,
		low: newLowestBank(float64(rate)), lowest: []float64{Silence, Silence, Silence}}
	for i, hz := range BandCentres {
		b.Last[i] = Silence
		if hz >= float64(rate)/2 {
			continue // there is nothing up there at this sample rate
		}
		b.Filters[i] = NewBandFilter(hz, float64(rate))
	}
	return b
}

// NewBandFilter makes a Butterworth bandpass of the sixth order: flat inside, 3 dB down a
// sixth of an octave to either side, and 46 dB down an octave away. IEC 61260-1 asks for
// 42 dB there in its strictest class. The bands at 16 and 20 kHz have 39 dB on their lower
// side, because half the sample rate is close. A digital filter is squeezed towards it, so
// both edges are set. The band at 20 kHz has no room above it. It is set from its centre
// and lower edge, and ends early.
func NewBandFilter(hz, rate float64) BandFilter {
	at := func(hz float64) float64 { return math.Tan(math.Pi * hz / rate) }
	low, mid := at(hz*math.Pow(2, -1.0/6)), at(hz)
	high := mid * mid / low
	if up := hz * math.Pow(2, 1.0/6); up < 0.42*rate {
		high = at(up)
	}
	var f BandFilter
	width := high - low
	// The three poles of the lowpass it is made from become three pairs. Each pair is a
	// stage, and the one with the positive imaginary part stands for it.
	for i, pole := range []complex128{-1, cmplx.Rect(1, 2*math.Pi/3), cmplx.Rect(1, -2*math.Pi/3)} {
		half := pole * complex(width/2, 0)
		root := cmplx.Sqrt(half*half - complex(low*high, 0))
		p := half + root
		if imag(p) < 0 {
			p = half - root
		}
		b, c := -2*real(p), real(p)*real(p)+imag(p)*imag(p)
		a := 1 + b + c
		f.Stage[i] = bandStage{B0: width / a, A1: 2 * (c - 1) / a, A2: (1 - b + c) / a}
	}
	return f
}

// Reset forgets what was heard, after a gap.
func (b *BandBank) Reset() {
	for i := range b.Filters {
		for n := range b.Filters[i].Stage {
			b.Filters[i].Stage[n].z1, b.Filters[i].Stage[n].z2 = 0, 0
		}
	}
	b.low.reset()
}

func (b *BandBank) Add(v float64) {
	b.frames++
	if v != 0 {
		b.quiet = 0
	} else if b.quiet++; b.quiet == b.ring {
		b.Reset() // or it goes on with numbers too small to be quick
	}
	b.low.add(v)
	for i := range b.Filters {
		f := &b.Filters[i]
		x := v
		for n := range f.Stage {
			s := &f.Stage[n]
			y := s.B0*x + s.z1
			s.z1 = s.z2 - s.A1*y
			s.z2 = -s.B0*x - s.A2*y
			x = y
		}
		f.sum += x * x
	}
}

// Silence lets the filters ring out.
func (b *BandBank) Silence(frames int) {
	for range frames {
		b.Add(0)
	}
}

// Read gives the level of each band since the last call. late keeps the
// previous ones: the next packet is on its way.
func (b *BandBank) Read(late bool) []float64 {
	if !late {
		for i := range b.Filters {
			b.Last[i] = meanDB(b.Filters[i].sum, b.frames)
		}
		for i, sum := range b.low.sum {
			b.lowest[i] = meanDB(sum, b.frames)
		}
	}
	for i := range b.Filters {
		b.Filters[i].sum = 0
	}
	b.low.sum = [LowestBands]float64{}
	b.frames = 0
	return append([]float64(nil), b.Last...)
}

// Lowest is the three lowest bars as an ADI-2 would have them, from the last Read.
func (b *BandBank) Lowest() []float64 { return append([]float64(nil), b.lowest...) }

// Silence is what a level reads when there is none.
const Silence = -120.0

// meanDB is the level of a sum of squares, where a full scale sine reads 0.
func meanDB(sum float64, frames int) float64 {
	if frames <= 0 || sum <= 0 {
		return Silence
	}
	return math.Round(100*math.Max(Silence, 10*math.Log10(2*sum/float64(frames)))) / 100
}
