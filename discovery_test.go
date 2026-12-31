package main

import (
	"testing"
	"time"

	"github.com/n00bmax/RMEdiy/internal/adi"
	"github.com/n00bmax/RMEdiy/internal/config"
)

func TestNormalizePortNameDropsTheTrailingIndex(t *testing.T) {
	// gomidi appends the port number to every name, and the input and output
	// lists number independently, so the two sides of one device only match
	// once that suffix is gone.
	cases := map[string]string{
		"ADI-2 Pro Midi Port 1 4":        "adi-2 pro midi port 1",
		"ADI-2 Pro Midi Port 1 5":        "adi-2 pro midi port 1",
		"UFX+ Midi Port 1 0":             "ufx+ midi port 1",
		"2- ADI-2 Pro Midi Port 1 7":     "adi-2 pro midi port 1",
		"Microsoft GS Wavetable Synth 0": "microsoft gs wavetable synth",
	}
	for name, want := range cases {
		if got := normalizePortName(name); got != want {
			t.Errorf("normalizePortName(%q) = %q, want %q", name, got, want)
		}
	}
}

func TestShownPortNameDropsOnlyTheListIndex(t *testing.T) {
	for name, want := range map[string]string{
		"UFX+ Midi Port 3 2":      "UFX+ Midi Port 3",
		"UFX+ Midi Port 3":        "UFX+ Midi Port 3",
		"ADI-2 Pro Midi Port 1 4": "ADI-2 Pro Midi Port 1",
		"":                        "",
	} {
		if got := shownPortName(name); got != want {
			t.Errorf("shownPortName(%q) = %q, want %q", name, got, want)
		}
	}
}

func TestMatchingOutPortPairsTheSameDevice(t *testing.T) {
	outs := []MIDIPort{
		{Number: 0, Name: "Microsoft GS Wavetable Synth 0"},
		{Number: 1, Name: "UFX+ Midi Port 1 1"},
		{Number: 5, Name: "ADI-2 Pro Midi Port 1 5"},
	}
	out, ok := matchingOutPort("ADI-2 Pro Midi Port 1 4", outs)
	if !ok {
		t.Fatal("expected the ADI-2 output port to be matched")
	}
	if out.Number != 5 {
		t.Fatalf("matched out port %d (%q), want 5", out.Number, out.Name)
	}
}

// A device with no counterpart must not fall back to an unrelated port: aiming
// SysEx at a software synth is worse than reporting nothing.
func TestMatchingOutPortRefusesAnUnrelatedPort(t *testing.T) {
	outs := []MIDIPort{{Number: 0, Name: "Microsoft GS Wavetable Synth 0"}}
	if out, ok := matchingOutPort("ADI-2 Pro Midi Port 1 4", outs); ok {
		t.Fatalf("matched %q, want no match", out.Name)
	}
}

func TestMatchSignatureIdentifiesTheModel(t *testing.T) {
	cases := map[string]adi.DeviceID{
		"ADI-2 Pro Midi Port 1 4":    adi.Pro,
		"ADI-2 DAC":                  adi.DAC,
		"ADI-2/4 Pro SE Midi Port 1": adi.Pro24,
	}
	for name, want := range cases {
		got, ok := matchSignature(name)
		if !ok {
			t.Errorf("matchSignature(%q) found nothing", name)
			continue
		}
		if got != want {
			t.Errorf("matchSignature(%q) = %#x, want %#x", name, uint8(got), uint8(want))
		}
	}
	if _, ok := matchSignature("UFX+ Midi Port 1 0"); ok {
		t.Error("a Fireface port must not be read as an ADI-2")
	}
}

func TestDeviceIDFromSysExReadsTheReply(t *testing.T) {
	// Payload as the driver delivers it: manufacturer header, device id,
	// command, then data. The framing byte is optional.
	reply := []byte{0x00, 0x20, 0x0d, byte(adi.Pro), 0x01, 0x00}
	id, ok := deviceIDFromSysEx(reply)
	if !ok || id != adi.Pro {
		t.Fatalf("deviceIDFromSysEx = %#x, %v; want %#x, true", uint8(id), ok, uint8(adi.Pro))
	}
	framed := append([]byte{0xF0}, reply...)
	if id, ok := deviceIDFromSysEx(framed); !ok || id != adi.Pro {
		t.Fatalf("framed deviceIDFromSysEx = %#x, %v; want %#x, true", uint8(id), ok, uint8(adi.Pro))
	}
	if _, ok := deviceIDFromSysEx([]byte{0x00, 0x20, 0x0d, 0x42, 0x01}); ok {
		t.Error("an unknown device id must be rejected")
	}
	if _, ok := deviceIDFromSysEx([]byte{0x7e, 0x00, 0x06, 0x02}); ok {
		t.Error("a non-RME manufacturer must be rejected")
	}
}

func TestStatusRequestForTargetsOneDevice(t *testing.T) {
	message := statusRequestFor(adi.Pro24)
	want := []byte{0xF0, 0x00, 0x20, 0x0d, byte(adi.Pro24), 0x03, 0x09, 0xF7}
	if len(message) != len(want) {
		t.Fatalf("statusRequestFor returned % X, want % X", message, want)
	}
	for i := range want {
		if message[i] != want[i] {
			t.Fatalf("statusRequestFor returned % X, want % X", message, want)
		}
	}
}

// After a PC restart the saved numbers led to a network MIDI port.
func TestSavedPortsFollowTheUnitByName(t *testing.T) {
	ins := []MIDIPort{{Number: 3, Name: "UFX+ Midi Port 4 3"}, {Number: 4, Name: "ADI-2 Pro Midi Port 1 4"}, {Number: 5, Name: "Desktop-RTP-midi 5"}}
	outs := []MIDIPort{{Number: 0, Name: "Microsoft GS Wavetable Synth 0"}, {Number: 5, Name: "ADI-2 Pro Midi Port 1 5"}, {Number: 6, Name: "Desktop-RTP-midi 6"}}
	if in, out, moved := movedADIPorts(adi.Pro, 5, 6, ins, outs); !moved || in != 4 || out != 5 {
		t.Fatalf("got in %d, out %d, moved %v", in, out, moved)
	}
	if _, _, moved := movedADIPorts(adi.Pro, 4, 5, ins, outs); moved {
		t.Fatal("ports that lead to the unit were changed")
	}
	// Behind an ordinary interface no port carries the unit's name.
	if in, out, moved := movedADIPorts(adi.DAC, 5, 6, ins, outs); moved || in != 5 || out != 6 {
		t.Fatalf("a saved port was changed without a better one: in %d, out %d", in, out)
	}
}

// Windows moved the converters' port, and the same unit stood in the list twice
// or was asked on another device's port.
func TestAConverterFollowsItsPortsName(t *testing.T) {
	ins := []MIDIPort{{Number: 2, Name: "Desktop-RTP-midi 2"}, {Number: 3, Name: "UFX+ Midi Port 3 3"}}
	outs := []MIDIPort{{Number: 3, Name: "Desktop-RTP-midi 3"}, {Number: 4, Name: "UFX+ Midi Port 3 4"}}
	if in, out, ok := madiPortsNow("UFX+ Midi Port 3 2", ins, outs); !ok || in != 3 || out != 4 {
		t.Fatalf("got in %d, out %d, %v", in, out, ok)
	}
	if _, _, ok := madiPortsNow("UFX+ Midi Port 4 3", ins, outs); ok {
		t.Fatal("a port that is gone was found")
	}
	before := MADIScan{Devices: []MADIDevice{{ModelID: 0x41, DeviceID: 4, PortName: "UFX+ Midi Port 3 2"}}}
	now := MADIScan{Devices: []MADIDevice{{ModelID: 0x41, DeviceID: 4, PortName: "UFX+ Midi Port 3 3"}}, Scanned: []string{"UFX+ Midi Port 3 3"}}
	if got := mergeMADIScan(before, now).Devices; len(got) != 1 {
		t.Fatalf("one unit is listed %d times", len(got))
	}
}

func TestARememberedConverterHasNotAnswered(t *testing.T) {
	d := MADIDevice{ModelID: 0x41, DeviceID: 125, FirstSeen: startedAt.Add(-time.Hour)}
	if madiAnswering(d, time.Now()) {
		t.Fatal("a converter from an earlier run counts as answering")
	}
}

func TestALateADIIsFound(t *testing.T) {
	ins := []MIDIPort{{Number: 4, Name: "ADI-2 Pro Midi Port 1 4"}, {Number: 5, Name: "Desktop-RTP-midi 5"}}
	outs := []MIDIPort{{Number: 5, Name: "ADI-2 Pro Midi Port 1 5"}, {Number: 6, Name: "Desktop-RTP-midi 6"}}
	var none, saved config.Config
	none.ADI.InPort, none.ADI.OutPort = -1, -1
	saved.ADI.ID, saved.ADI.InPort, saved.ADI.OutPort = adi.Pro, 5, 6
	for name, cfg := range map[string]config.Config{"no ADI-2 at the start": none, "saved ports of another device": saved} {
		if id, in, out, ok := lateADI(cfg, ins, outs, name != "no ADI-2 at the start"); !ok || id != adi.Pro || in != 4 || out != 5 {
			t.Errorf("%s: got %#x on in %d, out %d, %v", name, id, in, out, ok)
		}
	}
	saved.ADI.InPort, saved.ADI.OutPort = 4, 5
	if _, _, _, ok := lateADI(saved, ins, outs, true); ok {
		t.Error("the right ports were opened again")
	}
	if _, _, _, ok := lateADI(none, ins[1:], outs[1:], false); ok {
		t.Error("something was found where there is no ADI-2")
	}
}
