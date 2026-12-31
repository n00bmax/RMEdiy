package main

import (
	"testing"
	"time"

	"github.com/n00bmax/RMEdiy/internal/madi"
	"github.com/n00bmax/RMEdiy/internal/midiport"
)

// Windows moved the converters' port, and the same unit stood in the list twice
// or was asked on another device's port.
func TestAConverterFollowsItsPortsName(t *testing.T) {
	ins := []midiport.Port{{Number: 2, Name: "Desktop-RTP-midi 2"}, {Number: 3, Name: "UFX+ Midi Port 3 3"}}
	outs := []midiport.Port{{Number: 3, Name: "Desktop-RTP-midi 3"}, {Number: 4, Name: "UFX+ Midi Port 3 4"}}
	if in, out, ok := madi.PortsNow("UFX+ Midi Port 3 2", ins, outs); !ok || in != 3 || out != 4 {
		t.Fatalf("got in %d, out %d, %v", in, out, ok)
	}
	if _, _, ok := madi.PortsNow("UFX+ Midi Port 4 3", ins, outs); ok {
		t.Fatal("a port that is gone was found")
	}
	before := madi.MADIScan{Devices: []madi.MADIDevice{{ModelID: 0x41, DeviceID: 4, PortName: "UFX+ Midi Port 3 2"}}}
	now := madi.MADIScan{Devices: []madi.MADIDevice{{ModelID: 0x41, DeviceID: 4, PortName: "UFX+ Midi Port 3 3"}}, Scanned: []string{"UFX+ Midi Port 3 3"}}
	if got := madi.MergeScan(before, now).Devices; len(got) != 1 {
		t.Fatalf("one unit is listed %d times", len(got))
	}
}

func TestARememberedConverterHasNotAnswered(t *testing.T) {
	d := madi.MADIDevice{ModelID: 0x41, DeviceID: 125, FirstSeen: madi.StartedAt.Add(-time.Hour)}
	if madi.Answering(d, time.Now()) {
		t.Fatal("a converter from an earlier run counts as answering")
	}
}
