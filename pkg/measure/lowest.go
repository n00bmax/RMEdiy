package measure

import "math"

// The three lowest bars of an ADI-2's analyser are not those of the strict row in
// BandCentres. By its manual (15.2) the lowest one is no bandpass but a lowpass that takes
// everything up to 30 Hz, DC too. Filters as steep as the others would need a quarter of a
// second for the other two, so here they are single biquads: they answer quickly, and a
// drum at 50 Hz shows in them, lower with every band. RME does not say what it uses.
const LowestBands = 3

type biquad struct {
	b0, b1, b2, a1, a2 float64
	z1, z2             float64
}

func (f *biquad) next(x float64) float64 {
	y := f.b0*x + f.z1
	f.z1 = f.b1*x - f.a1*y + f.z2
	f.z2 = f.b2*x - f.a2*y
	return y
}

func lowpass(hz, q, rate float64) biquad {
	sin, cos := math.Sincos(2 * math.Pi * hz / rate)
	alpha := sin / (2 * q)
	a := 1 + alpha
	return biquad{b0: (1 - cos) / 2 / a, b1: (1 - cos) / a, b2: (1 - cos) / 2 / a, a1: -2 * cos / a, a2: (1 - alpha) / a}
}

func bandpass(hz, rate float64) biquad {
	const q = 4.318 // a third of an octave between the points 3 dB down
	sin, cos := math.Sincos(2 * math.Pi * hz / rate)
	alpha := sin / (2 * q)
	a := 1 + alpha
	return biquad{b0: alpha / a, b2: -alpha / a, a1: -2 * cos / a, a2: (1 - alpha) / a}
}

type lowestBank struct {
	pass [2]biquad // one Butterworth lowpass of the fourth order
	band [2]biquad // 31.5 and 40 Hz
	sum  [LowestBands]float64
}

func newLowestBank(rate float64) lowestBank {
	return lowestBank{
		pass: [2]biquad{lowpass(30, 0.5412, rate), lowpass(30, 1.3066, rate)},
		band: [2]biquad{bandpass(31.5, rate), bandpass(40, rate)},
	}
}

func (b *lowestBank) add(v float64) {
	y := b.pass[1].next(b.pass[0].next(v))
	b.sum[0] += y * y
	for i := range b.band {
		y := b.band[i].next(v)
		b.sum[i+1] += y * y
	}
}

func (b *lowestBank) reset() {
	for _, f := range []*biquad{&b.pass[0], &b.pass[1], &b.band[0], &b.band[1]} {
		f.z1, f.z2 = 0, 0
	}
}
