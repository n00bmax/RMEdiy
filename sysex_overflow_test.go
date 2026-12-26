package main

import (
	"testing"

	"gitlab.com/gomidi/midi/v2/drivers"
)

// gomidi copies SysEx into a fixed buffer, and the release in use has no
// bounds check: a message longer than the buffer, or one whose F7 never
// arrives, wrote past the end and panicked on the MIDI callback thread,
// where nothing can recover. Raising the buffer from 512 to 8 KiB only
// postponed it - the live server died again with "index out of range
// [8192] with length 8192". go.mod points at a patched copy in
// third_party/ that drops such a message instead.
func TestAnOversizedSysExDoesNotKillTheReader(t *testing.T) {
	var got [][]byte
	rd := drivers.NewReader(drivers.ListenConfig{SysEx: true, SysExBufferSize: 16},
		func(b []byte, _ int32) { got = append(got, append([]byte(nil), b...)) })

	big := []byte{0xF0}
	for i := 0; i < 40; i++ {
		big = append(big, 0x01)
	}
	big = append(big, 0xF7)
	// Split the way the Windows driver delivers a long dump, in chunks.
	rd.EachMessage(big[:10], 0)
	rd.EachMessage(big[10:30], 0)
	rd.EachMessage(big[30:], 0)

	// An F0 whose F7 never comes, fed for longer than any buffer.
	rd.EachMessage([]byte{0xF0}, 0)
	for i := 0; i < 50; i++ {
		rd.EachMessage([]byte{0x02, 0x03, 0x04, 0x05}, 0)
	}

	// And the reader still works afterwards.
	rd.EachMessage([]byte{0xF0, 0x00, 0x20, 0x0D, 0xF7}, 0)
	rd.EachMessage([]byte{0x90, 0x40, 0x7F}, 0)

	if rd.SysExOverflows < 2 {
		t.Errorf("counted %d overflows, want at least 2", rd.SysExOverflows)
	}
	var sysex, note bool
	for _, m := range got {
		if len(m) == 5 && m[0] == 0xF0 && m[4] == 0xF7 {
			sysex = true
		}
		if len(m) == 3 && m[0] == 0x90 {
			note = true
		}
		if len(m) > 16 {
			t.Errorf("a %d-byte message got through a 16-byte buffer", len(m))
		}
	}
	if !sysex || !note {
		t.Errorf("after an overflow the reader delivered sysex=%v note=%v, want both", sysex, note)
	}
}
