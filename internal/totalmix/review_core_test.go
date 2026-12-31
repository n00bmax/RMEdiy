package totalmix

import (
	"math"
	"testing"

	"github.com/n00bmax/RMEdiy/internal/config"
)

// The lowest output is the usual main destination, and it is number 0.
func TestMixAddressWhenTheMainDestinationIsOutputZero(t *testing.T) {
	s := NewTest(config.TotalMixModeGlobal)
	s.applyOSC("/mix/in/2/0/fader", []interface{}{float32(-6)})
	var ch Channel
	for _, c := range s.Channels() {
		if c.Bus == busInput && c.Index == 2 {
			ch = *c
		}
	}
	address, ok := s.mixAddress(ch, "fader")
	if !ok || address != "/mix/in/2/0/fader" {
		t.Errorf("mixAddress = %q %v, want /mix/in/2/0/fader", address, ok)
	}
}

func TestSendsAreBounded(t *testing.T) {
	s := NewTest(config.TotalMixModeGlobal)
	if _, ok := s.applyMixSend("/mix/in/900000/0/fader", -6); ok {
		t.Error("a send from a channel that cannot exist was kept")
	}
}

func TestCueIsTheSoloOfAnOutput(t *testing.T) {
	s := NewTest(config.TotalMixModeGlobal)
	s.applyOSC(cueAddress, []interface{}{float32(2)})
	for _, ch := range s.Channels() {
		if ch.Bus == BusOutput && ch.Solo != (ch.Index == 2) {
			t.Errorf("output %d solo = %v", ch.Index, ch.Solo)
		}
	}
	s.applyOSC(cueAddress, []interface{}{float32(-1)})
	for _, ch := range s.Channels() {
		if ch.Solo {
			t.Errorf("%s %d still soloed after cue ended", ch.Bus, ch.Index)
		}
	}
}

func TestLinearFaderFeedbackIsReadAsLevels(t *testing.T) {
	s := NewTest(config.TotalMixModeGlobal)
	s.TestFeed("/mix/in/3/0/faderlin", []interface{}{dbToFaderLin(-12)})
	s.TestFeed("/output/2/faderlin", []interface{}{dbToFaderLin(-18)})
	if send := s.sends["in/3/0"]; send == nil || math.Abs(float64(send.Level+12)) > 0.1 {
		t.Errorf("the send is %+v, want -12 dB", send)
	}
	if v, ok := s.ValueOf("/output/2/volume"); !ok || math.Abs(float64(v)+18) > 0.1 {
		t.Errorf("the output reads %v, want -18 dB at its volume address", v)
	}
}
