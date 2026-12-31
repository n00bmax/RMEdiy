package converters

import (
	"testing"
)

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
	s, ok := DecodeADI6432(0x63, liveDump)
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
		s, ok := DecodeADI6432(0x63, map[int]int{0: c.set1, 1: 0, 2: c.info1, 3: 0, 4: 0})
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
	if _, ok := DecodeADI6432(0x64, liveDump); ok {
		t.Error("an ADI-648 dump was decoded with the 6432's table")
	}
	// Missing info byte 3: everything below it would silently read as zero,
	// which is indistinguishable from a unit with its remote switched off.
	short := map[int]int{0: 0x50, 1: 0x34, 2: 0x34, 3: 0x00}
	if _, ok := DecodeADI6432(0x63, short); ok {
		t.Error("a dump missing parameter 4 was accepted")
	}
}

func TestEveryBaudAndClockValueIsNamed(t *testing.T) {
	for raw, want := range map[int]int{0: 9600, 1: 19200, 2: 115200, 3: 38400} {
		s, _ := DecodeADI6432(0x63, map[int]int{0: raw, 1: 0, 2: 0, 3: 0, 4: 0})
		if s.SerialBaud != want {
			t.Errorf("baud bits %d = %d, want %d", raw, s.SerialBaud, want)
		}
	}
	// Clock select is three bits but only five values are defined; 5, 6 and 7
	// must not index past the end of the table.
	for raw := 0; raw <= 7; raw++ {
		s, _ := DecodeADI6432(0x63, map[int]int{0: 0, 1: raw << 4, 2: 0, 3: 0, 4: 0})
		if s.ClockSource == "" {
			t.Errorf("clock select %d produced an empty source", raw)
		}
	}
}

// The live dump from the rig's ADI-8 QS (model 41h, device 4), read off the
// MADI line. Everything below is checked against it rather than against a
// hand-made fixture, so a wrong bit position shows up as a wrong panel.
func liveADI8QS() map[int]int {
	p := map[int]int{0: 0x30, 17: 0x4c, 18: 0x54, 19: 0x60, 20: 0x60,
		21: 0x01, 22: 0x00, 23: 0x00, 24: 0x00, 25: 0x00, 26: 0x30, 27: 0x00}
	for i := 1; i <= 16; i++ {
		p[i] = 0x10
	}
	for i := 28; i <= 44; i++ {
		p[i] = 0x00
	}
	return p
}

func TestTheLiveADI8QSDumpDecodes(t *testing.T) {
	s, ok := DecodeADI8QS(adi8QSModelID, liveADI8QS())
	if !ok {
		t.Fatal("the live dump did not decode")
	}
	for _, c := range []struct{ name, got, want string }{
		{"output level", s.OutputLevel, "0 dB"},
		{"reference level", s.ReferenceLevel, "0 dB"},
		{"analog input", s.AnalogInput, "Digital input"},
		{"analog output", s.AnalogOutput, "+24 dBu"},
		{"limiter", s.Limiter, "Off"},
		{"clock range", s.ClockRange, "Single Speed"},
		{"digital input", s.DigitalInput, "Option card"},
		{"peak hold", s.PeakHold, "Off"},
	} {
		if c.got != c.want {
			t.Errorf("%s: got %q, want %q", c.name, c.got, c.want)
		}
	}
	if !s.AutoDevice {
		t.Error("Auto-Device should be on: setup 3 bit 6 is set")
	}
	if !s.DelayCompensation {
		t.Error("Delay Compensation should be on: setup 3 bit 5 is set")
	}
	if s.LockKeys {
		t.Error("Lock Keys should be off")
	}
	// The one that matters for a MADI rig: lock says a signal is present,
	// sync says it runs at this unit's rate. This dump has one and not the
	// other, which is a real state and not a decoding slip.
	if !s.OptionLock {
		t.Error("the Option card input should read locked")
	}
	if s.OptionSync {
		t.Error("the Option input should not read synced in this dump")
	}
	if len(s.TrimIn) != 8 || len(s.TrimOut) != 8 {
		t.Fatalf("expected 8 trims each way, got %d in and %d out", len(s.TrimIn), len(s.TrimOut))
	}
	for i, v := range s.TrimIn {
		if v != 0 {
			t.Errorf("input trim %d is %+.1f dB, the dump says 16 which is unity", i+1, v)
		}
	}
	for i, m := range s.MuteOutputs {
		if m {
			t.Errorf("output %d reads muted; the dump has both mute bytes at 0", i+1)
		}
	}
}

// The level code is not linear: 4 dB steps at the bottom, then 2, then 1.
// A single multiply gets the ends right and everything between them wrong.
func TestTheOutputLevelTableMatchesTheManual(t *testing.T) {
	for _, c := range []struct {
		code int
		want string
	}{
		{0, "-inf"}, {1, "-98 dB"}, {13, "-50 dB"}, {14, "-48 dB"},
		{28, "-20 dB"}, {29, "-19 dB"}, {47, "-1 dB"}, {48, "0 dB"},
	} {
		if got := adi8QSLevel(c.code); got != c.want {
			t.Errorf("level code %d: got %q, want %q", c.code, got, c.want)
		}
	}
}

func TestADI8QSTrimIsHalfDBStepsAroundUnity(t *testing.T) {
	for _, c := range []struct {
		code int
		want float64
	}{{4, -6}, {16, 0}, {28, 6}, {18, 1}} {
		if got := adi8QSTrim(c.code); got != c.want {
			t.Errorf("trim code %d: got %+.1f, want %+.1f", c.code, got, c.want)
		}
	}
}

func TestDecodeADI8QSRefusesAnotherModelOrAShortDump(t *testing.T) {
	if _, ok := DecodeADI8QS(adi6432ModelID, liveADI8QS()); ok {
		t.Error("a 63h dump must not decode as an ADI-8 QS")
	}
	short := liveADI8QS()
	delete(short, 21)
	if _, ok := DecodeADI8QS(adi8QSModelID, short); ok {
		t.Error("a dump with no lock/sync byte must be refused, not half reported")
	}
}

// Lock/Sync 3 was decoded as _ for a while, so the panel showed AES 1 and
// pretended the other three ports did not exist. The manual (ch. 19.3) puts
// AES 2, 3 and 4 there, sync above lock in each pair.
func TestTheADI8QSReportsAllFourAESPorts(t *testing.T) {
	params := map[int]int{}
	for i := 0; i <= 44; i++ {
		params[i] = 0
	}
	// AES1 lock only (Lock/Sync 2 bit 0); AES2 locked and synced (bits 5|4);
	// AES3 sync without lock (bit 3); AES4 nothing.
	params[22] = 1 << 0
	params[23] = (1 << 5) | (1 << 4) | (1 << 3)

	s, ok := DecodeADI8QS(adi8QSModelID, params)
	if !ok {
		t.Fatal("decodeADI8QS refused a full parameter map")
	}
	if len(s.AESLock) != 4 || len(s.AESSync) != 4 {
		t.Fatalf("want 4 AES ports, got lock=%d sync=%d", len(s.AESLock), len(s.AESSync))
	}
	wantLock := []bool{true, true, false, false}
	wantSync := []bool{false, true, true, false}
	for i := range wantLock {
		if s.AESLock[i] != wantLock[i] {
			t.Errorf("AES%d lock = %v, want %v", i+1, s.AESLock[i], wantLock[i])
		}
		if s.AESSync[i] != wantSync[i] {
			t.Errorf("AES%d sync = %v, want %v", i+1, s.AESSync[i], wantSync[i])
		}
	}
}

// Setup 4 and the patch sources were read off the wire and thrown away.
func TestADI8QSSetup4AndPatch(t *testing.T) {
	p := liveADI8QS()
	s, _ := DecodeADI8QS(adi8QSModelID, p)
	if s.LimiterDrive != "5 dB" { // 0x60, and the manual's default
		t.Errorf("limiter drive %q, want 5 dB", s.LimiterDrive)
	}
	if s.GRAuto || s.OutputDim || s.DirectLevel || s.TrimEnabled || s.LevelEnabled {
		t.Errorf("0x60 sets only the limiter drive, got %+v", s)
	}
	if s.Patch != nil {
		t.Errorf("an all-zero patch was reported as a routing: %v", s.Patch)
	}

	p[20], p[27] = 0x1f, 0x40
	p[32], p[39] = 11, 4 // MADI 33-40 from Analog, Analog from MADI 33-40
	s, _ = DecodeADI8QS(adi8QSModelID, p)
	if !s.GRAuto || !s.OutputDim || !s.DirectLevel || !s.TrimEnabled || !s.LevelEnabled || s.LimiterDrive != "1.5 dB" {
		t.Errorf("0x1f decoded as %+v", s)
	}
	if s.DigitalToDigital != "Effects" {
		t.Errorf("digital to digital %q, want Effects", s.DigitalToDigital)
	}
	if len(s.Patch) != 12 || s.Patch[4] != (MADI8QSPatch{"MADI 33-40", "Analog"}) ||
		s.Patch[11] != (MADI8QSPatch{"Analog", "MADI 33-40"}) {
		t.Errorf("patch decoded as %v", s.Patch)
	}
}

func TestPhonesSourceTable(t *testing.T) {
	for i, want := range map[int]string{0: "Playback 1/2", 9: "Mic 8", 15: "Mic 1-8 S", 27: "ADAT 7/8", 36: "AES 1/2", 48: "MADI 1/2", 88: "MADI 33", 135: "MADI 63/64"} {
		if octaMicPhones[i] != want {
			t.Errorf("source %d is %q, want %q", i, octaMicPhones[i], want)
		}
	}
	if len(octaMicPhones) != 136 {
		t.Errorf("%d sources", len(octaMicPhones))
	}
}
