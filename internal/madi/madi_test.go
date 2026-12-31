package madi

import (
	"slices"
	"testing"
)

func madiDev(model, device int, port string) MADIDevice {
	return MADIDevice{ModelID: model, DeviceID: device, PortName: port}
}

// A rescan that could not open the port is not evidence the device is gone.
// Without this, RME's own MIDIRemote holding a port for a minute would drop
// the converter out of the device rail and it would look like a disconnect.
func TestARescanKeepsADeviceWhosePortWasBusy(t *testing.T) {
	before := MADIScan{
		Scanned: []string{"UFX+ Midi Port 3 2"},
		Devices: []MADIDevice{madiDev(0x63, 0, "UFX+ Midi Port 3 2")},
	}
	// The port is busy this time, so it is not in Scanned and nothing replied.
	now := MADIScan{Busy: []string{"UFX+ Midi Port 3 (in use)"}, Detail: "no ports"}

	merged := MergeScan(before, now)
	if len(merged.Devices) != 1 || merged.Devices[0].ModelID != 0x63 {
		t.Fatalf("the device was lost: %+v", merged.Devices)
	}
}

// The other half: a port that really was scanned and stayed silent must be
// allowed to retire the device, or an unplugged converter would be reported
// as present forever.
func TestARescanDropsADeviceWhosePortWasQuiet(t *testing.T) {
	before := MADIScan{
		Scanned: []string{"UFX+ Midi Port 3 2"},
		Devices: []MADIDevice{madiDev(0x63, 0, "UFX+ Midi Port 3 2")},
	}
	now := MADIScan{Scanned: []string{"UFX+ Midi Port 3 2"}, Detail: "nothing answered"}

	merged := MergeScan(before, now)
	if len(merged.Devices) != 0 {
		t.Fatalf("expected no devices, got %+v", merged.Devices)
	}
}

// A device that answers again must not be duplicated by the carry-forward.
func TestARescanDoesNotDuplicateADeviceThatAnsweredAgain(t *testing.T) {
	before := MADIScan{
		Scanned: []string{"UFX+ Midi Port 3 2"},
		Devices: []MADIDevice{madiDev(0x63, 0, "UFX+ Midi Port 3 2")},
	}
	now := MADIScan{
		Scanned: []string{"UFX+ Midi Port 3 2"},
		Devices: []MADIDevice{madiDev(0x63, 0, "UFX+ Midi Port 3 2")},
	}
	merged := MergeScan(before, now)
	if len(merged.Devices) != 1 {
		t.Fatalf("expected exactly 1 device, got %d", len(merged.Devices))
	}
}

// A second converter appearing on a port that was busy for the first one must
// still be reported, alongside the one carried forward.
func TestARescanReportsANewDeviceWhileKeepingABusyOne(t *testing.T) {
	before := MADIScan{
		Scanned: []string{"UFX+ Midi Port 3 2"},
		Devices: []MADIDevice{madiDev(0x63, 0, "UFX+ Midi Port 3 2")},
	}
	now := MADIScan{
		Scanned: []string{"UFX+ Midi Port 4 3"},
		Busy:    []string{"UFX+ Midi Port 3 (in use)"},
		Devices: []MADIDevice{madiDev(0x64, 2, "UFX+ Midi Port 4 3")},
	}
	merged := MergeScan(before, now)
	if len(merged.Devices) != 2 {
		t.Fatalf("expected 2 devices, got %d", len(merged.Devices))
	}
}

// A unit found by the full sweep may answer only its own id. The quick pass has
// to ask it by that id, or it is dropped five minutes later.
func TestTheQuickScanAsksKnownUnitsByTheirOwnID(t *testing.T) {
	asked := map[[2]byte]bool{}
	for _, q := range madiQueries([]MADIDevice{madiDev(0x68, 9, "x")}, false) {
		asked[q] = true
	}
	if !asked[[2]byte{0x68, 9}] {
		t.Error("the unit at id 9 was not asked")
	}
	for model := range madiModels {
		if !asked[[2]byte{model, rmeBroadcastDevice}] {
			t.Errorf("no broadcast to model %#02x", model)
		}
	}
}

// A unit that answered must be quiet in the second round, or it covers the others again.
func TestTheSecondRoundLeavesOutWhoAnswered(t *testing.T) {
	first, again := madiQueries(nil, false), madiAskAgain(map[string]bool{"65/4": true})
	asks := func(list [][2]byte, model byte) bool {
		return slices.ContainsFunc(list, func(q [2]byte) bool { return q[0] == model })
	}
	if !asks(first, 0x41) || asks(again, 0x41) {
		t.Error("the ADI-8 QS answered and is asked again")
	}
	if !asks(again, 0x63) {
		t.Error("the ADI-6432 did not answer and is not asked again")
	}
}
