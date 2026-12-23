package main

import (
	"sync"
	"time"
)

/* The ADI-2's once-per-second status message, which was thrown away.
 *
 * Command 0x07 arrives about every second once the device has heard a
 * valid message from us, and sysExHandlerBody had `case 7:` with a
 * commented-out log in it. So the only thing RMEdiy knew about the
 * ADI-2's actual I/O state came from parameter dumps, which report what
 * the device is *set to* rather than what is happening at its sockets -
 * a clock source of "SPDIF" is a setting whether or not anything is
 * plugged into the SPDIF input.
 *
 * Layout, from static/MIDITable_ADI-2_230930.ods sheet "Status", with
 * the F0 stripped by the driver so byte 1 of the table is msg[0]:
 *
 *   msg[0..4]  00 20 0D <device id> 07
 *   msg[5]     bit 1..0 active output (on a Pro, of channel 1/2)
 *              bit 3..2 device revision
 *              bit 5..4 active line output
 *              bit 6    Phones 3/4 active
 *   msg[6..9]  IOStatus1, four 7-bit bytes making a 28-bit word
 *   msg[10..13] IOStatus2, likewise
 *   msg[14]    bit 2..0 device mode, bit 3 balanced mode,
 *              bit 6..4 DSD decode on outputs
 *   msg[15]    protocol revision (1)
 *   msg[16]    reserved
 *
 * The two IOStatus words are where RME's table says "detailed
 * description follows" and then nothing follows - the sheet ends. They
 * are kept here raw and unlabelled for that reason: naming a bit we have
 * not been told the meaning of would put a guess on screen next to
 * values that were actually reported, which is the one thing the rig
 * display must not do. ioChanged counts how many of the 56 bits have
 * ever been seen to move, so whether they carry anything live is a
 * measurement rather than an argument.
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
}

var (
	adiStatusMu    sync.RWMutex
	adiStatus      ADIStatus
	adiStatusFirst struct {
		set    bool
		w1, w2 uint32
	}
)

// word28 reads four 7-bit SysEx bytes as one 28-bit value, most
// significant first. SysEx cannot carry a byte with bit 7 set, which is
// why RME split the word this way rather than using four plain bytes.
func word28(b []byte) uint32 {
	if len(b) < 4 {
		return 0
	}
	var v uint32
	for i := 0; i < 4; i++ {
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
		Protocol:     int(msg[15]),
	}
	return s, true
}

func recordADIStatus(msg []byte) {
	s, ok := parseADIStatus(msg)
	if !ok {
		return
	}
	adiStatusMu.Lock()
	defer adiStatusMu.Unlock()
	if !adiStatusFirst.set {
		adiStatusFirst.set = true
		adiStatusFirst.w1, adiStatusFirst.w2 = s.IOStatus1, s.IOStatus2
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
