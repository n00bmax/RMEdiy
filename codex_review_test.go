package main

import (
	"testing"
	"time"

	"github.com/n00bmax/RMEdiy/internal/config"
	"github.com/n00bmax/RMEdiy/internal/madi"
	"github.com/n00bmax/RMEdiy/internal/totalmix"
)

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
	s := totalmix.NewTest(config.TotalMixModeGlobal)
	s.TestOnline(true)
	for _, m := range []struct {
		address string
		v       float32
	}{{"/level/out/0", -20}, {"/level/out/1", -30}, {"/controlroom/mainout", 0}, {"/output/0/stereo", 0}} {
		s.TestFeed(m.address, []interface{}{m.v})
	}
	if p := s.MonitorPair(); p.Left == nil || p.Right != nil || p.Stereo == nil || *p.Stereo {
		t.Errorf("left %v, right %v, want only a left", p.Left, p.Right)
	}
	s.TestFeed("/output/0/stereo", []interface{}{float32(1)})
	if p := s.MonitorPair(); p.Right == nil || p.Stereo == nil || !*p.Stereo {
		t.Error("a stereo main has no right meter")
	}
}
