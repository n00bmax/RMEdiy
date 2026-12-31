package main

import (
	"math"
	"math/cmplx"
)

// The spectrum is 31 bandpass filters a third of an octave apart, the usual row from
// 20 Hz to 20 kHz, and not a Fourier transform. RME's analysers work this way too. The
// bins of a transform are equally wide in Hz, so it has very few for the bass and far
// too many for the treble, and would need most of a second to tell the lowest bands apart.
var audioBandCentres = []float64{
	20, 25, 31.5, 40, 50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800,
	1000, 1250, 1600, 2000, 2500, 3150, 4000, 5000, 6300, 8000, 10000, 12500, 16000, 20000,
}

const bandStages = 3

type bandStage struct {
	b0, a1, a2 float64 // b1 is 0 and b2 is -b0
	z1, z2     float64
}

type bandFilter struct {
	stage [bandStages]bandStage
	sum   float64
}

type bandBank struct {
	filters []bandFilter
	frames  int
	quiet   int // frames of silence in a row
	ring    int // frames after which nothing rings any more
	last    []float64
}

func newBandBank(rate int) *bandBank {
	b := &bandBank{filters: make([]bandFilter, len(audioBandCentres)), last: make([]float64, len(audioBandCentres)), ring: 4 * rate}
	for i, hz := range audioBandCentres {
		b.last[i] = audioSilence
		if hz >= float64(rate)/2 {
			continue // there is nothing up there at this sample rate
		}
		b.filters[i] = newBandFilter(hz, float64(rate))
	}
	return b
}

// newBandFilter makes a Butterworth bandpass of the sixth order: flat inside, 3 dB down a
// sixth of an octave to either side, and 46 dB down an octave away. IEC 61260-1 asks for
// 42 dB there in its strictest class. The bands at 16 and 20 kHz have 39 dB on their lower
// side, because half the sample rate is close. A digital filter is squeezed towards half the sample
// rate, so both edges are set. The band at 20 kHz has no room above it. It is set from its
// centre and lower edge, and ends early.
func newBandFilter(hz, rate float64) bandFilter {
	at := func(hz float64) float64 { return math.Tan(math.Pi * hz / rate) }
	low, mid := at(hz*math.Pow(2, -1.0/6)), at(hz)
	high := mid * mid / low
	if up := hz * math.Pow(2, 1.0/6); up < 0.42*rate {
		high = at(up)
	}
	var f bandFilter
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
		f.stage[i] = bandStage{b0: width / a, a1: 2 * (c - 1) / a, a2: (1 - b + c) / a}
	}
	return f
}

// reset forgets what was heard, after a gap.
func (b *bandBank) reset() {
	for i := range b.filters {
		for n := range b.filters[i].stage {
			b.filters[i].stage[n].z1, b.filters[i].stage[n].z2 = 0, 0
		}
	}
}

func (b *bandBank) add(v float64) {
	b.frames++
	if v != 0 {
		b.quiet = 0
	} else if b.quiet++; b.quiet == b.ring {
		b.reset() // or it goes on with numbers too small to be quick
	}
	for i := range b.filters {
		f := &b.filters[i]
		x := v
		for n := range f.stage {
			s := &f.stage[n]
			y := s.b0*x + s.z1
			s.z1 = s.z2 - s.a1*y
			s.z2 = -s.b0*x - s.a2*y
			x = y
		}
		f.sum += x * x
	}
}

// silence lets the filters ring out.
func (b *bandBank) silence(frames int) {
	for range frames {
		b.add(0)
	}
}

// read gives the level of each band since the last call. late keeps the
// previous ones: the next packet is on its way.
func (b *bandBank) read(late bool) []float64 {
	if !late {
		for i := range b.filters {
			b.last[i] = meanDB(b.filters[i].sum, b.frames)
		}
	}
	for i := range b.filters {
		b.filters[i].sum = 0
	}
	b.frames = 0
	return append([]float64(nil), b.last...)
}
