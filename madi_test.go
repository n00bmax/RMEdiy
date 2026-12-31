package main

import (
	"os"
	"testing"

	"github.com/n00bmax/RMEdiy/internal/config"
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

	merged := mergeMADIScan(before, now)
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

	merged := mergeMADIScan(before, now)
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
	merged := mergeMADIScan(before, now)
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
	merged := mergeMADIScan(before, now)
	if len(merged.Devices) != 2 {
		t.Fatalf("expected 2 devices, got %d", len(merged.Devices))
	}
}

// -1 turns the repeat off, and has to survive being saved and read again: it was
// stored as 0, which the next start read as "not set" and made 300.
func TestTurningTheRescanOffSurvivesASave(t *testing.T) {
	dir, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	old, oldADI := config.Current(), adiAvailable.Load()
	defer func() {
		_ = os.Chdir(dir)
		config.Mu.Lock()
		config.Running = old
		config.Mu.Unlock()
		adiAvailable.Store(oldADI)
	}()
	if err := os.Chdir(t.TempDir()); err != nil {
		t.Fatal(err)
	}
	text := "device:\n  id: 114\n  midi_port_in: 0\n  midi_port_out: 0\nmadi:\n  rescan_seconds: -1\n  level_interval_ms: -1\n"
	if err := os.WriteFile("config.yaml", []byte(text), 0o600); err != nil {
		t.Fatal(err)
	}
	for start := 1; start <= 2; start++ {
		config.Mu.Lock()
		config.Running = config.Config{}
		config.Mu.Unlock()
		if err := startConfig(); err != nil {
			t.Fatal(err)
		}
		m := config.Current().MADI
		if m.RescanSeconds >= 0 || m.LevelIntervalMS >= 0 {
			t.Fatalf("start %d: rescan %d, levels %d", start, m.RescanSeconds, m.LevelIntervalMS)
		}
		if err := config.Save("config.yaml", config.Current()); err != nil {
			t.Fatal(err)
		}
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
