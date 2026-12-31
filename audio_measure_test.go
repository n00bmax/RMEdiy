package main

import (
	"fmt"
	"math"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/n00bmax/RMEdiy/audiocap"
	"github.com/n00bmax/RMEdiy/internal/measure"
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
	a := &audioStream{block: block[0], stream: &audiocap.Stream{Rate: 48000}, bands: make([]*measure.BandBank, 4), keys: make([]string, 4)}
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
	f := audioFrame{Bands: map[string][]float64{"pb/0": {-20}}, Phase: map[string]measure.PhaseReading{"pb/2,pb/3": {Points: []int{77, 78}}}}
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

func TestSilenceStillEndsItsTenths(t *testing.T) {
	a := &audioStream{keys: []string{"pb/0", "pb/1"}, stream: &audiocap.Stream{Rate: 48000}, bands: make([]*measure.BandBank, 2), heard: make([]time.Time, 2)}
	a.want(shownRequest{Loud: []string{"pb/0,pb/1"}, Phase: []string{"pb/0,pb/1", "pb/0"}})
	a.want(shownRequest{Sides: []string{"pb/0,pb/1"}})
	if bank := a.sides["pb/0,pb/1"]; bank == nil {
		t.Error("a correlation without a picture is not measured")
	} else {
		bank.Add([]float32{0.5, -0.5})
		if r := bank.Read(); r.LR != -0.25 || len(r.Points) != 0 {
			t.Errorf("correlation only: %+v", r)
		}
	}
	a.want(shownRequest{Loud: []string{"pb/0,pb/1"}, Phase: []string{"pb/0,pb/1", "pb/0"}})
	if len(a.phase) != 1 {
		t.Errorf("%d phase readings, want only the pair", len(a.phase))
	}
	a.take(nil, 4800, false, adiNow())
	a.take([]float32{float32(math.NaN()), 1, 1}, 2, false, adiNow()) // a short packet
	r := a.loud["pb/0,pb/1"].Read()
	if len(r.Blocks) != 1 || r.Blocks[0] != measure.Silence {
		t.Errorf("a silent tenth of a second reads %v", r.Blocks)
	}
	if !measure.IsCell("in/3,in/4") || measure.IsCell("in/3,in/4,in/5") || measure.IsCell("madi/65/0/ad/1") || measure.IsCell("") {
		t.Error("a page can ask for what is not a cell")
	}
}

func BenchmarkTheBands(b *testing.B) {
	bank := measure.NewBandBank(48000)
	for i := range b.N {
		bank.Add(math.Sin(float64(i)))
	}
}

func TestALossAndAPauseStartANewRun(t *testing.T) {
	a := &audioStream{keys: []string{"pb/0"}, stream: &audiocap.Stream{Rate: 1000}, bands: make([]*measure.BandBank, 1), heard: make([]time.Time, 1)}
	a.want(shownRequest{Loud: []string{"pb/0"}})
	now := adiNow()
	a.last, a.looked = now, now
	read := func(ms int, gap bool) measure.LoudReading {
		now = now.Add(time.Duration(ms) * time.Millisecond)
		a.take(make([]float32, 250), 250, gap, now)
		a.looked = now
		return a.loud["pb/0"].Read()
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

// A device that played something else for a while does not bring its past along.
func TestAnotherDeviceStartsItsOwnMeasurement(t *testing.T) {
	now, cell := adiNow(), "pb/0"
	stream := func(id string) *audioStream {
		return &audioStream{block: audioBlock{Endpoint: audiocap.Endpoint{ID: id}}, keys: []string{cell}, stream: &audiocap.Stream{Rate: 48000}, bands: make([]*measure.BandBank, 1), heard: make([]time.Time, 1)}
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
	measure := func() measure.LoudReading {
		f := audioFrame{Loud: map[string]measure.LoudReading{}}
		cells = pins.choose([]string{cell}, []*audioStream{one, two}, now)
		readCells(cells[cell], cells, cells[cell].loud, f.Loud, (*measure.LoudBank).Read)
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
	a := &audioStream{block: audioBlock{Endpoint: audiocap.Endpoint{ID: "one"}}, keys: []string{cell}, stream: &audiocap.Stream{Rate: 48000}, bands: make([]*measure.BandBank, 1), heard: make([]time.Time, 1)}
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
	if at := measure.CellChannels(cell, []string{"out/14", "out/15"}); at != nil {
		t.Errorf("two outputs measured on one channel became the pair %v", at)
	}
	if at := measure.CellChannels("out/14,out/15", []string{"out/14", "out/15"}); len(at) != 2 {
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
