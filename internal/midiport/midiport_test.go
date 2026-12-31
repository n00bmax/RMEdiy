package midiport

import (
	"testing"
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
		if got := Normalize(name); got != want {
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
		if got := Shown(name); got != want {
			t.Errorf("shownPortName(%q) = %q, want %q", name, got, want)
		}
	}
}

func TestMatchingOutPortPairsTheSameDevice(t *testing.T) {
	outs := []Port{
		{Number: 0, Name: "Microsoft GS Wavetable Synth 0"},
		{Number: 1, Name: "UFX+ Midi Port 1 1"},
		{Number: 5, Name: "ADI-2 Pro Midi Port 1 5"},
	}
	out, ok := MatchingOut("ADI-2 Pro Midi Port 1 4", outs)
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
	outs := []Port{{Number: 0, Name: "Microsoft GS Wavetable Synth 0"}}
	if out, ok := MatchingOut("ADI-2 Pro Midi Port 1 4", outs); ok {
		t.Fatalf("matched %q, want no match", out.Name)
	}
}

/* Windows invalidates a MIDI handle across sleep and rtmidi only notices on
 * the next write, so the port has to be reopened - and reopened by name,
 * because the index gomidi appends to every name moves when Windows rebuilds
 * the device list, which is exactly what a wake does.
 *
 * Reproduced on the live rig: after a sleep/wake cycle every send failed with
 * "MidiOutWinMM::sendMessage: error preparing sysex header" and kept failing,
 * so the console served the shadow state captured before the machine slept
 * and every write silently went nowhere.
 */
func TestReopeningFindsThePortAtItsNewIndex(t *testing.T) {
	// The same device, four slots earlier, which is what a rebuilt Windows
	// device list looks like.
	names := []string{
		"Microsoft GS Wavetable Synth 0",
		"UFX+ Midi Port 1 1",
		"ADI-2 Pro Midi Port 1 2",
	}
	if at := FindByName("ADI-2 Pro Midi Port 1 6", names); at != 2 {
		t.Fatalf("matchOutPortName = %d, want 2 (the ADI-2 at its new index)", at)
	}
}

func TestReopeningRefusesAnUnrelatedPort(t *testing.T) {
	// The ADI-2 is gone. There must be no positional fallback: a wavetable
	// synth accepts SysEx and discards it, so pairing with one looks exactly
	// like a working port while every write goes nowhere.
	names := []string{"Microsoft GS Wavetable Synth 0", "UFX+ Midi Port 1 1"}
	if at := FindByName("ADI-2 Pro Midi Port 1 6", names); at != -1 {
		t.Fatalf("matchOutPortName = %d, want -1; it picked %q", at, names[at])
	}
	if at := FindByName("", names); at != -1 {
		t.Fatalf("an empty name matched index %d", at)
	}
}
