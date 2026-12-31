package main

import (
	"math"
	"testing"
	"time"

	"github.com/n00bmax/RMEdiy/internal/config"
	"github.com/n00bmax/RMEdiy/internal/madi"
)

// RME's table gives the curve; its ends and the corner at -6 dB are fixed points.
func TestLinearFadersFollowRMEsCurve(t *testing.T) {
	for _, db := range []float32{6, 0, -6, -20, -60} {
		if got := faderLinToDB(dbToFaderLin(db)); math.Abs(float64(got-db)) > 0.1 {
			t.Errorf("%.1f dB came back as %.2f", db, got)
		}
	}
	if got := faderLinToDB(0); got != totalMixOffDB {
		t.Errorf("a closed linear fader reads %.1f dB", got)
	}
}

func TestLinearFaderFeedbackIsReadAsLevels(t *testing.T) {
	s := testService(config.TotalMixModeGlobal)
	s.recordOSC("/mix/in/3/0/faderlin", []interface{}{dbToFaderLin(-12)})
	s.recordOSC("/output/2/faderlin", []interface{}{dbToFaderLin(-18)})
	if send := s.sends["in/3/0"]; send == nil || math.Abs(float64(send.Level+12)) > 0.1 {
		t.Errorf("the send is %+v, want -12 dB", send)
	}
	if v, ok := mirroredNumber(s.controls["/output/2/volume"]); !ok || math.Abs(float64(v)+18) > 0.1 {
		t.Errorf("the output reads %v, want -18 dB at its volume address", v)
	}
}

// Two converters of one model with one id, each on its own MADI line.
func TestEqualUnitsOnTwoPortsStayApart(t *testing.T) {
	qs := func(port string) madi.MADIDevice { return madi.MADIDevice{ModelID: 0x41, DeviceID: 4, PortName: port} }
	both := []madi.MADIDevice{qs("UFX+ Midi Port 3 2"), qs("UFX+ Midi Port 4 3")}
	scan := madi.MergeScan(madi.MADIScan{}, madi.MADIScan{Devices: both, Scanned: []string{both[0].PortName, both[1].PortName}})
	a, b := scan.Devices[0], scan.Devices[1]
	if a.UnitKey() != "65/4" || b.UnitKey() == a.UnitKey() {
		t.Fatalf("the units are %q and %q", a.UnitKey(), b.UnitKey())
	}
	now := time.Now()
	madi.NoteReply(a.UnitKey(), now)
	madi.NoteReply(b.UnitKey(), now.Add(-time.Hour))
	if !madi.Answering(a, now) || madi.Answering(b, now) {
		t.Error("one unit's answer counted for the other")
	}
	// The one whose port was busy is kept, though its twin did answer.
	kept := madi.MergeScan(scan, madi.MADIScan{Devices: both[:1], Scanned: []string{both[0].PortName}})
	if len(kept.Devices) != 2 {
		t.Errorf("%d units left, want both", len(kept.Devices))
	}
}

// The second of two equal units keeps its key when the first is unplugged, so its
// dashboards and meters do not turn into the first one's.
func TestAnEqualConverterKeepsItsKey(t *testing.T) {
	first := madi.MADIDevice{ModelID: 0x41, DeviceID: 6, PortName: "UFX+ Midi Port 3 2"}
	second := madi.MADIDevice{ModelID: 0x41, DeviceID: 6, PortName: "UFX+ Midi Port 4 3"}
	ports := []string{first.PortName, second.PortName}
	scan := madi.MergeScan(madi.MADIScan{}, madi.MADIScan{Devices: []madi.MADIDevice{first, second}, Scanned: ports})
	short, long := scan.Devices[0].Key, scan.Devices[1].Key
	alone := madi.MergeScan(scan, madi.MADIScan{Devices: []madi.MADIDevice{second}, Scanned: ports})
	if len(alone.Devices) != 1 || alone.Devices[0].Key != long {
		t.Errorf("alone it is %+v, want key %s", alone.Devices, long)
	}
	back := madi.MergeScan(alone, madi.MADIScan{Devices: []madi.MADIDevice{second, first}, Scanned: ports})
	if len(back.Devices) != 2 || back.Devices[0].Key != short || back.Devices[1].Key != long {
		t.Errorf("after both came back: %+v", back.Devices)
	}
}

func TestAMonoMainHasNoRightMeter(t *testing.T) {
	s := testService(config.TotalMixModeGlobal)
	s.online = true
	for _, m := range []struct {
		address string
		v       float32
	}{{"/level/out/0", -20}, {"/level/out/1", -30}, {"/controlroom/mainout", 0}, {"/output/0/stereo", 0}} {
		s.recordOSC(m.address, []interface{}{m.v})
	}
	if p := s.monitorPair(); p.Left == nil || p.Right != nil || p.Stereo == nil || *p.Stereo {
		t.Errorf("left %v, right %v, want only a left", p.Left, p.Right)
	}
	s.recordOSC("/output/0/stereo", []interface{}{float32(1)})
	if p := s.monitorPair(); p.Right == nil || p.Stereo == nil || !*p.Stereo {
		t.Error("a stereo main has no right meter")
	}
}
