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
	near(30, read(30)[0], -3, 0.2)
	near(31.5, read(31.5)[1], 0, 0.1)
	near(40, read(40)[2], 0, 0.1)
	// A drum at 50 Hz shows in all three, lower each time.
	r := read(50)
	near(50, r[2], -6.8, 0.5)
	near(50, r[1], -12.6, 0.5)
	near(50, r[0], -17.8, 0.5)
}
