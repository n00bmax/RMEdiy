package main

import (
	"fmt"
	"testing"
	"time"

	"github.com/n00bmax/RMEdiy/internal/config"
)

func TestHistoryKeepsOneEntryForADrag(t *testing.T) {
	var h deskHistory
	now := time.Now()
	for i := 0; i < 20; i++ {
		now = now.Add(50 * time.Millisecond)
		h.note("/output/0/volume", float32(-i), float32(-i-1), "RMEdiy", now)
	}
	h.note("/output/0/volume", -20, -20.2, "TotalMix", now) // its answer, rounded
	h.note("/output/0/groupflags", 0, 4096, "TotalMix", now)
	h.note("/level/out/0", -60, -20, "TotalMix", now)
	got := h.list()
	if len(got) != 1 || got[0].From != 0 || got[0].To != -20.2 || got[0].By != "RMEdiy" {
		t.Fatalf("a drag left %+v", got)
	}
	h.note("/output/0/volume", -20.2, -10, "TotalMix", now.Add(time.Minute))
	if got = h.list(); len(got) != 2 || got[0].To != -10 || got[0].By != "TotalMix" {
		t.Fatalf("a later change should be its own entry, newest first: %+v", got)
	}
}

func TestHistoryFoldsASnapshotIntoOneEntry(t *testing.T) {
	var h deskHistory
	now := time.Now()
	h.note("/output/0/mute", 0, 1, "RMEdiy", now)
	now = now.Add(time.Minute)
	for i := 0; i < 5000; i++ {
		h.note(fmt.Sprintf("/mix/in/%d/%d/fader", i/50, i%50), -300, 0, "TotalMix", now.Add(time.Duration(i)*time.Millisecond/10))
	}
	got := h.list()
	if len(got) != 2 || got[0].Count != 5000 || got[1].Address != "/output/0/mute" {
		t.Fatalf("got %d entries, first %+v", len(got), got[0])
	}
	h.note("/output/0/mute", 1, 0, "RMEdiy", now.Add(time.Minute))
	if got = h.list(); len(got) != 3 || got[0].Address != "/output/0/mute" {
		t.Fatalf("a change after the snapshot was folded into it: %+v", got[0])
	}
}

func TestHistorySeesBothDirections(t *testing.T) {
	s := testService(config.TotalMixModeGlobal)
	s.recordOSC("/output/0/volume", []interface{}{float32(-20)})
	if n := len(s.history.list()); n != 0 {
		t.Fatalf("a first report is not a change, got %d", n)
	}
	s.reflectWrite("/output/0/volume", []interface{}{float32(-10)})
	s.recordOSC("/output/0/mute", []interface{}{float32(0)})
	s.recordOSC("/output/0/mute", []interface{}{float32(1)})
	got := s.history.list()
	if len(got) != 2 || got[0].By != "TotalMix" || got[1].By != "RMEdiy" {
		t.Fatalf("got %+v", got)
	}
}
