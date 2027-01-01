package measure

import (
	"math"
	"testing"
)

func TestTheLowestBandsOfAnADI2(t *testing.T) {
	read := func(hz float64) []float64 {
		b := NewBandBank(48000)
		for i := range 2 * 48000 {
			if i == 48000 {
				b.Read(false)
			}
			b.Add(math.Sin(2 * math.Pi * hz * float64(i) / 48000))
		}
		b.Read(false)
		return b.Lowest()
	}
	near := func(hz float64, got float64, want, by float64) {
		t.Helper()
		if math.Abs(got-want) > by {
			t.Errorf("%g Hz: %.1f dB, want %.1f", hz, got, want)
		}
	}
	near(10, read(10)[0], 0, 0.2) // the lowpass goes all the way down
	near(28, read(28)[0], -3, 0.3)
	near(31.5, read(31.5)[1], 0, 0.1)
	near(40, read(40)[2], 0, 0.1)
	// Each bar shows its own tone, at any level, and its neighbour's far lower.
	for _, c := range []struct {
		hz   float64
		want [LowestBands]float64
	}{{25, [3]float64{-0.6, -12.4, -24.4}}, {31.5, [3]float64{-8.5, 0, -12.9}}, {40, [3]float64{-24.9, -13.3, 0}}} {
		for i, want := range c.want {
			near(c.hz, read(c.hz)[i], want, 0.6)
		}
	}
}

// A drum is over before a steep filter has answered, and has to show all the same.
func TestTheLowestBandsShowADrum(t *testing.T) {
	b := NewBandBank(48000)
	top := [LowestBands]float64{-200, -200, -200}
	for i := range 48000 / 3 {
		at := float64(i) / 48000
		b.Add(math.Sin(2*math.Pi*50*at) * math.Exp(-at/0.08))
		if i%1600 == 1599 {
			b.Read(false)
			for n, db := range b.Lowest() {
				top[n] = math.Max(top[n], db)
			}
		}
	}
	for i, least := range []float64{-17, -19.5, -11} {
		if top[i] < least {
			t.Errorf("a drum at 50 Hz reaches %.1f dB in bar %d, want at least %.1f", top[i], i, least)
		}
	}
}
