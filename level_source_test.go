package main

import (
	"math"
	"testing"
	"time"

	"github.com/n00bmax/RMEdiy/internal/tmremote"
)

// Feeds a moving level as TotalMix sends it: the highest of the last hold time.
func heldFeed(h *holdWatch, hold time.Duration, from time.Time, frames int) time.Time {
	const step = 50 * time.Millisecond
	level := func(i int) float64 { return -20 + 6*math.Sin(float64(i)*0.9) + 4*math.Sin(float64(i)*0.37) }
	for i := range frames {
		top := math.Inf(-1)
		for back := 0; time.Duration(back)*step <= hold; back++ {
			top = max(top, level(i-back))
		}
		h.note("out/0", float32(top), from.Add(time.Duration(i)*step))
	}
	return from.Add(time.Duration(frames) * step)
}

func TestHoldWatchTellsALivePeakFromAHeldOne(t *testing.T) {
	var h holdWatch
	at := heldFeed(&h, 2*time.Second, time.Unix(1000, 0), 1200)
	if h.short {
		t.Fatal("a peak held for two seconds was taken for a live one")
	}
	at = heldFeed(&h, 100*time.Millisecond, at, 200)
	if !h.short {
		t.Fatal("a peak held for 0.1 s was not taken for a live one")
	}
	heldFeed(&h, 2*time.Second, at, 4000)
	if h.short {
		t.Fatal("still live after the hold time went back to two seconds")
	}
}

func TestLevelsComeFromRemoteOnlyWhileItsPeakIsLive(t *testing.T) {
	s := &TotalMixService{totalMixCore: &totalMixCore{}}
	s.online, s.device = true, "Desk"
	s.channels = map[int]*TotalMixChannel{0: {Key: "out/0", Bus: busOutput}, 1: {Key: "out/1", Bus: busOutput, Index: 1}, 2: {Key: "out/2", Bus: busOutput, Index: 2}}
	s.meters = map[string]float32{"out/0": -30, "madi/x": -5}
	frame := func(peaks ...float32) {
		row := []tmremote.Reading{}
		for _, p := range peaks {
			row = append(row, tmremote.Reading{RMS: p - 10, Peak: p})
		}
		s.rms.device, s.rms.at, s.rms.post, s.rms.rows = "Desk", time.Now(), true, tmremote.Rows{nil, nil, row}
		s.noteRemoteLevelsLocked(s.rms.at)
	}
	frame(-12, -20, -108)
	if got := s.Meters()["out/0"]; got != -30 {
		t.Fatalf("a held peak was used as a level: %v", got)
	}
	s.rms.hold.short = true
	frame(-12, -20, -108)
	got := s.Meters()
	if got["out/0"] != -12 || got["out/1"] != -20 || got["madi/x"] != -5 {
		t.Fatalf("levels are not Remote's: %v", got)
	}
	if _, listed := got["out/2"]; listed {
		t.Fatal("a channel on which nothing was heard is listed")
	}
	frame(-200, -200, -200)
	if got := s.Meters()["out/1"]; got != levelSilence {
		t.Fatalf("silence reads %v", got)
	}
	if top := s.peaksSince()["out/1"]; top != -20 {
		t.Fatalf("the highest level between two looks is lost: %v", top)
	}
	frame(-20, -20, -200)
	s.peaksSince()
	s.applyOSC("/level/out/0", []interface{}{float32(-2)})
	if top := s.peaksSince()["out/0"]; top != -20 {
		t.Fatalf("the history has OSC's peak %v while the meters show Remote's", top)
	}
	s.applyOSC("/level/out/0", []interface{}{float32(-30)})
	s.rms.post = false
	if got := s.Meters()["out/0"]; got != -30 {
		t.Fatalf("a level from before the EQ was used: %v", got)
	}
	s.rms.post, s.rms.at = true, time.Now().Add(-2*time.Second)
	if got := s.Meters(); got["out/0"] != -30 || len(got) != 2 {
		t.Fatalf("no fallback to OSC: %v", got)
	}
}
