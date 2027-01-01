package metercolor

import (
	"strings"
	"testing"
	"time"
)

func TestTheSingleLightsAreKeptOnlyWhileTheyAreFresh(t *testing.T) {
	s := &RGBSyncService{}
	now := time.Now()
	s.state.LastPush = &now
	good := strings.Repeat("00c8dc", 16)
	s.NoteLights(good)
	if got := s.State().Lights; got != good {
		t.Fatalf("the lights are %q", got)
	}
	old := now.Add(-time.Minute)
	s.state.LastPush = &old
	if got := s.State().Lights; got != "" {
		t.Errorf("a silent SignalRGB still has colours: %q", got)
	}
	s.state.LastPush = &now
	for _, bad := range []string{"00c8", "red;};", strings.Repeat("00c8dc", 65)} {
		s.NoteLights(good)
		s.NoteLights(bad)
		if got := s.State().Lights; got != "" {
			t.Errorf("%q counts as colours: %q", bad, got)
		}
	}
}
