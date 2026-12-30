package main

import "math"

// The spectrum is 31 bandpass filters a third of an octave apart, the usual
// row from 20 Hz to 20 kHz. Filters resolve the lowest bands at once, where a
// Fourier transform would need most of a second of audio to tell them apart.
var audioBandCentres = []float64{
	20, 25, 31.5, 40, 50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800,
	1000, 1250, 1600, 2000, 2500, 3150, 4000, 5000, 6300, 8000, 10000, 12500, 16000, 20000,
}

type bandFilter struct {
	b0, a1, a2 float64 // b1 is 0 and b2 is -b0
	z          [2][2]float64
	sum        float64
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

// newBandFilter makes two equal filters in a row, together 3 dB down a sixth of an
// octave to either side of the centre. A digital filter is squeezed towards half the
// sample rate, so both edges are set and the middle follows. The band at 20 kHz has
// no room above it. It is set from its centre and lower edge, and ends early.
func newBandFilter(hz, rate float64) bandFilter {
	at := func(hz float64) float64 { return math.Tan(math.Pi * hz / rate) }
	low, mid := at(hz*math.Pow(2, -1.0/6)), at(hz)
	high := mid * mid / low
	if up := hz * math.Pow(2, 1.0/6); up < 0.42*rate {
		high = at(up)
	}
	square, width := low*high, (high-low)/math.Sqrt(math.Sqrt2-1)
	// The highest point is then a little above the centre. Half of what the centre
	// loses is given back, so that neither it nor the edges are off by a tenth of a dB.
	off := (mid*mid - square) / (width * mid)
	gain := math.Pow(1+off*off, 0.25)
	a := 1 + width + square
	return bandFilter{b0: gain * width / a, a1: 2 * (square - 1) / a, a2: (1 - width + square) / a}
}

// reset forgets what was heard, after a gap.
func (b *bandBank) reset() {
	for i := range b.filters {
		b.filters[i].z = [2][2]float64{}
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
		for s := range f.z {
			y := f.b0*x + f.z[s][0]
			f.z[s][0] = f.z[s][1] - f.a1*y
			f.z[s][1] = -f.b0*x - f.a2*y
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
