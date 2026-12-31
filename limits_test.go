package main

import (
	"testing"
	"time"

	"github.com/n00bmax/RMEdiy/internal/adi"
	"github.com/n00bmax/RMEdiy/internal/config"
	"github.com/n00bmax/RMEdiy/internal/madi"
)

func withLimits(t *testing.T, l config.LimitConfig) {
	before := config.Current()
	next := before
	next.Limits = l
	config.Set(next)
	t.Cleanup(func() { config.Set(before) })
}

func TestVolumeLimitHoldsOutputsOnly(t *testing.T) {
	withLimits(t, config.LimitConfig{Enabled: true, OutputsDB: -10, ADIDB: -20})
	for _, c := range []struct {
		address string
		in      interface{}
		want    interface{}
	}{
		{"/output/0/volume", float32(0), float32(-10)},
		{"/output/0/volume", int32(3), float32(-10)},
		{"/output/0/volume", float32(-30), float32(-30)},
		{"/output/0/mute", int32(1), int32(1)},
		{"/mix/in/0/0/fader", float32(0), float32(0)},
		{"/input/0/gain", float32(20), float32(20)},
	} {
		if got := limitOSC(c.address, []interface{}{c.in})[0]; got != c.want {
			t.Errorf("%s %v went out as %v, want %v", c.address, c.in, got, c.want)
		}
	}
	lin := limitOSC("/output/0/faderlin", []interface{}{float32(1)})[0].(float32)
	if db := faderLinToDB(lin); db > -9.9 || db < -10.1 {
		t.Errorf("a linear fader went out at %.1f dB with a limit of -10", db)
	}
	if got := adi.Limit(3, 12, 0); got != -200 {
		t.Errorf("ADI-2 volume went out as %d, want -200", got)
	}
	if got := adi.Limit(3, 12, -400); got != -400 {
		t.Errorf("a quieter ADI-2 volume was changed to %d", got)
	}
	if got := adi.Limit(3, 15, 1); got != 1 {
		t.Errorf("ADI-2 mute was changed to %d", got)
	}
}

func TestVolumeLimitIsOffByDefault(t *testing.T) {
	withLimits(t, config.LimitConfig{})
	if got := limitOSC("/output/0/volume", []interface{}{float32(6)})[0]; got != float32(6) {
		t.Errorf("no limit is set and 6 dB went out as %v", got)
	}
	if got := adi.Limit(3, 12, 60); got != 60 {
		t.Errorf("no limit is set and the ADI-2 volume went out as %d", got)
	}
}

func TestAConverterThatStopsAnsweringIsNotOnline(t *testing.T) {
	d := madi.MADIDevice{ModelID: 0x41, DeviceID: 126, FirstSeen: time.Now()}
	now := time.Now()
	if !madi.Answering(d, now) {
		t.Error("a converter the scan has just found counts as silent")
	}
	madi.NoteReply(d.UnitKey(), now)
	if !madi.Answering(d, now.Add(35*time.Second)) {
		t.Error("a scan that holds the port makes the converter look silent")
	}
	if madi.Answering(d, now.Add(time.Minute)) {
		t.Error("a converter silent for a minute still counts as online")
	}
}

func TestMainDestinationIsReportedOnceKnown(t *testing.T) {
	s := testService(config.TotalMixModeGlobal)
	if v, ok := s.Status()["main_destination"]; ok {
		t.Errorf("main destination %v reported before TotalMix sent any routing", v)
	}
	s.applyOSC("/mix/in/0/0/fader", []interface{}{float32(-10)})
	if v := s.Status()["main_destination"]; v != 0 {
		t.Errorf("main destination is %v, want 0", v)
	}
}
