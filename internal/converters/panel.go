package converters

import (
	"fmt"
	"slices"
	"strconv"
)

// The front panel lamps and rear sockets of the units in report.go, from
// the same dump. The ids are the ones the unit's map (web_static/img/<unit>-front.svg) places on the
// pictures. Flashing follows each manual: a lamp flashes when its input is
// locked and not in sync, or when the chosen clock is missing.

// MADISocket is one socket. State is "live", "idle" or "unknown".
type MADISocket struct {
	State string `json:"state"`
	Why   string `json:"why"`
}

const (
	lampOn    = "on"
	lampOff   = "off"
	lampFlash = "flash"
)

func (r *MADIReport) lamp(id string, on bool) { r.Panel[id] = Either(on, lampOn, lampOff) }

// syncLamp is steady when synced and flashes when only locked.
func (r *MADIReport) syncLamp(id string, lock, sync bool) {
	r.Panel[id] = Either(lock && !sync, lampFlash, Either(lock, lampOn, lampOff))
}

// oneOf lights the lamp of the value in use and darkens the rest. Empty ids
// are values without a lamp.
func (r *MADIReport) oneOf(value int, ids ...string) {
	for i, id := range ids {
		if id != "" {
			r.lamp(id, i == value)
		}
	}
}

// inputClockLamp is a clock lamp of a unit without separate sync lamps. On its
// internal clock it flashes for an input that is locked and not in sync, and is
// off when the input is in sync (Micstasy and DMC-842 manuals, 8.2).
func (r *MADIReport) inputClockLamp(id string, chosen, internal, lock, sync bool) {
	r.clockLamp(id, chosen, lock)
	if internal && lock && !sync {
		r.Panel[id] = lampFlash
	}
}

// clockLamp is a clock source: steady with a signal, flashing without one.
func (r *MADIReport) clockLamp(id string, chosen, lock bool) {
	r.Panel[id] = Either(chosen && !lock, lampFlash, Either(chosen, lampOn, lampOff))
}

func (r *MADIReport) socket(id string, live bool, why string) {
	r.Sockets[id] = MADISocket{Either(live, "live", "idle"), why}
}

// wordSocket is the word clock input. Every manual says it is only active while
// word clock is chosen, so without that a missing lock says nothing.
func (r *MADIReport) wordSocket(chosen, lock bool) {
	switch {
	case lock:
		r.socket("word-in", true, "word clock locked")
	case chosen:
		r.socket("word-in", false, "the clock source, without a valid signal")
	default:
		r.Sockets["word-in"] = MADISocket{"unknown", "word clock is not the clock source"}
	}
}

func (r *MADIReport) lockSocket(id string, lock, sync bool) {
	r.socket(id, lock, Either(!lock, "no lock", Either(sync, "locked and synced", "locked, NOT synced")))
}

// madiInput is the pair of MADI inputs and their two lamps. In redundancy mode
// the lamp of the input that was chosen flashes and the one in use is steady.
func (r *MADIReport) madiInput(optical, redundancy, lock, sync bool) {
	chosen, other := "bnc", "opt"
	if optical {
		chosen, other = other, chosen
	}
	r.Panel["in-"+chosen] = Either(redundancy, lampFlash, lampOn)
	r.lamp("in-"+other, redundancy)
	if redundancy {
		chosen, other = other, chosen
	}
	r.lockSocket("madi-"+chosen+"-in", lock, sync)
	r.socket("madi-"+other+"-in", false, "the unit is using the "+Either(chosen == "opt", "optical", "coaxial")+" input")
}

// remote is the lamps for the remote source, and the DIN sockets. Those also
// carry MIDI into and out of the MADI signal whatever the source is, except that
// the ADI-642 takes nothing from its MIDI input on MADI remote (its manual, 11.3).
func (r *MADIReport) remote(source int, inputOffOnMADI bool) {
	r.oneOf(source, "", "remote-din", "remote-madi")
	why := "MIDI remote is on " + pick(remoteNames, source)
	in, out := why+"; MIDI fed in here goes out over MADI", why+"; MIDI from the MADI input comes out here"
	if source == 1 {
		in, out = "remote commands are taken here", "remote answers come out here"
	} else if source == 2 && inputOffOnMADI {
		in = why + ", which switches this input off"
	}
	r.socket("midi-in", source == 1, in)
	r.socket("midi-out", source == 1, out)
}

func (r *MADIReport) lampRow(name string, on []bool) {
	for i, v := range on {
		r.lamp(name+"-"+strconv.Itoa(i+1), v)
	}
}

func (r *MADIReport) syncRow(name, socket string, lock, sync []bool) {
	for i := range lock {
		n := "-" + strconv.Itoa(i+1)
		r.syncLamp(name+n, lock[i], sync[i])
		r.lockSocket(socket+n, lock[i], sync[i])
	}
}

func (r *MADIReport) panel(model int, p map[int]int) {
	r.Panel, r.Sockets = map[string]string{}, map[string]MADISocket{}
	switch model {
	case ModelMSeries:
		r.panelMSeries(p)
	case ModelMicstasy:
		r.panelHost(p[24], p[26])
		for ch := 0; ch < 8; ch++ {
			r.panelMicstasy(ch, p[ch*3], p[ch*3+1], p[ch*3+2], p[ch/2*6+2])
		}
	case ModelDMC842:
		r.panelHost(p[16], p[22])
		for ch := 0; ch < 8; ch++ {
			r.panelDMC842(ch, p)
		}
	case ModelADI642:
		r.panelADI642(p)
	case ModelADI648:
		r.panelADI648(p)
	case ModelOctaMic:
		r.panelOctaMic(p)
	}
}

func (r *MADIReport) panelMSeries(p map[int]int) {
	s1, s2, s3, i1, i2, i3 := p[0], p[1], p[2], p[3], p[4], p[5]
	da, big := Bit(i1, 0), Bit(i1, 1)
	level := s3 >> 5 & 3
	r.oneOf(level, "level-13", "level-19", "level-24")
	if da && big && level == 2 { // the M-32 DA shows +24 with both, chapter 7
		r.lamp("level-19", true)
	}
	if big {
		r.oneOf(s1>>2&3, "block-1", "", "block-33")
	} else {
		r.oneOf(s1>>2&3, "block-1", "block-17", "block-33", "block-49")
	}
	lock := Bit(i1, 5)
	r.madiInput(Bit(s1, 6), Bit(i1, 6), lock, Bit(i1, 4))
	r.syncLamp("madi-sync", lock, Bit(i1, 4))
	r.lamp("madi-64", Bit(i1, 2))
	r.lamp("madi-96", Bit(i1, 3))
	r.oneOf(s1>>5&1, "frame-48", "frame-96")
	r.oneOf(s1>>4&1, "format-56", "format-64")
	adat := Bit(i2, 0)
	if da {
		locks := []bool{adat, Bit(i3, 4), Bit(i3, 2), Bit(i3, 0)}
		syncs := []bool{Bit(i2, 1), Bit(i3, 5), Bit(i3, 3), Bit(i3, 1)}
		r.syncRow("adat-sync", "adat-in", locks, syncs)
		// ADAT 1 is always the reference (manual, 8.5), so adat stays its lock.
		if !Bit(s1, 0) { // playing from MADI turns the four lamps off
			r.lampRow("adat-sync", make([]bool, 4))
		}
	} else {
		r.lamp("limiter", Bit(s3, 4))
		r.lockSocket("adat-sync-in", adat, Bit(i2, 1))
	}
	clock := s2 >> 4 & 7
	r.oneOf(clock, "clock-441", "clock-48")
	r.clockLamp("clock-wck", clock == 2, Bit(i2, 6))
	r.clockLamp("clock-madi", clock == 3, lock)
	r.clockLamp("clock-adat", clock == 4, adat)
	r.oneOf(s2&3, "", "speed-ds", "speed-qs")
	hold := s3 >> 2 & 3
	r.oneOf(hold, "", "hold-ar", "hold-on") // ON holds for good, AR for 3 seconds
	r.remote(p[6]&3, false)
	r.lamp("keys", Bit(s3, 0))
	r.wordSocket(clock == 2, Bit(i2, 6))
}

// panelHost is the block on the right of the Micstasy and DMC-842.
func (r *MADIReport) panelHost(s1, locks int) {
	r.oneOf(s1>>5&3, "level-13", "level-19", "level-24")
	source := s1 >> 3 & 3
	r.lamp("clock-int", source == 0)
	r.inputClockLamp("clock-optn", source == 1, source == 0, Bit(locks, 0), Bit(locks, 1))
	r.inputClockLamp("clock-aes", source == 2, source == 0, Bit(locks, 2), Bit(locks, 3))
	r.inputClockLamp("clock-wck", source == 3, source == 0, Bit(locks, 4), Bit(locks, 5))
	r.lamp("clock-48", source == 0 && Bit(s1, 0))
	r.lamp("clock-441", source == 0 && !Bit(s1, 0))
	r.oneOf(s1>>1&3, "", "speed-ds", "speed-qs")
	r.wordSocket(source == 3, Bit(locks, 4))
	r.lockSocket("aes-io", Bit(locks, 2), Bit(locks, 3))
}

func (r *MADIReport) panelMicstasy(ch, coarse, fine, set, pair int) {
	n := "-" + strconv.Itoa(ch+1)
	for name, b := range map[string]int{"48v": 6, "phase": 5, "locut": 3, "autoset": 2, "hiz": 1, "inst": 0} {
		r.lamp(name+n, Bit(set, b))
	}
	r.lamp("ms"+n, Bit(pair, 4))
	front := Bit(set, 0)
	r.socket("inst"+n, front, Either(front, "the front input is in use", "the rear input is in use"))
	r.socket("in"+n, !front, Either(front, "the front input is in use", "the rear input is in use"))
	// Whole values read as the manual gives them, -09, 00 and 50.
	gain := fmt.Sprintf("%02d", coarse-9)
	if coarse < 9 {
		gain = fmt.Sprintf("%03d", coarse-9)
	}
	if Bit(fine, 0) {
		gain = fmt.Sprintf("%04.1f", float64(coarse-9)+0.5)
	}
	r.Displays = append(r.Displays, gain)
}

func (r *MADIReport) panelDMC842(ch int, p map[int]int) {
	n, odd := "-"+strconv.Itoa(ch+1), ch%2
	set, state, pair := p[ch*2+1], p[18+ch/2], p[ch/2*4+1]
	r.lamp("dpp"+n, Bit(set, 0))
	r.lamp("src"+n, Bit(set, 3))
	r.lamp("ms"+n, Bit(pair, 2))
	r.lamp("mode2"+n, Bit(state, 4+odd))
	// On an even channel this lamp says "inactive": its neighbour is stereo.
	r.lamp("stereo"+n, Bit(pair, 1))
	r.syncLamp("sync"+n, Bit(state, odd*2), Bit(state, odd*2+1))
	r.lockSocket("in"+n, Bit(state, odd*2), Bit(state, odd*2+1))
	gain := fmt.Sprintf("%02d", p[ch*2])
	if odd == 1 && Bit(pair, 1) {
		gain = ""
	}
	r.Displays = append(r.Displays, gain)
}

func (r *MADIReport) panelADI642(p map[int]int) {
	s1, s2, i1, i2, i3 := p[80], p[81], p[85], p[86], p[87]
	lock := Bit(i1, 4)
	r.madiInput(Bit(s1, 6), Bit(i1, 6), lock, Bit(i2, 4))
	r.lamp("madi-err", !lock)
	r.syncLamp("madi-sync", lock, Bit(i2, 4))
	r.lamp("madi-64", Bit(i2, 5))
	r.lamp("madi-96", Bit(i2, 6))
	r.lampRow("madi-audio", append(bitsOf(p[82], 0, 4), bitsOf(p[83], 0, 4)...))
	r.oneOf(s1>>4&1, "frame-48", "frame-96")
	r.oneOf(s1>>3&1, "format-56", "format-64")
	r.lamp("aes-96", Bit(i3, 0))
	r.lamp("aes-192", Bit(i3, 1))
	r.syncRow("aes-sync", "aes-in", bitsOf(i1, 0, 4), bitsOf(i2, 0, 4))
	r.lampRow("aes-audio", bitsOf(p[84], 0, 4))
	clock := s1 & 7
	r.oneOf(clock, "clock-441", "clock-48")
	r.clockLamp("clock-aes", clock == 2, i1&15 != 0)
	r.clockLamp("clock-madi", clock == 3, lock)
	r.clockLamp("clock-wck", clock == 4, Bit(i1, 5))
	r.oneOf(s2>>4&3, "", "speed-ds", "speed-qs")
	r.remote(i3>>2&3, true)
	r.wordSocket(clock == 4, Bit(i1, 5))
	r.lamp("adc", Bit(s2, 0) || Bit(s2, 1)) // lit on the master, dimly on the units behind it
}

func (r *MADIReport) panelADI648(p map[int]int) {
	lock, sync := p[2] >= 1, p[2] == 2
	r.madiInput(p[0] == 1, p[1] == 1, lock, sync)
	r.lamp("madi-err", !lock)
	r.syncLamp("madi-sync", lock, sync)
	r.lamp("madi-64", Bit(p[5], 0))
	r.lamp("madi-96", Bit(p[5], 1))
	r.lampRow("madi-audio", append(bitsOf(p[3], 0, 4), bitsOf(p[4], 0, 4)...))
	locks, syncs := make([]bool, 8), make([]bool, 8)
	for i := range locks {
		v := p[0x10+i/2] >> (4 * (i % 2)) & 7
		locks[i], syncs[i] = v >= 1, v == 2
	}
	r.syncRow("adat-sync", "adat-in", locks, syncs)
	r.lampRow("adat-audio", append(bitsOf(p[0x14], 0, 4), bitsOf(p[0x15], 0, 4)...))
	r.lamp("frame-madi", Bit(p[0x16], 0))
	r.lamp("frame-wck", Bit(p[0x16], 1))
	clock := p[0x20]
	r.oneOf(clock, "", "clock-441", "clock-48")
	r.lamp("clock-int", clock == 1 || clock == 2)
	r.clockLamp("clock-ext", clock == 3, p[6] == 1)
	r.lamp("clock-input", clock == 4 || clock == 5)
	if clock == 4 || clock == 5 { // which input it would be is only sent when it is one
		r.clockLamp("clock-madi", clock == 4, lock)
		r.clockLamp("clock-adat", clock == 5, slices.Contains(locks, true))
	}
	r.lamp("matrix-on", p[0x30] == 1)
	r.wordSocket(clock == 3, p[6] == 1)
}

func (r *MADIReport) panelOctaMic(p map[int]int) {
	lock, sync := LowByte(p[25]), HighByte(p[25])
	for id, b := range map[string]int{"wc": 0, "madi": 5, "adat": 6} {
		r.syncLamp("lock-"+id, Bit(lock, b), Bit(sync, b))
	}
	word := LowByte(p[21])&15 == 1
	if word && !Bit(lock, 0) { // chosen without a signal, manual 14.1
		r.Panel["lock-wc"] = lampFlash
	}
	// One lamp for the four AES inputs, which share one connector.
	aes, aesSync := lock>>1&15, sync>>1&15
	r.syncLamp("lock-aes", aes != 0, aes&^aesSync == 0)
	r.lockSocket("aes-io", aes != 0, aes&^aesSync == 0)
	r.wordSocket(word, Bit(lock, 0))
	r.lockSocket("madi-opt-in", Bit(lock, 5), Bit(sync, 5))
	r.lockSocket("adat-in-1", Bit(lock, 6), Bit(sync, 6))
	for ch := 0; ch < 8; ch++ {
		n, high := "-"+strconv.Itoa(ch+1), HighByte(p[ch])
		r.lamp("48v"+n, Bit(high, 2))
		r.lamp("pad"+n, Bit(high, 3))
	}
}
