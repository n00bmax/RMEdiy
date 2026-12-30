package main

import (
	"math"
	"slices"
	"strings"
	"testing"

	"github.com/n00bmax/RMEdiy/audiocap"
)

func ep(wave, name, device string, render, active bool) audiocap.Endpoint {
	return audiocap.Endpoint{ID: wave + name + device, Name: name, Device: device, Render: render, Active: active,
		Path: `{2}.\\?\usb#x\mfacewave` + wave}
}

func TestAudioBlocksFindTheChannelsOfARenamedDevice(t *testing.T) {
	const ufx, adi = "RME UFX+ USB 3.0", "RME ADI-2 Pro"
	all := []audiocap.Endpoint{
		ep("005_48", "Speakers", ufx, true, true), ep("005_44", "MADI (33-40)", ufx, true, false),
		ep("029_48", "Analog (9+10)", ufx, true, true),
		ep("027_48", "AES", adi, true, true), ep("027_44", "AES", ufx, true, false),
		ep("028_48", "Speakers", ufx, true, true), // nothing says what this carries
		ep("031_48", "ADAT (1-8)", ufx, false, true),
		ep("007_48", "MADI (1-8)", ufx, true, true), ep("007_44", "MADI (49-56)", ufx, true, false), // two answers
	}
	s := NewTotalMixService(TotalMixConfig{Enabled: true})
	s.rememberControl("/output/14/loopback", []interface{}{float32(0)}, "")
	got := map[string]int{}
	for _, b := range audioBlocks(all, "Fireface UFX+", true) {
		got[b.key(0, s)] = b.count
	}
	want := map[string]int{"pb/62": 8, "pb/8": 2, "in/14": 8}
	if len(got) != len(want) {
		t.Fatalf("got %v, want %v", got, want)
	}
	for k, n := range want {
		if got[k] != n {
			t.Errorf("%s: got %d channels, want %d", k, got[k], n)
		}
	}
	for _, b := range audioBlocks(all, "Fireface UFX+", false) {
		if b.side == "in" {
			t.Error("an input was offered with inputs switched off")
		}
	}
	if n := len(audioBlocks(all, "Fireface UCX II", true)); n != 0 {
		t.Errorf("a device whose layout is not known got %d blocks", n)
	}
}

func TestAnInputFedByAnOutputIsThatOutput(t *testing.T) {
	s := NewTotalMixService(TotalMixConfig{Enabled: true})
	block := []audioBlock{{side: "in", first: 14, count: 4}}
	if got := audioKeys(block, s); len(got) != 0 {
		t.Fatalf("offered %v before TotalMix said anything about loopback", got)
	}
	for address, v := range map[string]float32{"/output/14/loopback": 1, "/output/14/stereo": 1, "/output/16/loopback": 0, "/output/16/stereo": 1} {
		s.rememberControl(address, []interface{}{v}, "")
	}
	got := audioKeys(block, s)
	if want := []string{"out/14", "out/15", "in/16", "in/17"}; !slices.Equal(got, want) {
		t.Errorf("got %v, want %v", got, want)
	}
	// Loopback is switched off: what was heard so far was the output.
	a := &audioStream{block: block[0], stream: &audiocap.Stream{Rate: 48000}, bands: make([]*bandBank, 4), keys: make([]string, 4)}
	a.name(s)
	a.want(shownRequest{Bands: []string{"out/14", "in/16"}, Loud: []string{"out/14,out/15", "in/16", "pb/3"}})
	if len(a.loud) != 2 {
		t.Errorf("measures the loudness of %d cells, want the 2 on this device", len(a.loud))
	}
	s.rememberControl("/output/14/loopback", []interface{}{float32(0)}, "")
	a.name(s)
	if a.keys[0] != "in/14" || a.bands[0] != nil || a.bands[2] == nil || a.loud != nil {
		t.Errorf("after the switch: %v, %v", a.keys, a.bands)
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
		for i, hz := range audioBandCentres {
			b := newBandBank(rate)
			tone := sine(hz, -20, rate, 2*rate)
			for n, v := range tone {
				if n == rate {
					b.read(false) // the filters have settled
				}
				b.add(float64(v))
			}
			got := b.read(false)
			if math.Abs(got[i]+20) > 0.3 {
				t.Errorf("%g Hz at %d: its band read %.2f, want -20", hz, rate, got[i])
			}
			for _, j := range []int{i - 2, i + 2} {
				if j >= 0 && j < len(got) && got[j] > -34 {
					t.Errorf("%g Hz at %d: the band at %g read %.1f", hz, rate, audioBandCentres[j], got[j])
				}
			}
		}
	}
}

func TestFeedsAreWantedOnlyWhileAPageShowsThem(t *testing.T) {
	h := NewHub(0)
	a, b := newHubClient(h, nil), newHubClient(h, nil)
	h.add(a)
	h.add(b)
	if got := h.shown(); got.RMS || len(got.Bands) > 0 {
		t.Fatal("wanted before anybody asked")
	}
	h.noteShown(a, shownRequest{RMS: true, Bands: []string{"pb/62", "pb/63"}})
	h.noteShown(b, shownRequest{Bands: []string{"pb/62", "1", "2", "3", "4", "5", "6", "7", "8", "9"}})
	if got := h.shown(); !got.RMS || len(got.Bands) != audioMaxBands {
		t.Errorf("got %+v", got)
	}
	// Only the page that shows the RMS is sent it.
	h.flushShown([]*hubClient{a, b}, map[string]struct{}{topicRMS: {}}, topicRMS, adiNow(),
		func(s shownRequest) bool { return s.RMS }, func(shownRequest) interface{} { return 1 })
	if len(a.sendCh) != 1 || len(b.sendCh) != 0 {
		t.Errorf("%d frames to the page that shows it, %d to the other", len(a.sendCh), len(b.sendCh))
	}
	h.remove(a)
	h.noteShown(b, shownRequest{})
	if got := h.shown(); got.RMS || len(got.Bands) > 0 {
		t.Error("still wanted after the pages stopped")
	}
}

func TestAPageGetsOnlyTheAudioItShows(t *testing.T) {
	h := NewHub(0)
	bands, phase, same, none := newHubClient(h, nil), newHubClient(h, nil), newHubClient(h, nil), newHubClient(h, nil)
	all := []*hubClient{bands, phase, same, none}
	for _, c := range all {
		h.add(c)
	}
	h.noteShown(bands, shownRequest{Bands: []string{"pb/0"}})
	h.noteShown(phase, shownRequest{Phase: []string{"pb/2,pb/3"}})
	h.noteShown(same, shownRequest{Phase: []string{"pb/2,pb/3"}})
	f := audioFrame{Bands: map[string][]float64{"pb/0": {-20}}, Phase: map[string]phaseReading{"pb/2,pb/3": {Points: []int{77, 78}}}}
	h.flushShown(all, map[string]struct{}{topicAudio: {}}, topicAudio, adiNow(), shownRequest.audio,
		func(r shownRequest) interface{} { return f.only(r) })
	if len(none.sendCh) != 0 {
		t.Error("a page that shows no audio was sent some")
	}
	got := func(c *hubClient) string {
		select {
		case b := <-c.sendCh:
			return string(b)
		default:
			return ""
		}
	}
	if s := got(bands); !strings.Contains(s, `"pb/0":[-20]`) || strings.Contains(s, "pb/2") {
		t.Errorf("the spectrum page got %s", s)
	}
	one, two := got(phase), got(same)
	if !strings.Contains(one, "[77,78]") || strings.Contains(one, "pb/0") || one != two {
		t.Errorf("the phase pages got %s and %s", one, two)
	}
}

// loudnessOf plays a tone into both sides of a pair, or into one channel.
func loudnessOf(rate, sides int, hz, db float64, shift float64) loudReading {
	channels := []int{0, 1}[:sides]
	b := newLoudBank(channels, rate)
	frame := make([]float32, 2)
	for i := range 2 * rate {
		if i == rate {
			b.read() // the filters have settled
		}
		v := float32(math.Pow(10, db/20) * math.Sin(2*math.Pi*hz*float64(i)/float64(rate)+shift))
		frame[0], frame[1] = v, v
		b.add(frame)
	}
	return b.read()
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
			if len(r.Blocks) != 10 {
				t.Fatalf("%d blocks in a second", len(r.Blocks))
			}
			sum := 0.0
			for _, b := range r.Blocks {
				sum += math.Pow(10, b/10)
			}
			got, within := 10*math.Log10(sum/10), 0.1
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
		if got := loudnessOf(48000, 1, c.hz, -6, c.shift).Peak; math.Abs(got-c.want) > 0.25 {
			t.Errorf("%g Hz: true peak %.2f, want %.2f", c.hz, got, c.want)
		}
	}
}

func TestPhaseTellsMonoFromAReversedSide(t *testing.T) {
	for _, c := range []struct{ right, want float32 }{{1, 1}, {-1, -1}, {0.5, 1}} {
		b := newPhaseBank([]int{0, 1}, 48000)
		for _, v := range sine(1000, -6, 48000, 2400) {
			b.add([]float32{v, v * c.right})
		}
		r := b.read()
		if got := r.LR / math.Sqrt(r.LL*r.RR); math.Abs(got-float64(c.want)) > 0.001 {
			t.Errorf("a right side at %g: correlation %.3f", c.right, got)
		}
		if len(r.Points) != 2*phasePoints {
			t.Errorf("%d numbers to draw, want %d", len(r.Points), 2*phasePoints)
		}
	}
}

func TestSilenceStillEndsItsTenths(t *testing.T) {
	a := &audioStream{keys: []string{"pb/0", "pb/1"}, stream: &audiocap.Stream{Rate: 48000}, bands: make([]*bandBank, 2)}
	a.want(shownRequest{Loud: []string{"pb/0,pb/1"}, Phase: []string{"pb/0,pb/1", "pb/0"}})
	a.want(shownRequest{Sides: []string{"pb/0,pb/1"}})
	if bank := a.sides["pb/0,pb/1"]; bank == nil {
		t.Error("a correlation without a picture is not measured")
	} else {
		bank.add([]float32{0.5, -0.5})
		if r := bank.read(); r.LR != -0.25 || len(r.Points) != 0 {
			t.Errorf("correlation only: %+v", r)
		}
	}
	a.want(shownRequest{Loud: []string{"pb/0,pb/1"}, Phase: []string{"pb/0,pb/1", "pb/0"}})
	if len(a.phase) != 1 {
		t.Errorf("%d phase readings, want only the pair", len(a.phase))
	}
	a.take(nil, 4800, adiNow())
	a.take([]float32{float32(math.NaN()), 1, 1}, 2, adiNow()) // a short packet
	r := a.loud["pb/0,pb/1"].read()
	if len(r.Blocks) != 1 || r.Blocks[0] != audioSilence {
		t.Errorf("a silent tenth of a second reads %v", r.Blocks)
	}
	if !audioCell("in/3,in/4") || audioCell("in/3,in/4,in/5") || audioCell("madi/65/0/ad/1") || audioCell("") {
		t.Error("a page can ask for what is not a cell")
	}
}

func TestAPairNeedsTwoChannelsOfOneDevice(t *testing.T) {
	cell := loopbackMap{"out/0": "out/14"}.cell("out/0,out/14")
	if at := cellChannels(cell, []string{"out/14", "out/15"}); at != nil {
		t.Errorf("two outputs measured on one channel became the pair %v", at)
	}
	if at := cellChannels("out/14,out/15", []string{"out/14", "out/15"}); len(at) != 2 {
		t.Errorf("a real pair gave %v", at)
	}
	// Nothing is known about loopback on the first inputs, so that device has no channels yet.
	s := NewTotalMixService(TotalMixConfig{Enabled: true})
	got := audioDevices([]audioBlock{{side: "in", first: 0, count: 2}, {side: "pb", first: 8, count: 2}}, s)
	if len(got) != 1 || len(got[0]) != 2 {
		t.Errorf("devices: %v", got)
	}
}
