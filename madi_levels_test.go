package main

import "testing"

// The frame is from chapter 19.2 of the ADI-8 QS manual, and the all-2 reply
// is what the live unit sends with no signal on any channel - which is why 2
// is the floor rather than 0.
func TestTheLevelReplyIsEightInputsAndEightOutputs(t *testing.T) {
	msg := []byte{0xF0, 0x00, 0x20, 0x0D, 0x41, 0x04, 0x31,
		0x02, 0x10, 0x20, 0x30, 0x40, 0x50, 0x60, 0x7F,
		0x02, 0x02, 0x02, 0x02, 0x02, 0x02, 0x02, 0x02, 0xF7}
	model, device, ad, da, ok := parseMADILevels(msg)
	if !ok {
		t.Fatal("a documented level reply was not recognised")
	}
	if model != 0x41 || device != 0x04 {
		t.Fatalf("model/device = %#x/%#x, want 0x41/0x4", model, device)
	}
	if len(ad) != 8 || len(da) != 8 {
		t.Fatalf("got %d AD and %d DA channels, want 8 and 8", len(ad), len(da))
	}
	if ad[7] != 0x7F {
		t.Errorf("AD 8 = %d, want 127 - the channel bytes are out of order", ad[7])
	}
	for i, v := range da {
		if v != 2 {
			t.Errorf("DA %d = %d, want 2 - the DA block starts at the wrong offset", i+1, v)
		}
	}
}

// The driver may or may not hand over the F0, the same ambiguity
// parseMADIReply deals with. Both have to decode to the same thing, or the
// meters work on one machine and not another.
func TestTheLevelReplyDecodesWithAndWithoutTheFramingByte(t *testing.T) {
	framed := []byte{0xF0, 0x00, 0x20, 0x0D, 0x41, 0x04, 0x31,
		0x05, 0x06, 0x07, 0x08, 0x09, 0x0A, 0x0B, 0x0C,
		0x0D, 0x0E, 0x0F, 0x10, 0x11, 0x12, 0x13, 0x14, 0xF7}
	_, _, ad1, da1, ok1 := parseMADILevels(framed)
	_, _, ad2, da2, ok2 := parseMADILevels(framed[1:])
	if !ok1 || !ok2 {
		t.Fatalf("framed=%v unframed=%v, want both", ok1, ok2)
	}
	for i := range ad1 {
		if ad1[i] != ad2[i] || da1[i] != da2[i] {
			t.Fatalf("channel %d differs: framed %d/%d, unframed %d/%d",
				i, ad1[i], da1[i], ad2[i], da2[i])
		}
	}
}

func TestALevelRequestIsNotReadAsALevelReply(t *testing.T) {
	// 10h is the status request and 30h its answer; only 31h is a level
	// reply. Reading a status dump as levels would fill the meters with
	// parameter values, which look like plausible levels.
	status := []byte{0xF0, 0x00, 0x20, 0x0D, 0x41, 0x04, 0x30,
		0x00, 0x50, 0x01, 0x34, 0x02, 0x34, 0x03, 0x00,
		0x04, 0x12, 0x05, 0x00, 0x06, 0x00, 0x07, 0x00, 0xF7}
	if _, _, _, _, ok := parseMADILevels(status); ok {
		t.Fatal("a 30h value response was decoded as a level reply")
	}
}

func TestTheLevelFloorIsSilenceAndTheTopIsFullScale(t *testing.T) {
	if got := madiLevelDB(2); got != madiLevelFloorDB {
		t.Errorf("byte 2 = %.1f dB, want the floor %.1f", got, madiLevelFloorDB)
	}
	if got := madiLevelDB(0); got != madiLevelFloorDB {
		t.Errorf("byte 0 = %.1f dB, want the floor %.1f", got, madiLevelFloorDB)
	}
	if got := madiLevelDB(127); got != 0 {
		t.Errorf("byte 127 = %.1f dB, want 0 dBFS", got)
	}
	// Monotonic, or a louder signal can read quieter.
	prev := madiLevelDB(2)
	for b := 3; b <= 127; b++ {
		got := madiLevelDB(b)
		if got < prev {
			t.Fatalf("byte %d = %.2f dB is below byte %d = %.2f", b, got, b-1, prev)
		}
		prev = got
	}
}
