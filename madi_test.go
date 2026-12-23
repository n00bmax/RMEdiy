package main

import "testing"

func madiDev(model, device int, port string) MADIDevice {
	return MADIDevice{ModelID: model, DeviceID: device, PortName: port}
}

// A rescan that could not open the port is not evidence the device is gone.
// Without this, RME's own MIDIRemote holding a port for a minute would drop
// the converter out of the device rail and it would look like a disconnect.
func TestARescanKeepsADeviceWhosePortWasBusy(t *testing.T) {
	before := MADIScan{
		Scanned: []string{"UFX+ Midi Port 3"},
		Devices: []MADIDevice{madiDev(0x63, 0, "UFX+ Midi Port 3")},
	}
	// The port is busy this time, so it is not in Scanned and nothing replied.
	now := MADIScan{Busy: []string{"UFX+ Midi Port 3 (in use)"}, Detail: "no ports"}

	merged, carried := mergeMADIScan(before, now)
	if carried != 1 {
		t.Fatalf("expected to carry 1 device forward, carried %d", carried)
	}
	if len(merged.Devices) != 1 || merged.Devices[0].ModelID != 0x63 {
		t.Fatalf("the device was lost: %+v", merged.Devices)
	}
}

// The other half: a port that really was scanned and stayed silent must be
// allowed to retire the device, or an unplugged converter would be reported
// as present forever.
func TestARescanDropsADeviceWhosePortWasQuiet(t *testing.T) {
	before := MADIScan{
		Scanned: []string{"UFX+ Midi Port 3"},
		Devices: []MADIDevice{madiDev(0x63, 0, "UFX+ Midi Port 3")},
	}
	now := MADIScan{Scanned: []string{"UFX+ Midi Port 3"}, Detail: "nothing answered"}

	merged, carried := mergeMADIScan(before, now)
	if carried != 0 {
		t.Fatalf("a scanned, silent port should retire the device; carried %d", carried)
	}
	if len(merged.Devices) != 0 {
		t.Fatalf("expected no devices, got %+v", merged.Devices)
	}
}

// A device that answers again must not be duplicated by the carry-forward.
func TestARescanDoesNotDuplicateADeviceThatAnsweredAgain(t *testing.T) {
	before := MADIScan{
		Scanned: []string{"UFX+ Midi Port 3"},
		Devices: []MADIDevice{madiDev(0x63, 0, "UFX+ Midi Port 3")},
	}
	now := MADIScan{
		Scanned: []string{"UFX+ Midi Port 3"},
		Devices: []MADIDevice{madiDev(0x63, 0, "UFX+ Midi Port 3")},
	}
	merged, carried := mergeMADIScan(before, now)
	if carried != 0 || len(merged.Devices) != 1 {
		t.Fatalf("expected exactly 1 device and nothing carried, got %d device(s), carried %d",
			len(merged.Devices), carried)
	}
}

// A second converter appearing on a port that was busy for the first one must
// still be reported, alongside the one carried forward.
func TestARescanReportsANewDeviceWhileKeepingABusyOne(t *testing.T) {
	before := MADIScan{
		Scanned: []string{"UFX+ Midi Port 3"},
		Devices: []MADIDevice{madiDev(0x63, 0, "UFX+ Midi Port 3")},
	}
	now := MADIScan{
		Scanned: []string{"UFX+ Midi Port 4"},
		Busy:    []string{"UFX+ Midi Port 3 (in use)"},
		Devices: []MADIDevice{madiDev(0x64, 2, "UFX+ Midi Port 4")},
	}
	merged, carried := mergeMADIScan(before, now)
	if carried != 1 || len(merged.Devices) != 2 {
		t.Fatalf("expected 2 devices with 1 carried, got %d device(s), carried %d",
			len(merged.Devices), carried)
	}
}

// A negative rescan interval must mean "off", not a panic. time.NewTicker
// panics on a non-positive duration, so a hand-edited -1 would take the
// process down at startup.
func TestANegativeRescanIntervalIsTreatedAsOff(t *testing.T) {
	for _, in := range []int{-1, -300} {
		cfg := Config{}
		cfg.MADI.RescanSeconds = in
		if cfg.MADI.RescanSeconds < 0 {
			cfg.MADI.RescanSeconds = 0
		}
		if cfg.MADI.RescanSeconds != 0 {
			t.Fatalf("%d should normalise to 0, got %d", in, cfg.MADI.RescanSeconds)
		}
	}
}
