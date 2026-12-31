package audio

import (
	"math"
	"slices"

	"testing"
	"time"

	"github.com/n00bmax/RMEdiy/audiocap"
	"github.com/n00bmax/RMEdiy/internal/adi"
	"github.com/n00bmax/RMEdiy/internal/config"
	"github.com/n00bmax/RMEdiy/internal/measure"
	"github.com/n00bmax/RMEdiy/internal/totalmix"
)

// testStream is an open device with software playback from the first channel on.
func testStream(id string, channels int, now time.Time) *audioStream {
	b := audioBlock{Endpoint: audiocap.Endpoint{ID: id}, side: "pb", count: channels}
	return &audioStream{block: b, stream: &audiocap.Stream{Rate: 48000}, engine: measure.NewEngine(48000, b.keys(nil), now)}
}

func TestAnInputFedByAnOutputIsThatOutput(t *testing.T) {
	now := adi.Now()
	s := totalmix.New(config.TotalMixConfig{Enabled: true})
	block := []audioBlock{{side: "in", first: 14, count: 4}}
	if got := audioKeys(block, s); len(got) != 0 {
		t.Fatalf("offered %v before TotalMix said anything about loopback", got)
	}
	for address, v := range map[string]float32{"/output/14/loopback": 1, "/output/14/stereo": 1, "/output/16/loopback": 0, "/output/16/stereo": 1} {
		s.TestFeed(address, []interface{}{v})
	}
	got := audioKeys(block, s)
	if want := []string{"out/14", "out/15", "in/16", "in/17"}; !slices.Equal(got, want) {
		t.Errorf("got %v, want %v", got, want)
	}
	// Loopback is switched off: what was heard so far was the output.
	a := testStream("one", 4, now)
	a.block = block[0]
	a.engine.Name(a.block.keys(s))
	a.engine.Configure(measure.Cells{Bands: []string{"out/14", "in/16"}, Loud: []string{"out/14,out/15", "in/16", "pb/3"}})
	read := func() measure.Reading {
		a.engine.Push(nil, 4800, false, now)
		return a.engine.Read(now)
	}
	if got := read(); len(got.Loud) != 2 || len(got.Bands) != 2 {
		t.Errorf("measures %d and %d cells, want the 2 on this device", len(got.Loud), len(got.Bands))
	}
	s.TestFeed("/output/14/loopback", []interface{}{float32(0)})
	a.engine.Name(a.block.keys(s))
	if got := read(); !a.engine.Has("in/14") || got.Bands["in/16"] == nil || len(got.Bands) != 1 || len(got.Loud) != 0 {
		t.Errorf("after the switch: %+v", got)
	}
}

func BenchmarkTheBands(b *testing.B) {
	bank := measure.NewBandBank(48000)
	for i := range b.N {
		bank.Add(math.Sin(float64(i)))
	}
}

// A device that played something else for a while does not bring its past along.
func TestAnotherDeviceStartsItsOwnMeasurement(t *testing.T) {
	now, cell := adi.Now(), "pb/0"
	one, two := testStream("one", 1, now), testStream("two", 1, now)
	want, pins := measure.Cells{Loud: []string{cell}}, audioPins{}
	take := func(a *audioStream, v float32) {
		a.engine.Configure(want)
		a.engine.Push(slices.Repeat([]float32{v}, 24000), 24000, false, now)
		a.engine.Polled(now)
	}
	take(one, 0.01)
	read := func() measure.LoudReading { return measured([]*audioStream{one, two}, want, pins, now).Loud[cell] }
	read()
	take(two, 0.9)
	take(one, 0.01)
	if r := read(); r.N != 10 || r.Peaks[0] > -35 {
		t.Fatalf("not the first device: %+v", r)
	}
	take(two, 0) // it goes quiet, and later it is the one that plays
	now = now.Add(audioPinned)
	two.engine.Push(slices.Repeat([]float32{0.5}, 2400), 2400, false, now)
	if r := read(); r.N != 1 || r.Peaks[0] > -100 || len(r.Tail) != 0 {
		t.Errorf("the other device came with its past: %+v", r)
	}
	two.engine.Push(make([]float32, 2400), 2400, false, now)
	if r := read(); r.N != 2 || r.Peaks[1] < -6.1 {
		t.Errorf("the packet it was chosen for is not in it: %+v", r)
	}
	take(two, 0.5)
	if r := read(); r.N != 7 {
		t.Errorf("then it does not go on: %+v", r)
	}
}

func TestACellStaysOnItsDevice(t *testing.T) {
	now := adi.Now()
	all, two := testStream("all", 2, now), testStream("two", 2, now)
	sound := func(a *audioStream) { a.engine.Push([]float32{0.5, 0}, 1, false, now) }
	open, pins := []*audioStream{all, two}, audioPins{}
	pick := func() string { return pins.pick("pb/0,pb/1", open, now).block.ID }
	if got := pick(); got != "all" {
		t.Errorf("silent: %s", got)
	}
	sound(two)
	if got := pick(); got != "two" {
		t.Errorf("the one that plays is not taken: %s", got)
	}
	sound(all)
	if got := pick(); got != "two" {
		t.Errorf("both play, and it moved to %s", got)
	}
	now = now.Add(audioPinned)
	sound(all)
	if got := pick(); got != "all" {
		t.Errorf("the other one stopped, and it stays on %s", got)
	}
	if pins.pick("pb/5", open, now) != nil {
		t.Error("a cell that is nowhere was found")
	}
}
