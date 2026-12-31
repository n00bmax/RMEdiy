package madi

import "testing"

// The frame is from chapter 19.2 of the ADI-8 QS manual, and the all-2 reply
// is what the live unit sends with no signal on any channel - which is why 2
// is the floor rather than 0.
func TestTheLevelReplyIsEightInputsAndEightOutputs(t *testing.T) {
	msg := []byte{0xF0, 0x00, 0x20, 0x0D, 0x41, 0x04, 0x31,
		0x02, 0x10, 0x20, 0x30, 0x40, 0x50, 0x60, 0x7F,
		0x02, 0x02, 0x02, 0x02, 0x02, 0x02, 0x02, 0x02, 0xF7}
	model, device, l, ok := parseMADILevels(msg)
	ad, da := l.RawAD, l.RawDA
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
	_, _, l1, ok1 := parseMADILevels(framed)
	_, _, l2, ok2 := parseMADILevels(framed[1:])
	ad1, da1, ad2, da2 := l1.RawAD, l1.RawDA, l2.RawAD, l2.RawDA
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
	if _, _, _, ok := parseMADILevels(status); ok {
		t.Fatal("a 30h value response was decoded as a level reply")
	}
}

// Monotonic across the eight steps, or a louder signal can read quieter.
func TestTheLevelStepsOnlyRise(t *testing.T) {
	prev := madiLevelDB(0)
	for b := 1; b <= 7; b++ {
		got := madiLevelDB(b)
		if got < prev {
			t.Fatalf("step %d = %.1f dB is below step %d = %.1f", b, got, b-1, prev)
		}
		prev = got
	}
}

// The block mapping comes from three chapters of the manual, and the live
// rig agrees with it: the unit answering at SysEx device 4 is panel ID 5 and
// its audio arrives on the desk's MADI 33/34.
func TestTheChannelBlockFollowsTheDeviceNibble(t *testing.T) {
	for _, c := range []struct {
		device, panel, first, last int
	}{
		{0, 1, 1, 8},
		{3, 4, 25, 32},
		{4, 5, 33, 40},
		{6, 7, 49, 56},
		{7, 8, 57, 64},
	} {
		first, last, ok := MADIChannelBlock(0x41, c.device)
		if !ok {
			t.Fatalf("device %d: no block", c.device)
		}
		if first != c.first || last != c.last {
			t.Errorf("device %d: channels %d-%d, want %d-%d",
				c.device, first, last, c.first, c.last)
		}
		if got := MADIPanelID(c.device); got != c.panel {
			t.Errorf("device %d: panel ID %d, want %d - the nibble is zero based",
				c.device, got, c.panel)
		}
	}
	// The bank is the high nibble: 25h is bank 2, device 5.
	if MADIBank(0x25) != 2 || MADIPanelID(0x25) != 6 {
		t.Errorf("0x25 read as bank %d, panel ID %d, want bank 2 and panel ID 6",
			MADIBank(0x25), MADIPanelID(0x25))
	}
	// The ADI-6432 fills the stream rather than taking a block of it.
	if _, _, ok := MADIChannelBlock(0x63, 0); ok {
		t.Error("the ADI-6432 was given an eight channel block")
	}
}

// The level byte is two three-bit fields, not a 0..127 level. Reading it as
// a linear value made the live unit's 1 and 2 - which are the -60..-30 and
// -30..-12 bands - look like silence just above a floor of zero.
func TestTheLevelByteIsTwoThreeBitFields(t *testing.T) {
	for _, c := range []struct {
		b  int
		db float64
	}{
		{0, madiLevelSilent}, {1, -60}, {2, -30}, {3, -12},
		{4, -6}, {5, -3}, {6, -1}, {7, 0},
	} {
		if got := madiLevelDB(c.b); got != c.db {
			t.Errorf("level step %d = %.1f dB, want %.1f", c.b, got, c.db)
		}
	}
	// Gain reduction sits in bits 3-5 and must not disturb the level.
	withGR := 0x03 | (4 << 3) // level step 3, GR step 4
	if got := madiLevelDB(withGR); got != -12 {
		t.Errorf("level with gain reduction set = %.1f, want -12", got)
	}
	if got := madiLevelGR(withGR); got != 6 {
		t.Errorf("gain reduction = %.1f dB, want 6", got)
	}
	if madiLevelGR(0x07) != 0 {
		t.Error("a level of 7 with no gain reduction reported some")
	}
	if !madiLevelOver(0x07) || madiLevelOver(0x06) {
		t.Error("over is step 7 and nothing else")
	}
}
