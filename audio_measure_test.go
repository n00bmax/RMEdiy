package main

import (
	"fmt"
	"math"
	"slices"
	"strings"
	"testing"
	"time"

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
			if math.Abs(got[i]+20) > 0.1 {
				t.Errorf("%g Hz at %d: its band read %.2f, want -20", hz, rate, got[i])
			}
			// What IEC 61260-1 asks of a class 1 filter, two bands and an octave away.
			for away, least := range map[int]float64{2: 30, 3: 42} {
				for _, j := range []int{i - away, i + away} {
					if j >= 0 && j < len(got) && audioBandCentres[j] >= 16000 && j > i {
						least -= 3 // too close to half the sample rate
					}
					if j >= 0 && j < len(got) && got[j] > -20-least {
						t.Errorf("%g Hz at %d: the band at %g read %.1f", hz, rate, audioBandCentres[j], got[j])
					}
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
	h.noteShown(b, shownRequest{Bands: []string{"pb/62", "1", "madi/65/0/ad/1", "pb/1"}})
	if got := h.shown(); !got.RMS || strings.Join(got.Bands, " ") != "pb/62 pb/63 pb/1" {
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
	for i := range 2 * rate { // a second for the filters to settle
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
	a := &audioStream{keys: []string{"pb/0", "pb/1"}, stream: &audiocap.Stream{Rate: 48000}, bands: make([]*bandBank, 2), heard: make([]time.Time, 2)}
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
	a.take(nil, 4800, false, adiNow())
	a.take([]float32{float32(math.NaN()), 1, 1}, 2, false, adiNow()) // a short packet
	r := a.loud["pb/0,pb/1"].read()
	if len(r.Blocks) != 1 || r.Blocks[0] != audioSilence {
		t.Errorf("a silent tenth of a second reads %v", r.Blocks)
	}
	if !audioCell("in/3,in/4") || audioCell("in/3,in/4,in/5") || audioCell("madi/65/0/ad/1") || audioCell("") {
		t.Error("a page can ask for what is not a cell")
	}
}

// A tone that is in time with the drawn samples used to hit the same place of its
// wave every time, and drew a dot.
func TestThePhasePictureHasNoBlindSpot(t *testing.T) {
	b := newPhaseBank([]int{0, 1}, 48000)
	for i := range 2400 {
		v := float32(0.5 * math.Sin(2*math.Pi*float64(i)/float64(b.step)))
		b.add([]float32{v, -v})
	}
	if r := b.read(); slices.Max(r.Points) < 4500 || slices.Min(r.Points) > -4500 {
		t.Errorf("a tone of 0.5 is drawn from %d to %d", slices.Min(r.Points), slices.Max(r.Points))
	}
}

func BenchmarkTheBands(b *testing.B) {
	bank := newBandBank(48000)
	for i := range b.N {
		bank.add(math.Sin(float64(i)))
	}
}

func TestTheBandsEndWhereTheySay(t *testing.T) {
	level := func(rate int, band int, hz float64) float64 {
		b := newBandBank(rate)
		for i := range 2 * rate {
			if i == rate {
				b.read(false)
			}
			b.add(math.Sin(2 * math.Pi * hz * float64(i) / float64(rate)))
		}
		return b.read(false)[band]
	}
	for _, rate := range []int{44100, 48000} {
		for band, hz := range audioBandCentres {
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
	for i, v := range newBandBank(22050).read(false) {
		if v != audioSilence {
			t.Errorf("band %d reads %g", i, v)
		}
	}
	b := newBandBank(22050)
	for i := range 2205 {
		b.add(math.Sin(float64(i)))
	}
	if got := b.read(false); got[len(got)-1] != audioSilence || math.IsNaN(slices.Max(got)) {
		t.Errorf("above half the sample rate: %v", got)
	}
}

func TestALossAndAPauseStartANewRun(t *testing.T) {
	a := &audioStream{keys: []string{"pb/0"}, stream: &audiocap.Stream{Rate: 1000}, bands: make([]*bandBank, 1), heard: make([]time.Time, 1)}
	a.want(shownRequest{Loud: []string{"pb/0"}})
	now := adiNow()
	a.last, a.looked = now, now
	read := func(ms int, gap bool) loudReading {
		now = now.Add(time.Duration(ms) * time.Millisecond)
		a.take(make([]float32, 250), 250, gap, now)
		a.looked = now
		return a.loud["pb/0"].read()
	}
	first := read(0, true) // Windows always reports a gap at the start
	if next := read(100, false); first.Lost || first.N != 2 || next.Run != first.Run || next.N != 5 {
		t.Errorf("without a gap: %+v then %+v", first, next)
	}
	lost := read(100, true)
	if !lost.Lost || lost.Run == first.Run || lost.N != 2 {
		t.Errorf("after a loss: %+v", lost)
	}
	a.looked = now.Add(3 * time.Second) // it was asked all that time and had nothing
	if paused := read(3000, true); paused.Lost || paused.Run == lost.Run {
		t.Errorf("after a pause: %+v", paused)
	}
}

// A peak in the tenth that a break cuts off is still a peak.
func TestABreakKeepsThePeakBeforeIt(t *testing.T) {
	b := newLoudBank([]int{0}, 48000)
	play := func(frames int, v float32) {
		for i := range frames {
			b.add([]float32{map[bool]float32{true: v}[i == frames/2]})
		}
	}
	play(2400, 1)
	b.broken(true)
	b.broken(true) // and again before anything was finished
	if r := b.read(); len(r.Tail) != 1 || r.Tail[0] < -0.1 || r.N != 0 {
		t.Errorf("after the break: %+v", r)
	}
	play(4800, 0.1)
	b.read()
	play(2400, 0.01)
	b.broken(false)
	if r := b.read(); len(r.Tail) != 1 || r.Tail[0] > -39 {
		t.Errorf("a peak that was already sent comes again: %+v", r)
	}
}

// A device that played something else for a while does not bring its past along.
func TestAnotherDeviceStartsItsOwnMeasurement(t *testing.T) {
	now, cell := adiNow(), "pb/0"
	stream := func(id string) *audioStream {
		return &audioStream{block: audioBlock{Endpoint: audiocap.Endpoint{ID: id}}, keys: []string{cell}, stream: &audiocap.Stream{Rate: 48000}, bands: make([]*bandBank, 1), heard: make([]time.Time, 1)}
	}
	one, two := stream("one"), stream("two")
	want, pins := shownRequest{Loud: []string{cell}}, audioPins{}
	take := func(a *audioStream, v float32) {
		a.want(want)
		a.take(slices.Repeat([]float32{v}, 24000), 24000, false, now)
		a.looked = now
	}
	take(one, 0.01)
	cells := map[string]*audioStream{cell: one}
	measure := func() loudReading {
		f := audioFrame{Loud: map[string]loudReading{}}
		cells = pins.choose([]string{cell}, []*audioStream{one, two}, now)
		readCells(cells[cell], cells, cells[cell].loud, f.Loud, (*loudBank).read)
		return f.Loud[cell]
	}
	measure()
	take(two, 0.9)
	if r := measure(); r.N != 5 || r.Peaks[0] > -35 {
		t.Fatalf("not the first device: %+v", r)
	}
	take(two, 0) // it goes quiet, and later it is the one that plays
	now = now.Add(audioPinned)
	two.take(slices.Repeat([]float32{0.5}, 2400), 2400, false, now)
	if r := measure(); r.N != 1 || r.Peaks[0] > -100 || len(r.Tail) != 0 {
		t.Errorf("the other device came with its past: %+v", r)
	}
	two.take(make([]float32, 2400), 2400, false, now)
	if r := measure(); r.N != 2 || r.Peaks[1] < -6.1 {
		t.Errorf("the packet it was chosen for is not in it: %+v", r)
	}
	take(two, 0.5)
	if r := measure(); r.N != 7 {
		t.Errorf("then it does not go on: %+v", r)
	}
}

// The last peak is said when a device stops, and not when it plays again.
func TestTheLastPeakIsNotKeptBack(t *testing.T) {
	now, cell := adiNow(), "pb/0"
	a := &audioStream{block: audioBlock{Endpoint: audiocap.Endpoint{ID: "one"}}, keys: []string{cell}, stream: &audiocap.Stream{Rate: 48000}, bands: make([]*bandBank, 1), heard: make([]time.Time, 1)}
	want, pins := shownRequest{Loud: []string{cell}}, audioPins{}
	a.want(want)
	a.last, a.looked = now, now
	last := make([]float32, 2400)
	last[2398], last[2399] = 1, 1 // higher between and after them than on them
	a.take(last, 2400, false, now)
	a.frames = 0 // the last frame had it
	now = now.Add(time.Second)
	r, sent := measured([]*audioStream{a}, want, pins, now).Loud[cell]
	if !sent || len(r.Tail) != 1 || r.Tail[0] < 1.9 || r.N != 0 {
		t.Errorf("after it stopped: %v %+v", sent, r)
	}
	if _, again := measured([]*audioStream{a}, want, pins, now.Add(time.Second)).Loud[cell]; again {
		t.Error("it is said again and again")
	}
}

func TestACellStaysOnItsDevice(t *testing.T) {
	now := adiNow()
	stream := func(id string) *audioStream {
		return &audioStream{block: audioBlock{Endpoint: audiocap.Endpoint{ID: id}}, keys: []string{"pb/0", "pb/1"}, heard: make([]time.Time, 2)}
	}
	all, two := stream("all"), stream("two")
	open, pins := []*audioStream{all, two}, audioPins{}
	pick := func() string { return pins.pick("pb/0,pb/1", open, now).block.ID }
	if got := pick(); got != "all" {
		t.Errorf("silent: %s", got)
	}
	two.heard[0] = now
	if got := pick(); got != "two" {
		t.Errorf("the one that plays is not taken: %s", got)
	}
	all.heard[0] = now
	if got := pick(); got != "two" {
		t.Errorf("both play, and it moved to %s", got)
	}
	now = now.Add(audioPinned)
	all.heard[0] = now
	if got := pick(); got != "all" {
		t.Errorf("the other one stopped, and it stays on %s", got)
	}
	if pins.pick("pb/5", open, now) != nil {
		t.Error("a cell that is nowhere was found")
	}
}

func TestWhatIsMeasuredStaysWhenMoreIsAsked(t *testing.T) {
	list := func(from, n int) (out []string) {
		for i := range n {
			out = append(out, fmt.Sprintf("pb/%d", from+i))
		}
		return out
	}
	had, left := admit(shownRequest{}, shownRequest{Bands: list(10, 6)})
	if len(had.Bands) != 6 || left != nil {
		t.Fatalf("%v, left out %v", had.Bands, left)
	}
	now, left := admit(had, shownRequest{Bands: append(list(0, 5), list(10, 6)...)})
	if !slices.Equal(now.Bands[:6], had.Bands) || len(now.Bands) != audioMaxBands || !slices.Equal(left, []string{"pb/2", "pb/3", "pb/4"}) {
		t.Errorf("%v, left out %v", now.Bands, left)
	}
	if now, _ = admit(now, shownRequest{Bands: list(0, 5)}); len(now.Bands) != 5 {
		t.Errorf("after the first page closed: %v", now.Bands)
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

func TestAMacHasTheWholeInterfaceInOneDevice(t *testing.T) {
	mac := func(uid, name string, render bool, first, count, total int) audiocap.Endpoint {
		return audiocap.Endpoint{ID: fmt.Sprint(uid, render, first), Path: uid, Device: name, Render: render, Active: true, First: first, Count: count, Total: total}
	}
	const ufx = "Fireface UFX+ (23812345)"
	one := []audiocap.Endpoint{
		mac("built-in", "MacBook Pro Speakers", true, 0, 2, 2),
		mac("a", ufx, false, 0, 94, 94), mac("a", ufx, true, 0, 30, 94), mac("a", ufx, true, 30, 64, 94),
	}
	got := audioBlocks(one, "Fireface UFX+", true)
	if len(got) != 3 || got[0].side != "in" || got[0].count != 94 || got[2].side != "pb" || got[2].first != 30 || got[2].count != 64 {
		t.Fatalf("got %+v", got)
	}
	if got[2].key(2, nil) != "pb/32" {
		t.Errorf("the third MADI channel is %q", got[2].key(2, nil))
	}
	for _, b := range audioBlocks(one, "Fireface UFX+", false) {
		if b.side != "pb" {
			t.Error("an input was offered with inputs switched off")
		}
	}
	for what, all := range map[string][]audiocap.Endpoint{
		"another number of channels": {mac("a", ufx, true, 0, 24, 24)},
		"two interfaces":             {mac("a", ufx, true, 0, 94, 94), mac("b", "Fireface UFX+ (2)", true, 0, 94, 94)},
	} {
		if n := len(audioBlocks(all, "Fireface UFX+", true)); n != 0 {
			t.Errorf("%s: %d blocks, want none", what, n)
		}
	}
}
