package measure

import (
	"math"
	"math/rand"
	"slices"
	"testing"
)

// Noise has the same power however long the window is: no step in the picture where one
// window hands over to the next.
func TestFineSpectrumHasNoStepBetweenItsWindows(t *testing.T) {
	r := rand.New(rand.NewSource(3))
	b, power := NewFineBank(48000), make([]float64, FineSteps)
	for i := range 48000 * 20 {
		b.Add(r.NormFloat64() * 0.1)
		if i > 96000 && i%4800 == 0 {
			for k, v := range b.Read(false).V {
				power[k] += math.Pow(10, (float64(v)/2-127)/10)
			}
		}
	}
	octave := func(hz float64) float64 {
		sum, at := 0.0, int(FineStep(hz))
		for i := at; i < at+finePer/2; i++ {
			sum += power[i]
		}
		return 10 * math.Log10(sum)
	}
	for _, hz := range []float64{120, 500, 4000} {
		// White noise has 1.5 dB more in each half octave upwards.
		if step := octave(hz*1.02) - octave(hz/math.Sqrt2/1.02); math.Abs(step-1.6) > 1.2 {
			t.Errorf("at %g Hz the noise steps by %.1f dB", hz, step-1.6)
		}
	}
}

func sine(hz, db float64, rate, n int) []float32 {
	out := make([]float32, n)
	for i := range out {
		out[i] = float32(math.Pow(10, db/20) * math.Sin(2*math.Pi*hz*float64(i)/float64(rate)))
	}
	return out
}

func TestTheSpectrumPutsAToneInItsBand(t *testing.T) {
	for _, rate := range []int{44100, 48000} {
		for i, hz := range BandCentres {
			b := NewBandBank(rate)
			tone := sine(hz, -20, rate, 2*rate)
			for n, v := range tone {
				if n == rate {
					b.Read(false) // the filters have settled
				}
				b.Add(float64(v))
			}
			got := b.Read(false)
			if math.Abs(got[i]+20) > 0.1 {
				t.Errorf("%g Hz at %d: its band read %.2f, want -20", hz, rate, got[i])
			}
			// What IEC 61260-1 asks of a class 1 filter, two bands and an octave away.
			for away, least := range map[int]float64{2: 30, 3: 42} {
				for _, j := range []int{i - away, i + away} {
					if j >= 0 && j < len(got) && BandCentres[j] >= 16000 && j > i {
						least -= 3 // too close to half the sample rate
					}
					if j >= 0 && j < len(got) && got[j] > -20-least {
						t.Errorf("%g Hz at %d: the band at %g read %.1f", hz, rate, BandCentres[j], got[j])
					}
				}
			}
		}
	}
}

// loudnessOf plays a tone into both sides of a pair, or into one channel.
func loudnessOf(rate, sides int, hz, db float64, shift float64) LoudReading {
	channels := []int{0, 1}[:sides]
	b := NewLoudBank(channels, rate)
	frame := make([]float32, 2)
	for i := range 2 * rate { // a second for the filters to settle
		v := float32(math.Pow(10, db/20) * math.Sin(2*math.Pi*hz*float64(i)/float64(rate)+shift))
		frame[0], frame[1] = v, v
		b.Add(frame)
	}
	return b.Read()
}

// The standard's own check: 997 Hz at 0 dBFS in one channel reads -3.01 LKFS.
// EBU Tech 3341 has the same tone at -23 dBFS in both sides read -23 LUFS.
func TestLoudnessReadsTheStandardsTones(t *testing.T) {
	for _, rate := range []int{44100, 48000} {
		for _, c := range []struct {
			sides    int
			hz       float64
			db, want float64
		}{{1, 997, 0, -3.01}, {2, 1000, -23, -23}, {2, 1000, -36, -36}, {2, 20, -23, -37}} {
			r := loudnessOf(rate, c.sides, c.hz, c.db, 0)
			if r.N != 20 || len(r.Blocks) != loudRepeat {
				t.Fatalf("%d blocks in two seconds, %d sent", r.N, len(r.Blocks))
			}
			sum := 0.0
			for _, b := range r.Blocks {
				sum += math.Pow(10, b/10)
			}
			got, within := 10*math.Log10(sum/loudRepeat), 0.1
			if c.hz == 20 {
				within = 1.5 // only that the low cut is there
			}
			if math.Abs(got-c.want) > within {
				t.Errorf("%g Hz at %g dBFS, %d Hz: %.2f LUFS, want %.2f", c.hz, c.db, rate, got, c.want)
			}
		}
	}
}

// A quarter of the sample rate, halfway between the samples, peaks 3 dB above
// every one of them.
func TestTruePeakFindsWhatIsBetweenTheSamples(t *testing.T) {
	for _, c := range []struct{ hz, shift, want float64 }{{12000, math.Pi / 4, -6}, {997, 0, -6}, {8000, math.Pi / 6, -6}} {
		if got := slices.Max(loudnessOf(48000, 1, c.hz, -6, c.shift).Peaks); math.Abs(got-c.want) > 0.25 {
			t.Errorf("%g Hz: true peak %.2f, want %.2f", c.hz, got, c.want)
		}
	}
}

func TestPhaseTellsMonoFromAReversedSide(t *testing.T) {
	for _, c := range []struct{ right, want float32 }{{1, 1}, {-1, -1}, {0.5, 1}} {
		b := NewPhaseBank([]int{0, 1}, 48000)
		for _, v := range sine(1000, -6, 48000, 2400) {
			b.Add([]float32{v, v * c.right})
		}
		r := b.Read()
		if got := r.LR / math.Sqrt(r.LL*r.RR); math.Abs(got-float64(c.want)) > 0.001 {
			t.Errorf("a right side at %g: correlation %.3f", c.right, got)
		}
		if len(r.Points) != 2*phasePoints {
			t.Errorf("%d numbers to draw, want %d", len(r.Points), 2*phasePoints)
		}
	}
}

// A tone that is in time with the drawn samples used to hit the same place of its
// wave every time, and drew a dot.
func TestThePhasePictureHasNoBlindSpot(t *testing.T) {
	b := NewPhaseBank([]int{0, 1}, 48000)
	for i := range 2400 {
		v := float32(0.5 * math.Sin(2*math.Pi*float64(i)/float64(b.Step)))
		b.Add([]float32{v, -v})
	}
	if r := b.Read(); slices.Max(r.Points) < 4500 || slices.Min(r.Points) > -4500 {
		t.Errorf("a tone of 0.5 is drawn from %d to %d", slices.Min(r.Points), slices.Max(r.Points))
	}
}

func TestTheBandsEndWhereTheySay(t *testing.T) {
	level := func(rate int, band int, hz float64) float64 {
		b := NewBandBank(rate)
		for i := range 2 * rate {
			if i == rate {
				b.Read(false)
			}
			b.Add(math.Sin(2 * math.Pi * hz * float64(i) / float64(rate)))
		}
		return b.Read(false)[band]
	}
	for _, rate := range []int{44100, 48000} {
		for band, hz := range BandCentres {
			if hz != 1000 && hz < 8000 {
				continue
			}
			for _, side := range []float64{-1, 1} {
				edge := hz * math.Pow(2, side/6)
				if hz == 20000 && side > 0 {
					continue // no room for it
				}
				if got := level(rate, band, edge); math.Abs(got+3.01) > 0.1 {
					t.Errorf("%g Hz band at %d: %.2f dB at its edge %.0f", hz, rate, got, edge)
				}
			}
		}
	}
	// A band above half the sample rate has nothing in it, and spoils nothing.
	for i, v := range NewBandBank(22050).Read(false) {
		if v != Silence {
			t.Errorf("band %d reads %g", i, v)
		}
	}
	b := NewBandBank(22050)
	for i := range 2205 {
		b.Add(math.Sin(float64(i)))
	}
	if got := b.Read(false); got[len(got)-1] != Silence || math.IsNaN(slices.Max(got)) {
		t.Errorf("above half the sample rate: %v", got)
	}
}

// A peak in the tenth that a break cuts off is still a peak.
func TestABreakKeepsThePeakBeforeIt(t *testing.T) {
	b := NewLoudBank([]int{0}, 48000)
	play := func(frames int, v float32) {
		for i := range frames {
			b.Add([]float32{map[bool]float32{true: v}[i == frames/2]})
		}
	}
	play(2400, 1)
	b.Broken(true)
	b.Broken(true) // and again before anything was finished
	if r := b.Read(); len(r.Tail) != 1 || r.Tail[0] < -0.1 || r.N != 0 {
		t.Errorf("after the break: %+v", r)
	}
	play(4800, 0.1)
	b.Read()
	play(2400, 0.01)
	b.Broken(false)
	if r := b.Read(); len(r.Tail) != 1 || r.Tail[0] > -39 {
		t.Errorf("a peak that was already sent comes again: %+v", r)
	}
}
