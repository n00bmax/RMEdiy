package measure

import (
	"math"
	"testing"
	"time"
)

func TestSilenceStillEndsItsTenths(t *testing.T) {
	now := time.Unix(1000, 0)
	e := NewEngine(48000, []string{"pb/0", "pb/1"}, now)
	e.Configure(Cells{Loud: []string{"pb/0,pb/1"}, Phase: []string{"pb/0,pb/1", "pb/0"}})
	e.Configure(Cells{Sides: []string{"pb/0,pb/1"}})
	e.Push([]float32{0.5, -0.5}, 1, false, now)
	if r, ok := e.Read(now).Sides["pb/0,pb/1"]; !ok || r.LR != -0.25 {
		t.Errorf("correlation only: %v %+v", ok, r)
	}
	e.Configure(Cells{Loud: []string{"pb/0,pb/1"}, Phase: []string{"pb/0,pb/1", "pb/0"}})
	e.Push(nil, 4800, false, now)
	e.Push([]float32{float32(math.NaN()), 1, 1}, 2, false, now) // a short packet
	got := e.Read(now)
	if len(got.Phase) != 1 {
		t.Errorf("%d phase readings, want only the pair", len(got.Phase))
	}
	if r := got.Loud["pb/0,pb/1"]; len(r.Blocks) != 1 || r.Blocks[0] != Silence {
		t.Errorf("a silent tenth of a second reads %v", r.Blocks)
	}
	if !IsCell("in/3,in/4") || IsCell("in/3,in/4,in/5") || IsCell("madi/65/0/ad/1") || IsCell("") {
		t.Error("a page can ask for what is not a cell")
	}
}

func TestALossAndAPauseStartANewRun(t *testing.T) {
	now := time.Unix(1000, 0)
	e := NewEngine(1000, []string{"pb/0"}, now)
	e.Configure(Cells{Loud: []string{"pb/0"}})
	read := func(ms int, gap bool) LoudReading {
		now = now.Add(time.Duration(ms) * time.Millisecond)
		e.Push(make([]float32, 250), 250, gap, now)
		e.Polled(now)
		return e.Read(now).Loud["pb/0"]
	}
	first := read(0, true) // Windows always reports a gap at the start
	if next := read(100, false); first.Lost || first.N != 2 || next.Run != first.Run || next.N != 5 {
		t.Errorf("without a gap: %+v then %+v", first, next)
	}
	lost := read(100, true)
	if !lost.Lost || lost.Run == first.Run || lost.N != 2 {
		t.Errorf("after a loss: %+v", lost)
	}
	e.Polled(now.Add(3 * time.Second)) // it was asked all that time and had nothing
	if paused := read(3000, true); paused.Lost || paused.Run == lost.Run {
		t.Errorf("after a pause: %+v", paused)
	}
}

// The last peak is said when a device stops, and not when it plays again.
func TestTheLastPeakIsNotKeptBack(t *testing.T) {
	now := time.Unix(1000, 0)
	e := NewEngine(48000, []string{"pb/0"}, now)
	e.Configure(Cells{Loud: []string{"pb/0"}})
	last := make([]float32, 2400)
	last[2398], last[2399] = 1, 1 // higher between and after them than on them
	e.Push(last, 2400, false, now)
	e.Read(now)
	now = now.Add(time.Second)
	r, sent := e.Read(now).Loud["pb/0"]
	if !sent || len(r.Tail) != 1 || r.Tail[0] < 1.9 || r.N != 0 {
		t.Errorf("after it stopped: %v %+v", sent, r)
	}
	if _, again := e.Read(now.Add(time.Second)).Loud["pb/0"]; again {
		t.Error("it is said again and again")
	}
}

// How the audio is cut into packets is the device's business and changes no figure.
func TestPacketsOfAnySizeReadTheSame(t *testing.T) {
	const pair = "pb/0,pb/1"
	samples := make([]float32, 2*48000)
	for i := range 48000 {
		at := float64(i) / 48000
		samples[2*i] = float32(0.5 * math.Sin(2*math.Pi*1000*at))
		samples[2*i+1] = float32(-0.25 * math.Sin(2*math.Pi*1000*at))
	}
	samples[len(samples)-2] = 1
	read := func(packet int) Reading {
		now := time.Unix(1000, 0)
		e := NewEngine(48000, []string{"pb/0", "pb/1"}, now)
		e.Configure(Cells{Bands: []string{"pb/0"}, Fine: []string{"pb/1"}, Loud: []string{pair}, Phase: []string{pair}, Sides: []string{pair}})
		for i := 0; i < 48000; i += packet {
			n := min(packet, 48000-i)
			e.Push(samples[2*i:2*(i+n)], n, false, now)
		}
		return e.Read(now)
	}
	one, many := read(48000), read(441)
	for i, v := range one.Bands["pb/0"] {
		if math.Abs(v-many.Bands["pb/0"][i]) > 1e-9 {
			t.Errorf("band %d reads %v and %v", i, v, many.Bands["pb/0"][i])
		}
	}
	for i, v := range one.Fine["pb/1"].V {
		if v != many.Fine["pb/1"].V[i] {
			t.Fatalf("step %d of the spectrogram reads %v and %v", i, v, many.Fine["pb/1"].V[i])
		}
	}
	a, b := one.Loud[pair], many.Loud[pair]
	if a.N != 10 || a.N != b.N {
		t.Fatalf("%d and %d tenths of a second", a.N, b.N)
	}
	for i := range a.Blocks {
		if a.Blocks[i] != b.Blocks[i] || a.Peaks[i] != b.Peaks[i] {
			t.Errorf("tenth %d: %v, %v and %v, %v", i, a.Blocks[i], a.Peaks[i], b.Blocks[i], b.Peaks[i])
		}
	}
	if s := one.Sides[pair]; s != many.Sides[pair] || s != one.Phase[pair].SidesReading || s.LR >= 0 || s.LL <= s.RR {
		t.Errorf("the sides read %+v and %+v", s, many.Sides[pair])
	}
}
