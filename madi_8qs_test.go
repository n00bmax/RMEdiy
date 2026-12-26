package main

import "testing"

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
	s, ok := decodeADI8QS(adi8QSModelID, liveADI8QS())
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
	if _, ok := decodeADI8QS(adi6432ModelID, liveADI8QS()); ok {
		t.Error("a 63h dump must not decode as an ADI-8 QS")
	}
	short := liveADI8QS()
	delete(short, 21)
	if _, ok := decodeADI8QS(adi8QSModelID, short); ok {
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

	s, ok := decodeADI8QS(adi8QSModelID, params)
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
	s, _ := decodeADI8QS(adi8QSModelID, p)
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
	s, _ = decodeADI8QS(adi8QSModelID, p)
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
