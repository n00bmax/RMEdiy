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
	last    []float64
}

func newBandBank(rate int) *bandBank {
	b := &bandBank{filters: make([]bandFilter, len(audioBandCentres)), last: make([]float64, len(audioBandCentres))}
	for i, hz := range audioBandCentres {
		b.last[i] = audioSilence
		w := 2 * math.Pi * hz / float64(rate)
		// Two equal filters in a row, together 3 dB down a sixth of an octave
		// below the centre. Set from that edge, because a digital filter is
		// squeezed towards half the sample rate and the top bands come out wide.
		r := math.Tan(w*math.Pow(2, -1.0/6)/2) / math.Tan(w/2)
		alpha := math.Sin(w) * (1/r - r) / 2 / math.Sqrt(math.Sqrt2-1)
		b.filters[i] = bandFilter{b0: alpha / (1 + alpha), a1: -2 * math.Cos(w) / (1 + alpha), a2: (1 - alpha) / (1 + alpha)}
	}
	return b
}

func (b *bandBank) add(v float64) {
	b.frames++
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

// silence lets the filters ring out, for as long as that matters.
func (b *bandBank) silence(frames int) {
	for range min(frames, 2048) {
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
