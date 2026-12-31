package main

import (
	"math"

	"testing"
	"time"

	"github.com/n00bmax/RMEdiy/audiocap"
	"github.com/n00bmax/RMEdiy/internal/measure"
)

// heardFine plays seconds of a sound and gives the last slice in dB.
func heardFine(rate int, seconds float64, sound func(t float64) float64) []float64 {
	b := measure.NewFineBank(rate)
	for i := range int(seconds * float64(rate)) {
		b.Add(sound(float64(i) / float64(rate)))
	}
	out := make([]float64, measure.FineSteps)
	for i, v := range b.Read(false).V {
		out[i] = float64(v)/2 - 127
	}
	return out
}

func tone(hz, db float64) func(float64) float64 {
	return func(t float64) float64 { return math.Pow(10, db/20) * math.Sin(2*math.Pi*hz*t+0.4) }
}

// sumAround is the power of the steps within a quarter tone of a frequency.
func sumAround(v []float64, hz float64) float64 {
	at, sum := int(measure.FineStep(hz)), 0.0
	for i := max(0, at-2); i <= min(measure.FineSteps-1, at+2); i++ {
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
				if math.Abs(float64(i)+0.5-measure.FineStep(hz)) > 10 && db > -75 {
					t.Errorf("%d Hz rate: %g Hz also shows %.1f dB at step %d, its own is %.1f", rate, hz, db, i, measure.FineStep(hz))
					break
				}
			}
		}
	}
}

func TestFineSpectrumTellsBassNotesApart(t *testing.T) {
	for _, pair := range [][2]float64{{60, 63}, {41.2, 43.7}, {200, 208}} {
		v := heardFine(48000, 3, func(s float64) float64 { return tone(pair[0], -20)(s) + tone(pair[1], -20)(s) })
		a, b := int(measure.FineStep(pair[0])), int(measure.FineStep(pair[1]))
		low := math.Inf(1)
		for i := a + 1; i < b; i++ {
			low = math.Min(low, v[i])
		}
		if top := math.Min(math.Max(v[a], v[a-1]), math.Max(v[b], v[b+1])); top-low < 6 {
			t.Errorf("%g and %g Hz run together: %.1f dB with %.1f between them", pair[0], pair[1], top, low)
		}
	}
}

func TestFineSpectrumForgetsAfterAPause(t *testing.T) {
	b := measure.NewFineBank(48000)
	for i := range 48000 {
		b.Add(tone(60, -10)(float64(i) / 48000))
	}
	was := b.Read(false).V
	if got := b.Read(true).V; string(got) != string(was) {
		t.Error("a packet that is a little late clears the picture")
	}
	if got := b.Read(false).V; string(got) != string(make([]byte, measure.FineSteps)) {
		t.Error("a device that sends nothing still shows a sound")
	}
	b.Reset()
	b.Silence(100)
	if got := b.Read(false).V; string(got) != string(make([]byte, measure.FineSteps)) {
		t.Error("something is left after a reset")
	}
}

func TestFineSpectrumIsQuickEnough(t *testing.T) {
	b := measure.NewFineBank(48000)
	for i := range 96000 {
		b.Add(tone(440, -10)(float64(i) / 48000))
	}
	begun := time.Now()
	for range 20 {
		b.Frames = 1
		b.Read(false)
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
	a := &audioStream{stream: &audiocap.Stream{Rate: 48000, Channels: 2}, keys: []string{"pb/0", "pb/1"}, bands: make([]*measure.BandBank, 2),
		heard: make([]time.Time, 2), last: now, looked: now}
	want := shownRequest{Fine: []string{"pb/1"}}
	a.want(want)
	samples := make([]float32, 2*48000)
	for i := range 48000 {
		samples[2*i+1] = float32(tone(1000, -20)(float64(i) / 48000))
	}
	a.take(samples, 48000, false, now)
	f := audioFrame{Fine: map[string]measure.FineReading{}}
	readCells(a, map[string]*audioStream{"pb/1": a}, a.fine, f.Fine, func(b *measure.FineBank) measure.FineReading { return b.Read(false) })
	v := make([]float64, measure.FineSteps)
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
