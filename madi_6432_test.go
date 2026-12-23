package main

import "testing"

// liveDump is what the ADI-6432 on this rig actually answered, captured from
// GET /api/midi/madi. Using the real reply rather than an invented one means
// the test fails if the decode drifts away from the hardware, not just away
// from my reading of the manual.
//
//	F0 00 20 0D 63 00 30 00 50 01 34 02 34 03 00 04 12 05 0F 06 01 07 04 ...
var liveDump = map[int]int{
	0: 0x50, 1: 0x34, 2: 0x34, 3: 0x00, 4: 0x12,
	5: 0x0F, 6: 0x01, 7: 0x04, 8: 0x00, 9: 0x08, 10: 0, 11: 0, 12: 0,
}

func TestTheLiveADI6432DumpDecodes(t *testing.T) {
	s, ok := decodeADI6432(0x63, liveDump)
	if !ok {
		t.Fatal("the live dump was refused")
	}
	// Hand-decoded from the manual, chapter 17.4.
	// 0x50 = 0101 0000: bit6 optical, bit5 clear so 48k, bit4 set so 64ch.
	checks := []struct {
		name string
		got  any
		want any
	}{
		{"madi input", s.MADIInput, "Optical"},
		{"active input", s.ActiveInput, "Optical"},
		{"madi frame", s.MADIFrame, "48k"},
		{"madi format", s.MADIFormat, "64ch"},
		{"lock keys", s.LockKeys, false},
		{"serial baud", s.SerialBaud, 9600},
		// 0x34 = 0011 0100: bits 6..4 are 011 = 3, bits 1..0 are 00.
		{"clock source", s.ClockSource, "MADI"},
		{"clock range", s.ClockRange, "Single Speed"},
		// info byte 1, also 0x34: lock and sync set, input is 64ch.
		{"redundancy", s.Redundancy, false},
		{"madi lock", s.MADILock, true},
		{"madi sync", s.MADISync, true},
		{"madi in 64ch", s.MADIIn64ch, true},
		{"madi in 96k", s.MADIIn96k, false},
		// info byte 2 is zero: nothing on word clock.
		{"word lock", s.WordLock, false},
		// info byte 3, 0x12 = 0001 0010: MIDI arriving over MADI, remote = MADI.
		{"midi in din", s.MIDIInDIN, false},
		{"midi in madi", s.MIDIInMADI, true},
		{"midi remote", s.MIDIRemote, "MADI"},
	}
	for _, c := range checks {
		if c.got != c.want {
			t.Errorf("%s = %v, want %v", c.name, c.got, c.want)
		}
	}

	// 0x0F on parameter 5 is pairs 1-4, 0x01 on 6 is pair 5, 0x04 on 7 is
	// pair 11, 0x08 on 9 is pair 20. Everything else is silent.
	wantAudio := map[int]bool{0: true, 1: true, 2: true, 3: true, 4: true, 10: true, 19: true}
	if len(s.MADIAudio) != 32 {
		t.Fatalf("madi audio has %d flags, want 32", len(s.MADIAudio))
	}
	for i, got := range s.MADIAudio {
		if got != wantAudio[i] {
			t.Errorf("madi audio pair %d = %v, want %v", i+1, got, wantAudio[i])
		}
	}
	// Nothing is plugged into AES on this rig, and all those bytes were zero.
	for i, got := range s.AESLock {
		if got {
			t.Errorf("aes lock %d is set, but the dump carried no AES bits", i+1)
		}
	}
}

func TestRedundancyNamesTheOtherSocket(t *testing.T) {
	// Manual 17.3: the select button and the override bit are exclusive-or.
	cases := []struct {
		set1, info1 int
		selected    string
		active      string
	}{
		{0x00, 0x00, "BNC", "BNC"},
		{0x40, 0x00, "Optical", "Optical"},
		{0x00, 0x40, "BNC", "Optical"},
		{0x40, 0x40, "Optical", "BNC"},
	}
	for _, c := range cases {
		s, ok := decodeADI6432(0x63, map[int]int{0: c.set1, 1: 0, 2: c.info1, 3: 0, 4: 0})
		if !ok {
			t.Fatal("refused a complete dump")
		}
		if s.MADIInput != c.selected || s.ActiveInput != c.active {
			t.Errorf("set1=%#02x info1=%#02x: selected %q active %q, want %q and %q",
				c.set1, c.info1, s.MADIInput, s.ActiveInput, c.selected, c.active)
		}
	}
}

func TestDecodeRefusesAnotherModelOrAShortDump(t *testing.T) {
	// 0x64 is the ADI-648, whose table is its own.
	if _, ok := decodeADI6432(0x64, liveDump); ok {
		t.Error("an ADI-648 dump was decoded with the 6432's table")
	}
	// Missing info byte 3: everything below it would silently read as zero,
	// which is indistinguishable from a unit with its remote switched off.
	short := map[int]int{0: 0x50, 1: 0x34, 2: 0x34, 3: 0x00}
	if _, ok := decodeADI6432(0x63, short); ok {
		t.Error("a dump missing parameter 4 was accepted")
	}
}

func TestEveryBaudAndClockValueIsNamed(t *testing.T) {
	for raw, want := range map[int]int{0: 9600, 1: 19200, 2: 115200, 3: 38400} {
		s, _ := decodeADI6432(0x63, map[int]int{0: raw, 1: 0, 2: 0, 3: 0, 4: 0})
		if s.SerialBaud != want {
			t.Errorf("baud bits %d = %d, want %d", raw, s.SerialBaud, want)
		}
	}
	// Clock select is three bits but only five values are defined; 5, 6 and 7
	// must not index past the end of the table.
	for raw := 0; raw <= 7; raw++ {
		s, _ := decodeADI6432(0x63, map[int]int{0: 0, 1: raw << 4, 2: 0, 3: 0, 4: 0})
		if s.ClockSource == "" {
			t.Errorf("clock select %d produced an empty source", raw)
		}
	}
}
