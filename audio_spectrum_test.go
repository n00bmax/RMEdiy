package main

import (
	"math"
	"slices"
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
	a.wantBands([]string{"out/14", "in/16"})
	s.rememberControl("/output/14/loopback", []interface{}{float32(0)}, "")
	a.name(s)
	if a.keys[0] != "in/14" || a.bands[0] != nil || a.bands[2] == nil {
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
		func(s shownRequest) bool { return s.RMS }, func() interface{} { return 1 })
	if len(a.sendCh) != 1 || len(b.sendCh) != 0 {
		t.Errorf("%d frames to the page that shows it, %d to the other", len(a.sendCh), len(b.sendCh))
	}
	h.remove(a)
	h.noteShown(b, shownRequest{})
	if got := h.shown(); got.RMS || len(got.Bands) > 0 {
		t.Error("still wanted after the pages stopped")
	}
}
