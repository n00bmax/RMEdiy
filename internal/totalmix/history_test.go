package totalmix

import (
	"testing"

	"github.com/n00bmax/RMEdiy/internal/config"
)

func TestHistorySeesBothDirections(t *testing.T) {
	s := NewTest(config.TotalMixModeGlobal)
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

func TestATrimIsOursAlsoWhenItsReportIsFirst(t *testing.T) {
	s := NewTest(config.TotalMixModeGlobal)
	s.recordOSC("/mix/pb/2/0/fader", []interface{}{float32(-20)})
	s.recordOSC("/mix/pb/2/0/fader", []interface{}{float32(-17)})
	s.KeepTrimmed("pb", 2, map[int]float32{0: -17})
	if got := s.history.list(); len(got) != 1 || got[0].By != "RMEdiy" {
		t.Fatalf("got %+v", got)
	}
}
