package main

import (
	"math"
	"math/rand"
	"testing"
	"time"

	"github.com/n00bmax/RMEdiy/audiocap"
)

// heardFine plays seconds of a sound and gives the last slice in dB.
func heardFine(rate int, seconds float64, sound func(t float64) float64) []float64 {
	b := newFineBank(rate)
	for i := range int(seconds * float64(rate)) {
		b.add(sound(float64(i) / float64(rate)))
	}
	out := make([]float64, fineSteps)
	for i, v := range b.read(false).V {
		out[i] = float64(v)/2 - 127
	}
	return out
}

func tone(hz, db float64) func(float64) float64 {
	return func(t float64) float64 { return math.Pow(10, db/20) * math.Sin(2*math.Pi*hz*t+0.4) }
}

// sumAround is the power of the steps within a quarter tone of a frequency.
func sumAround(v []float64, hz float64) float64 {
	at, sum := int(fineStep(hz)), 0.0
	for i := max(0, at-2); i <= min(fineSteps-1, at+2); i++ {
		sum += math.Pow(10, v[i]/10)
	}
	return 10 * math.Log10(sum)
}

func TestFineSpectrumReadsATone(t *testing.T) {
	for _, rate := range []int{44100, 48000, 96000} {
		for _, hz := range []float64{31, 60, 118, 122, 440, 497, 503, 1000, 3990, 4010, 12000, 19000} {
			v := heardFine(rate, 2, tone(hz, -20))
			if got := sumAround(v, hz); math.Abs(got+20) > 0.5 {
				t.Errorf("%d Hz rate: %g Hz at -20 dBFS reads %.2f", rate, hz, got)
			}
			// It stands at its own place, and nothing far away is lit.
			for i, db := range v {
				if math.Abs(float64(i)+0.5-fineStep(hz)) > 10 && db > -75 {
					t.Errorf("%d Hz rate: %g Hz also shows %.1f dB at step %d, its own is %.1f", rate, hz, db, i, fineStep(hz))
					break
				}
			}
		}
	}
}

func TestFineSpectrumTellsBassNotesApart(t *testing.T) {
	for _, pair := range [][2]float64{{60, 63}, {41.2, 43.7}, {200, 208}} {
		v := heardFine(48000, 3, func(s float64) float64 { return tone(pair[0], -20)(s) + tone(pair[1], -20)(s) })
		a, b := int(fineStep(pair[0])), int(fineStep(pair[1]))
		low := math.Inf(1)
		for i := a + 1; i < b; i++ {
			low = math.Min(low, v[i])
		}
		if top := math.Min(math.Max(v[a], v[a-1]), math.Max(v[b], v[b+1])); top-low < 6 {
			t.Errorf("%g and %g Hz run together: %.1f dB with %.1f between them", pair[0], pair[1], top, low)
		}
	}
}

// Noise has the same power however long the window is: no step in the picture where one
// window hands over to the next.
func TestFineSpectrumHasNoStepBetweenItsWindows(t *testing.T) {
	r := rand.New(rand.NewSource(3))
	b, power := newFineBank(48000), make([]float64, fineSteps)
	for i := range 48000 * 20 {
		b.add(r.NormFloat64() * 0.1)
		if i > 96000 && i%4800 == 0 {
			for k, v := range b.read(false).V {
				power[k] += math.Pow(10, (float64(v)/2-127)/10)
			}
		}
	}
	octave := func(hz float64) float64 {
		sum, at := 0.0, int(fineStep(hz))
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

func TestFineSpectrumForgetsAfterAPause(t *testing.T) {
	b := newFineBank(48000)
	for i := range 48000 {
		b.add(tone(60, -10)(float64(i) / 48000))
	}
	was := b.read(false).V
	if got := b.read(true).V; string(got) != string(was) {
		t.Error("a packet that is a little late clears the picture")
	}
	if got := b.read(false).V; string(got) != string(make([]byte, fineSteps)) {
		t.Error("a device that sends nothing still shows a sound")
	}
	b.reset()
	b.silence(100)
	if got := b.read(false).V; string(got) != string(make([]byte, fineSteps)) {
		t.Error("something is left after a reset")
	}
}

func TestFineSpectrumIsQuickEnough(t *testing.T) {
	b := newFineBank(48000)
	for i := range 96000 {
		b.add(tone(440, -10)(float64(i) / 48000))
	}
	begun := time.Now()
	for range 20 {
		b.frames = 1
		b.read(false)
	}
	each := time.Since(begun) / 20
	t.Logf("one slice takes %v", each)
	if each > 12*time.Millisecond {
		t.Errorf("one slice takes %v of the 50 ms there are", each)
	}
}

// The slices take the same way as every other measurement: from the device's packets to
// the pages that show the channel, and to no other.
func TestFineSpectrumOfAStream(t *testing.T) {
	now := time.Now()
	a := &audioStream{stream: &audiocap.Stream{Rate: 48000, Channels: 2}, keys: []string{"pb/0", "pb/1"}, bands: make([]*bandBank, 2),
		heard: make([]time.Time, 2), last: now, looked: now}
	want := shownRequest{Fine: []string{"pb/1"}}
	a.want(want)
	samples := make([]float32, 2*48000)
	for i := range 48000 {
		samples[2*i+1] = float32(tone(1000, -20)(float64(i) / 48000))
	}
	a.take(samples, 48000, false, now)
	f := audioFrame{Fine: map[string]fineReading{}}
	readCells(a, map[string]*audioStream{"pb/1": a}, a.fine, f.Fine, func(b *fineBank) fineReading { return b.read(false) })
	v := make([]float64, fineSteps)
	for i, b := range f.Fine["pb/1"].V {
		v[i] = float64(b)/2 - 127
	}
	if got := sumAround(v, 1000); math.Abs(got+20) > 0.5 {
		t.Errorf("the tone on the second channel reads %.1f dB", got)
	}
	if len(f.only(shownRequest{Bands: []string{"pb/1"}}).Fine) != 0 || len(f.only(want).Fine) != 1 {
		t.Error("the slices go to the wrong pages")
	}
	if !want.audio() {
		t.Error("a page with only a spectrogram opens no audio")
	}
}
