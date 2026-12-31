package main

import (
	"encoding/base64"
	"encoding/binary"
	"math"
	"testing"
	"time"

	"github.com/n00bmax/RMEdiy/internal/config"
)

func spanValues(t *testing.T, text string) []float64 {
	t.Helper()
	b, err := base64.StdEncoding.DecodeString(text)
	if err != nil {
		t.Fatal(err)
	}
	var out []float64
	for i := 0; i < len(b); i += 2 {
		v := int16(binary.LittleEndian.Uint16(b[i:]))
		if v == levelHistoryNone {
			out = append(out, math.Inf(-1))
			continue
		}
		out = append(out, float64(v)/10)
	}
	return out
}

func TestTheLevelHistoryKeepsMeanPowerAndTheHighestPeak(t *testing.T) {
	h := &levelHistory{}
	at := time.Unix(5000, 0)
	look := func(rms float32, peak map[string]float32) {
		h.add(at, map[string][2]float32{"out/0": {rms, 0}}, func() map[string]float32 { return peak })
		at = at.Add(500 * time.Millisecond)
	}
	look(-20, nil)
	look(-60, nil)
	look(-30, map[string]float32{"out/0": -7.3, "in/0": -50})
	first, last, got := h.span(0)
	if first != 5000 || last != 5000 {
		t.Fatalf("from %d to %d", first, last)
	}
	// Half the time at -20 is 3 dB less, not the -40 between the two.
	if v := spanValues(t, got["out/0"].RMS); len(v) != 1 || v[0] != -23 {
		t.Errorf("average %v", v)
	}
	if v := spanValues(t, got["out/0"].Peak); v[0] != -7.3 {
		t.Errorf("peak %v", v)
	}
	if v := spanValues(t, got["in/0"].RMS); !math.IsInf(v[0], -1) {
		t.Errorf("a channel with no RMS has the average %v", v)
	}
	// Asleep for four seconds, then TotalMix does not answer.
	at = at.Add(4 * time.Second)
	look(-30, nil)
	_, last, got = h.span(5000)
	v := spanValues(t, got["out/0"].RMS)
	if len(v) != int(last-5000+1) || v[1] != -30 || !math.IsInf(v[2], -1) {
		t.Errorf("after a gap %v up to %d", v, last)
	}
	if p := spanValues(t, got["out/0"].Peak); !math.IsInf(p[1], -1) {
		t.Errorf("a peak while TotalMix does not answer: %v", p)
	}
	if _, _, none := h.span(last + 1); len(none) != 0 {
		t.Error("seconds that are not over yet were given")
	}
	// It never gives more than it holds, however long it ran.
	at = at.Add(3 * levelHistorySeconds * time.Second)
	look(-30, nil)
	first, last, _ = h.span(0)
	if last-first+1 != levelHistorySeconds {
		t.Errorf("%d seconds kept", last-first+1)
	}
	at = time.Unix(100, 0) // the clock was set back
	look(-30, nil)
	look(-30, nil)
	look(-30, nil)
	if first, last, _ = h.span(0); first != 100 || last != 100 {
		t.Errorf("after the clock was set back: %d to %d", first, last)
	}
}

// The clock and the feed both add, and one can come a moment late over a second's end.
func TestALateFrameDoesNotClearTheHistory(t *testing.T) {
	h := &levelHistory{}
	none := func() map[string]float32 { return nil }
	frame := map[string][2]float32{"out/0": {-20, 0}}
	for _, ms := range []int64{4999100, 5000100, 5001000, 5000999, 5001500, 5002000} {
		h.add(time.UnixMilli(ms), frame, none)
	}
	if first, last, got := h.span(0); first != 4999 || last != 5001 || len(got) != 1 {
		t.Errorf("kept %d to %d, %d channels", first, last, len(got))
	}
}

func TestAPeakBetweenTwoLooksIsKept(t *testing.T) {
	s := NewTotalMixService(config.TotalMixConfig{Enabled: true, Mode: config.TotalMixModeGlobal})
	for _, db := range []float32{-30, -4, -40} {
		s.applyOSC("/level/out/0", []interface{}{db})
	}
	s.mu.Lock()
	s.online = true
	s.mu.Unlock()
	if got := s.peaksSince()["out/0"]; got != -4 {
		t.Errorf("the highest was %v", got)
	}
	if got := s.peaksSince()["out/0"]; got != -40 {
		t.Errorf("later the standing level is %v", got)
	}
	s.mu.Lock()
	s.online = false
	s.mu.Unlock()
	if s.peaksSince() != nil {
		t.Error("levels of a desk that does not answer")
	}
}

func TestAWatchSaysWhenOneSideStaysLouder(t *testing.T) {
	l := &watchList{list: []*watchState{{watch: LevelWatch{Name: "Main", Channel: []string{"out/6", "out/7"}, Kind: "balance", DB: 3, Seconds: 10}}}}
	now, s := time.Unix(1000, 0), l.list[0]
	run := func(seconds int, left, right float32) {
		for range seconds * 10 {
			now = now.Add(watchTick)
			l.look(now, true, map[string]float32{"out/6": 0, "out/7": 0}, map[string][2]float32{"out/6": {left, 0}, "out/7": {right, 0}})
		}
	}
	run(30, -20, -22)
	if s.active {
		t.Fatal("2 dB counted as more than 3")
	}
	run(14, -26, -20)
	if !s.active {
		t.Fatal("6 dB to the right went unnoticed")
	}
	run(14, -20, -20)
	if s.active {
		t.Fatal("it stayed on when both were equal")
	}
	run(14, -80, -95)
	if s.active {
		t.Error("a pause counted as one side being louder")
	}
	for _, bad := range []LevelWatch{{Name: "x", Channel: []string{"out/6"}, Kind: "balance", DB: 3, Seconds: 10},
		{Name: "x", Channel: []string{"out/6", "out/7"}, Kind: "balance", DB: -3, Seconds: 10}} {
		if bad.check() == nil {
			t.Errorf("%+v was accepted", bad)
		}
	}
}
