package main

import (
	"testing"
	"time"

	"github.com/n00bmax/RMEdiy/internal/tmremote"
)

func TestRemoteRMSByBus(t *testing.T) {
	s := NewTotalMixService(TotalMixConfig{Mode: TotalMixModeGlobal, RMSPort: 7009, ChannelBase: 1, InputCount: 1, PlaybackCount: 1, OutputCount: 2})
	s.online = true
	s.device = "Fireface UFX+ (1)"
	s.rms = rmsFeed{at: time.Now(), device: s.device, rows: tmremote.Rows{
		{{RMS: -40}}, {{RMS: -30}}, {{RMS: -22}, {RMS: -24, Peak: -12}, {RMS: -15}},
	}}
	got := s.rmsSnapshot()
	if len(got) != 4 || got["in/0"][0] != -40 || got["pb/0"][0] != -30 || got["out/0"][0] != -22 || got["out/1"][1] != -12 {
		t.Fatalf("unexpected RMS mapping or extra padding slots: %v", got)
	}
	if len(s.Meters()) != 0 || len(s.Holds()) != 0 {
		t.Fatal("Remote data overwrote OSC")
	}
	s.device = "Fireface UFX+ (2)"
	if len(s.rmsSnapshot()) != 0 {
		t.Fatal("stale device readings")
	}
	s.device = s.rms.device
	s.online = false
	if len(s.rmsSnapshot()) != 0 {
		t.Fatal("offline readings")
	}
	s.online = true
	s.rms.at = time.Now().Add(-2 * tmremote.Stale)
	if len(s.rmsSnapshot()) != 0 || s.rmsStatus()["live"] != false {
		t.Fatal("expired readings")
	}
}

func TestRemoteRMSIsOptInAndLocal(t *testing.T) {
	for _, cfg := range []TotalMixConfig{
		{Mode: TotalMixModeGlobal},
		{Mode: TotalMixModeClassic, RMSPort: 7009},
		{Mode: TotalMixModeGlobal, RMSPort: 7009, Host: "192.0.2.1"},
	} {
		s := NewTotalMixService(cfg)
		s.startRMSFeed()
		s.Stop()
		if (s.rmsStatus()["error"] != "") != (cfg.RMSPort != 0) {
			t.Errorf("unexpected remote state for %+v", cfg)
		}
	}
}
