package measure

import (
	"math"
	"math/cmplx"
)

// The three lowest bars of an ADI-2's analyser are not those of the strict row in
// BandCentres. By its manual (15.2) the lowest one is no bandpass but a lowpass that takes
// everything up to 30 Hz, DC too. Filters as steep as the others would need a quarter of a
// second for the other two, and a drum at 50 Hz did not show. Single biquads were quick,
// but so wide that in quiet bass each bar showed its neighbour's tone, 10 to 15 dB too
// high. So there are two stages for a band and four for the lowpass, which ends where the
// next band begins. RME does not say what it uses.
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

// bandpass is a Butterworth bandpass of the fourth order, a third of an octave wide.
func bandpass(hz, rate float64) [2]biquad {
	at := func(hz float64) float64 { return math.Tan(math.Pi * hz / rate) }
	low, high := at(hz*math.Pow(2, -1.0/6)), at(hz*math.Pow(2, 1.0/6))
	width := high - low
	half := cmplx.Rect(width/2, 3*math.Pi/4)
	root := cmplx.Sqrt(half*half - complex(low*high, 0))
	var out [2]biquad
	for i, p := range []complex128{half + root, half - root} {
		b, c := -2*real(p), real(p)*real(p)+imag(p)*imag(p)
		a := 1 + b + c
		out[i] = biquad{b0: width / a, b2: -width / a, a1: 2 * (c - 1) / a, a2: (1 - b + c) / a}
	}
	return out
}

type lowestBank struct {
	pass [4]biquad    // one Butterworth lowpass of the eighth order
	band [2][2]biquad // 31.5 and 40 Hz
	sum  [LowestBands]float64
}

func newLowestBank(rate float64) lowestBank {
	b := lowestBank{band: [2][2]biquad{bandpass(31.5, rate), bandpass(40, rate)}}
	edge := 31.5 * math.Pow(2, -1.0/6)
	for i := range b.pass {
		b.pass[i] = lowpass(edge, 1/(2*math.Cos(math.Pi*float64(2*i+1)/16)), rate)
	}
	return b
}

func (b *lowestBank) add(v float64) {
	y := v
	for i := range b.pass {
		y = b.pass[i].next(y)
	}
	b.sum[0] += y * y
	for i := range b.band {
		y := b.band[i][1].next(b.band[i][0].next(v))
		b.sum[i+1] += y * y
	}
}

func (b *lowestBank) reset() {
	for i := range b.pass {
		b.pass[i].z1, b.pass[i].z2 = 0, 0
	}
	for i := range b.band {
		for n := range b.band[i] {
			b.band[i][n].z1, b.band[i][n].z2 = 0, 0
		}
	}
}
