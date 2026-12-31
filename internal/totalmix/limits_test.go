package totalmix

import (
	"testing"
	"time"

	"github.com/n00bmax/RMEdiy/internal/config"
	"github.com/n00bmax/RMEdiy/internal/madi"
)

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
	s := NewTest(config.TotalMixModeGlobal)
	if v, ok := s.Status()["main_destination"]; ok {
		t.Errorf("main destination %v reported before TotalMix sent any routing", v)
	}
	s.applyOSC("/mix/in/0/0/fader", []interface{}{float32(-10)})
	if v := s.Status()["main_destination"]; v != 0 {
		t.Errorf("main destination is %v, want 0", v)
	}
}
