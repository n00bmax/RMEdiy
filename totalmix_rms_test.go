package main

import (
	"testing"
	"time"

	"github.com/n00bmax/RMEdiy/internal/config"
	"github.com/n00bmax/RMEdiy/internal/tmremote"
)

func TestRemoteRMSByBus(t *testing.T) {
	s := NewTotalMixService(config.TotalMixConfig{Mode: config.TotalMixModeGlobal, RMSPort: 7009, ChannelBase: 1, InputCount: 1, PlaybackCount: 1, OutputCount: 2})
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
	for _, cfg := range []config.TotalMixConfig{
		{Mode: config.TotalMixModeGlobal},
		{Mode: config.TotalMixModeClassic, RMSPort: 7009},
		{Mode: config.TotalMixModeGlobal, RMSPort: 7009, Host: "192.0.2.1"},
	} {
		s := NewTotalMixService(cfg)
		s.startRMSFeed()
		s.Stop()
		if (s.rmsStatus()["error"] != "") != (cfg.RMSPort != 0) {
			t.Errorf("unexpected remote state for %+v", cfg)
		}
	}
}

func TestHiddenSendsAreThoseOSCDoesNotHave(t *testing.T) {
	s := NewTotalMixService(config.TotalMixConfig{Mode: config.TotalMixModeGlobal, RMSPort: 7009, Enabled: true})
	if _, err := s.hiddenSends(); err == nil {
		t.Error("compared before anything was read")
	}
	s.device = "UFX"
	s.keepRemoteState("UFX", tmremote.State{
		Slots:   map[string][]string{"snapshot": {"Mix 1", "Movie"}, "eq": {"EQ Preset 1"}},
		Names:   [3]map[int]string{{}, {28: "Synth"}, {}},
		Sends:   []tmremote.Send{{Row: 1, Source: 28, Destination: 28, DB: 0}, {Row: 1, Source: 2, Destination: 6, DB: -3}, {Row: 0, Source: 26, Destination: 0, DB: -1}},
		Volumes: map[int]float32{28: -4},
	})
	if _, err := s.hiddenSends(); err == nil {
		t.Error("everything counted as hidden while OSC had sent no routing")
	}
	s.recordOSC("/mix/pb/2/0/fader", []interface{}{float32(-300)})
	s.applyOSC("/mix/pb/2/0/fader", []interface{}{float32(-300)})
	got, err := s.hiddenSends()
	if err != nil || len(got) != 2 || got[0].Name != "Input 27" || got[0].Volume != nil || got[1].Name != "Synth" || *got[1].Volume != -4 {
		t.Errorf("hidden %+v, %v", got, err)
	}
	if names := s.slotNames(); names["snapshot"][0] != "" || names["snapshot"][1] != "Movie" || len(names) != 1 {
		t.Errorf("slot names %q", names)
	}
	if s.slotList("snapshot") != "2 Movie" || s.slotNamed("snapshot", 2) != "2 (Movie)" || s.slotNamed("eq", 1) != "1" {
		t.Error("the names read wrong in words")
	}
	s.device = "Another"
	if names := s.slotNames(); len(names) != 0 {
		t.Error("another interface got this one's names")
	}
}
