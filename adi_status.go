package main

import (
	"github.com/n00bmax/RMEdiy/internal/hub"
	"reflect"
	"slices"
	"sync"
	"time"

	"github.com/n00bmax/RMEdiy/internal/adi"
)

/* The ADI-2's once-per-second status message.
 *
 * Parameter dumps say what the unit is set to. This says what is happening at
 * its sockets: a clock source of "SPDIF" is a setting whether or not anything
 * is plugged into the SPDIF input.
 *
 * Layout, from static/MIDITable_ADI-2_261030.ods, sheet "Status", with the F0
 * stripped by the driver so byte 1 of the table is msg[0]:
 *
 *   msg[0..4]   00 20 0D <device id> 07
 *   msg[5]      bit 1..0 active output (on a Pro, of channel 1/2)
 *               bit 3..2 device revision; 1 on an ADI-2/4 is the EX
 *               bit 5..4 active line output
 *               bit 6    Phones 3/4 active
 *   msg[6..9]   IOStatus1, four 7-bit bytes making a 28-bit word
 *   msg[10..13] IOStatus2, likewise
 *   msg[14]     bit 2..0 device mode, bit 3 balanced mode,
 *               bit 6..4 DSD decode on outputs
 *   msg[15]     bit 3..0 protocol revision, bit 4 8-channel mode
 *   msg[16]     DAC mode sample rate, 4-pole/penta plug
 *   msg[17]     bit test, bit 3 DC on line, bit 4 DC on phones
 *
 * The table does not give the byte order of the two words. It is low byte
 * first, measured on an ADI-2 Pro: read that way the word agrees with every
 * setting of the unit (optical, 48 kHz, 24 bit), and the other way it
 * reports an over-current on both headphone outputs.
 *
 * The values of "active output" and "active line output" are not in the
 * table. An active output of 1 was seen on a Pro while RME's ADI-2 Remote
 * showed the line output on and Phones 1/2 off. The others are not named.
 */

type ADIStatus struct {
	Seen         bool      `json:"seen"`
	At           time.Time `json:"at"`
	Count        int       `json:"count"`
	ActiveOutput int       `json:"active_output"`
	Revision     int       `json:"revision"`
	LineOutput   int       `json:"line_output"`
	Phones34     bool      `json:"phones_34"`
	DeviceMode   int       `json:"device_mode"`
	Balanced     bool      `json:"balanced"`
	DSDDecode    int       `json:"dsd_decode"`
	Protocol     int       `json:"protocol"`
	IOStatus1    uint32    `json:"iostatus1"`
	IOStatus2    uint32    `json:"iostatus2"`
	// Which bits of the two words have ever differed from the first
	// reading. A bit that never moves is a constant, whatever it means.
	IOChanged1 uint32 `json:"iostatus1_changed"`
	IOChanged2 uint32 `json:"iostatus2_changed"`
	// IO is the two words by name.
	IO ADIIO `json:"io"`
}

// ADIDigitalIn is one digital input as the unit sees it. Everything but Lock
// is only filled in while the input is locked.
type ADIDigitalIn struct {
	Lock bool `json:"lock"`
	Sync bool `json:"-"`
	// SyncState is Sync over the last readings: "synced", "unsteady" or
	// "none". Two clocks that run apart show up as sync coming and going.
	// It is "src" while the sample rate converter works on this input: the
	// converter separates the clocks, and sync then has no meaning (ADI-2
	// Pro manual, chapters 8.6 and 15.3).
	SyncState    string `json:"sync_state,omitempty"`
	ADAT         bool   `json:"adat"`
	Rate         string `json:"rate,omitempty"`
	Bits24       bool   `json:"bits_24"`
	Professional bool   `json:"professional"`
	Emphasis     bool   `json:"emphasis"`
	// NonAudio is the channel status bit a Dolby or DTS bitstream sets.
	NonAudio bool `json:"non_audio"`
	DSD      bool `json:"dsd"`
}

// ADIIO is what the unit reports about its sockets.
type ADIIO struct {
	AES         ADIDigitalIn `json:"aes"`
	SPDIF       ADIDigitalIn `json:"spdif"`
	SPDIFSource string       `json:"spdif_source"` // Coax | Optical
	ADAT        bool         `json:"adat"`
	Clock       string       `json:"clock"`          // Internal | AES | SPDIF
	Rate        string       `json:"rate,omitempty"` // empty above 192 kHz, where the table stops
	Phones1     bool         `json:"phones_1_plug"`
	Phones2     bool         `json:"phones_2_plug"`
	DSDUSB      bool         `json:"dsd_usb"`
	Penta       bool         `json:"penta_plug,omitempty"` // ADI-2/4 only
	EightCh     bool         `json:"eight_channel"`
	// Faults is empty on a healthy unit.
	Faults []string `json:"faults,omitempty"`
}

var adiRates = [11]string{"32 kHz", "44.1 kHz", "48 kHz", "", "64 kHz",
	"88.2 kHz", "96 kHz", "", "128 kHz", "176.4 kHz", "192 kHz"}

func adiRate(code uint32) string {
	if int(code) < len(adiRates) {
		return adiRates[code]
	}
	return ""
}

func decodeADIIO(w1, w2 uint32, msg []byte) ADIIO {
	one := func(n uint) bool { return w1>>n&1 != 0 }
	two := func(n uint) bool { return w2>>n&1 != 0 }
	// The AES bit comes first in every pair and the SPDIF bit follows it.
	input := func(n uint) ADIDigitalIn {
		if !one(n) {
			return ADIDigitalIn{}
		}
		return ADIDigitalIn{Lock: true, Sync: one(2 + n), Rate: adiRate(w1 >> (8 + 4*n) & 0x0F),
			DSD: two(6 + n), Bits24: two(8 + n), Professional: two(10 + n),
			Emphasis: two(12 + n), NonAudio: two(16 + n)}
	}
	io := ADIIO{
		AES: input(0), SPDIF: input(1), SPDIFSource: "Coax", ADAT: one(5),
		Clock:   [4]string{"Internal", "AES", "SPDIF", "Internal"}[w1>>6&0x03],
		Rate:    adiRate(w1 >> 16 & 0x1F),
		Phones1: one(21), Phones2: one(27), DSDUSB: two(2),
		EightCh: msg[15]&0x10 != 0,
		Penta:   len(msg) > 16 && msg[16]&0x20 != 0 && msg[3] == byte(adi.Pro24),
	}
	if one(4) {
		io.SPDIFSource = "Optical"
		// ADAT comes in on the same socket. RME's own ADI-2 Remote then shows
		// the SPDIF lock, sync, rate and word length with ADAT as the format.
		// The channel status bits mean nothing and flip every second.
		if in := &io.SPDIF; io.ADAT && in.Lock {
			in.ADAT, in.Professional, in.Emphasis, in.NonAudio, in.DSD = true, false, false, false, false
		}
	}
	for _, f := range []struct {
		on   bool
		what string
	}{
		{one(25), "over-current on phones 1"},
		{one(26), "over-current on phones 2"},
		{two(18), "DC on phones 1"},
		{two(19), "DC on phones 2"},
		{two(24), "power failure"},
		{len(msg) > 17 && msg[17]&0x08 != 0, "DC detected on the line output"},
		{len(msg) > 17 && msg[17]&0x10 != 0, "DC detected on the phones output"},
	} {
		if f.on {
			io.Faults = append(io.Faults, f.what)
		}
	}
	return io
}

// adiIsEX tells an ADI-2/4 Pro EX from the SE. They share a device id, and
// only the status message says which one it is.
func adiIsEX(id adi.DeviceID) bool {
	if id != adi.Pro24 {
		return false
	}
	s := GetADIStatus()
	return s.Seen && s.Revision == 1
}

var (
	adiStatusMu    sync.RWMutex
	adiStatus      ADIStatus
	adiSyncSeen    [2]adiSyncHistory
	adiStatusFirst struct {
		set    bool
		w1, w2 uint32
	}
)

// word28 reads four 7-bit SysEx bytes as one 28-bit value, low byte first.
func word28(b []byte) uint32 {
	if len(b) < 4 {
		return 0
	}
	var v uint32
	for i := 3; i >= 0; i-- {
		v = v<<7 | uint32(b[i]&0x7F)
	}
	return v
}

func parseADIStatus(msg []byte) (ADIStatus, bool) {
	// 5 header + 1 + 4 + 4 + 1 + 1 = 16 bytes before the reserved byte.
	if len(msg) < 16 {
		return ADIStatus{}, false
	}
	f := msg[5]
	s := ADIStatus{
		Seen:         true,
		At:           time.Now(),
		ActiveOutput: int(f & 0x03),
		Revision:     int(f>>2) & 0x03,
		LineOutput:   int(f>>4) & 0x03,
		Phones34:     f&0x40 != 0,
		IOStatus1:    word28(msg[6:10]),
		IOStatus2:    word28(msg[10:14]),
		DeviceMode:   int(msg[14] & 0x07),
		Balanced:     msg[14]&0x08 != 0,
		DSDDecode:    int(msg[14]>>4) & 0x07,
		Protocol:     int(msg[15] & 0x0F),
	}
	s.IO = decodeADIIO(s.IOStatus1, s.IOStatus2, msg)
	return s, true
}

// adiSyncHistory is the sync flag of one input over its last ten readings.
type adiSyncHistory []bool

func (h *adiSyncHistory) settle(in *ADIDigitalIn, src bool) {
	if !in.Lock {
		*h = nil
		return
	}
	// The unit switches the converter off by itself for DSD.
	if src && !in.DSD {
		*h, in.Sync, in.SyncState = nil, false, "src"
		return
	}
	*h = append(*h, in.Sync)
	if len(*h) > 10 {
		*h = (*h)[1:]
	}
	in.SyncState = "none"
	if slices.Contains(*h, true) {
		in.SyncState = "synced"
		if slices.Contains(*h, false) {
			in.SyncState = "unsteady"
		}
	}
	in.Sync = in.SyncState == "synced"
}

func recordADIStatus(msg []byte) {
	s, ok := parseADIStatus(msg)
	if !ok {
		return
	}
	// SRC Mode: off, AES or SPDIF. The status message does not carry it.
	src, _ := statusValue(12, 41)
	adiStatusMu.Lock()
	defer adiStatusMu.Unlock()
	if !adiStatusFirst.set {
		adiStatusFirst.set = true
		adiStatusFirst.w1, adiStatusFirst.w2 = s.IOStatus1, s.IOStatus2
	}
	adiSyncSeen[0].settle(&s.IO.AES, src == 1)
	adiSyncSeen[1].settle(&s.IO.SPDIF, src == 2)
	// Not the raw words: reserved bits in them change all the time.
	if !reflect.DeepEqual(s.IO, adiStatus.IO) {
		hub.Invalidate(hub.Status)
	}
	s.Count = adiStatus.Count + 1
	s.IOChanged1 = adiStatus.IOChanged1 | (s.IOStatus1 ^ adiStatusFirst.w1)
	s.IOChanged2 = adiStatus.IOChanged2 | (s.IOStatus2 ^ adiStatusFirst.w2)
	adiStatus = s
}

func GetADIStatus() ADIStatus {
	adiStatusMu.RLock()
	defer adiStatusMu.RUnlock()
	return adiStatus
}
