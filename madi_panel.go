package main

import (
	"fmt"
	"slices"
	"strconv"
)

// The front panel lamps and rear sockets of the units in madi_report.go, from
// the same dump. The ids are the ones the unit's map (web_static/img/<unit>-front.svg) places on the
// pictures. Flashing follows each manual: a lamp flashes when its input is
// locked and not in sync, or when the chosen clock is missing.

// MADISocket is one socket. State is "live" or "idle".
type MADISocket struct {
	State string `json:"state"`
	Why   string `json:"why"`
}

const (
	lampOn    = "on"
	lampOff   = "off"
	lampFlash = "flash"
)

func (r *MADIReport) lamp(id string, on bool) { r.Panel[id] = either(on, lampOn, lampOff) }

// syncLamp is steady when synced and flashes when only locked.
func (r *MADIReport) syncLamp(id string, lock, sync bool) {
	r.Panel[id] = either(lock && !sync, lampFlash, either(lock, lampOn, lampOff))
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

// clockLamp is a clock source: steady with a signal, flashing without one.
func (r *MADIReport) clockLamp(id string, chosen, lock bool) {
	r.Panel[id] = either(chosen && !lock, lampFlash, either(chosen, lampOn, lampOff))
}

func (r *MADIReport) socket(id string, live bool, why string) {
	r.Sockets[id] = MADISocket{either(live, "live", "idle"), why}
}

func (r *MADIReport) lockSocket(id string, lock, sync bool) {
	r.socket(id, lock, either(!lock, "no lock", either(sync, "locked and synced", "locked, NOT synced")))
}

// madiInput is the pair of MADI inputs and their two lamps. In redundancy mode
// the lamp of the input that was chosen flashes and the one in use is steady.
func (r *MADIReport) madiInput(optical, redundancy, lock, sync bool) {
	chosen, other := "bnc", "opt"
	if optical {
		chosen, other = other, chosen
	}
	r.Panel["in-"+chosen] = either(redundancy, lampFlash, lampOn)
	r.lamp("in-"+other, redundancy)
	if redundancy {
		chosen, other = other, chosen
	}
	r.lockSocket("madi-"+chosen+"-in", lock, sync)
	r.socket("madi-"+other+"-in", false, "the unit is using the "+either(chosen == "opt", "optical", "coaxial")+" input")
}

// remote is the lamps for the remote source. The DIN sockets are in use only
// when it is on them.
func (r *MADIReport) remote(source int) {
	r.oneOf(source, "", "remote-din", "remote-madi")
	why := "MIDI remote is on " + pick(remoteNames, source)
	r.socket("midi-in", source == 1, why)
	r.socket("midi-out", source == 1, why)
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
	case modelMSeries:
		r.panelMSeries(p)
	case modelMicstasy:
		r.panelHost(p[24], p[26])
		for ch := 0; ch < 8; ch++ {
			r.panelMicstasy(ch, p[ch*3], p[ch*3+1], p[ch*3+2], p[ch/2*6+2])
		}
	case modelDMC842:
		r.panelHost(p[16], p[22])
		for ch := 0; ch < 8; ch++ {
			r.panelDMC842(ch, p)
		}
	case modelADI642:
		r.panelADI642(p)
	case modelADI648:
		r.panelADI648(p)
	case modelOctaMic:
		r.panelOctaMic(p)
	}
}

func (r *MADIReport) panelMSeries(p map[int]int) {
	s1, s2, s3, i1, i2, i3 := p[0], p[1], p[2], p[3], p[4], p[5]
	da, big := bit(i1, 0), bit(i1, 1)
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
	lock := bit(i1, 5)
	r.madiInput(bit(s1, 6), bit(i1, 6), lock, bit(i1, 4))
	r.syncLamp("madi-sync", lock, bit(i1, 4))
	r.lamp("madi-64", bit(i1, 2))
	r.lamp("madi-96", bit(i1, 3))
	r.oneOf(s1>>5&1, "frame-48", "frame-96")
	r.oneOf(s1>>4&1, "format-56", "format-64")
	adat := bit(i2, 0)
	if da {
		locks := []bool{adat, bit(i3, 4), bit(i3, 2), bit(i3, 0)}
		syncs := []bool{bit(i2, 1), bit(i3, 5), bit(i3, 3), bit(i3, 1)}
		r.syncRow("adat-sync", "adat-in", locks, syncs)
		adat = locks[0] || locks[1] || locks[2] || locks[3]
		if !bit(s1, 0) { // playing from MADI turns the four lamps off
			r.lampRow("adat-sync", make([]bool, 4))
		}
	} else {
		r.lamp("limiter", bit(s3, 4))
		r.lockSocket("adat-sync-in", adat, bit(i2, 1))
	}
	clock := s2 >> 4 & 7
	r.oneOf(clock, "clock-441", "clock-48")
	r.clockLamp("clock-wck", clock == 2, bit(i2, 6))
	r.clockLamp("clock-madi", clock == 3, lock)
	r.clockLamp("clock-adat", clock == 4, adat)
	r.oneOf(s2&3, "", "speed-ds", "speed-qs")
	hold := s3 >> 2 & 3
	r.lamp("hold-on", hold != 0)
	r.lamp("hold-ar", hold == 1)
	r.remote(p[6] & 3)
	r.lamp("keys", bit(s3, 0))
	r.socket("word-in", bit(i2, 6), either(bit(i2, 6), "word clock locked", "no lock"))
}

// panelHost is the block on the right of the Micstasy and DMC-842.
func (r *MADIReport) panelHost(s1, locks int) {
	r.oneOf(s1>>5&3, "level-13", "level-19", "level-24")
	source := s1 >> 3 & 3
	r.lamp("clock-int", source == 0)
	r.clockLamp("clock-optn", source == 1, bit(locks, 0))
	r.clockLamp("clock-aes", source == 2, bit(locks, 2))
	r.clockLamp("clock-wck", source == 3, bit(locks, 4))
	r.lamp("clock-48", source == 0 && bit(s1, 0))
	r.lamp("clock-441", source == 0 && !bit(s1, 0))
	r.oneOf(s1>>1&3, "", "speed-ds", "speed-qs")
	r.lockSocket("word-in", bit(locks, 4), bit(locks, 5))
	r.lockSocket("aes-io", bit(locks, 2), bit(locks, 3))
}

func (r *MADIReport) panelMicstasy(ch, coarse, fine, set, pair int) {
	n := "-" + strconv.Itoa(ch+1)
	for name, b := range map[string]int{"48v": 6, "phase": 5, "locut": 3, "autoset": 2, "hiz": 1, "inst": 0} {
		r.lamp(name+n, bit(set, b))
	}
	r.lamp("ms"+n, bit(pair, 4))
	front := bit(set, 0)
	r.socket("inst"+n, front, either(front, "the front input is in use", "the rear input is in use"))
	r.socket("in"+n, !front, either(front, "the front input is in use", "the rear input is in use"))
	r.Displays = append(r.Displays, fmt.Sprintf("%04.1f", float64(coarse-9)+float64(fine&1)/2))
}

func (r *MADIReport) panelDMC842(ch int, p map[int]int) {
	n, odd := "-"+strconv.Itoa(ch+1), ch%2
	set, state, pair := p[ch*2+1], p[18+ch/2], p[ch/2*4+1]
	r.lamp("dpp"+n, bit(set, 0))
	r.lamp("src"+n, bit(set, 3))
	r.lamp("ms"+n, bit(pair, 2))
	r.lamp("mode2"+n, bit(state, 4+odd))
	// On an even channel this lamp says "inactive": its neighbour is stereo.
	r.lamp("stereo"+n, bit(pair, 1))
	r.syncLamp("sync"+n, bit(state, odd*2), bit(state, odd*2+1))
	r.lockSocket("in"+n, bit(state, odd*2), bit(state, odd*2+1))
	gain := fmt.Sprintf("%02d", p[ch*2])
	if odd == 1 && bit(pair, 1) {
		gain = ""
	}
	r.Displays = append(r.Displays, gain)
}

func (r *MADIReport) panelADI642(p map[int]int) {
	s1, s2, i1, i2, i3 := p[80], p[81], p[85], p[86], p[87]
	lock := bit(i1, 4)
	r.madiInput(bit(s1, 6), bit(i1, 6), lock, bit(i2, 4))
	r.lamp("madi-err", !lock)
	r.syncLamp("madi-sync", lock, bit(i2, 4))
	r.lamp("madi-64", bit(i2, 5))
	r.lamp("madi-96", bit(i2, 6))
	r.lampRow("madi-audio", append(bitsOf(p[82], 0, 4), bitsOf(p[83], 0, 4)...))
	r.oneOf(s1>>4&1, "frame-48", "frame-96")
	r.oneOf(s1>>3&1, "format-56", "format-64")
	r.lamp("aes-96", bit(i3, 0))
	r.lamp("aes-192", bit(i3, 1))
	r.syncRow("aes-sync", "aes-in", bitsOf(i1, 0, 4), bitsOf(i2, 0, 4))
	r.lampRow("aes-audio", bitsOf(p[84], 0, 4))
	clock := s1 & 7
	r.oneOf(clock, "clock-441", "clock-48")
	r.clockLamp("clock-aes", clock == 2, i1&15 != 0)
	r.clockLamp("clock-madi", clock == 3, lock)
	r.clockLamp("clock-wck", clock == 4, bit(i1, 5))
	r.oneOf(s2>>4&3, "", "speed-ds", "speed-qs")
	r.remote(i3 >> 2 & 3)
	r.socket("word-in", bit(i1, 5), either(bit(i1, 5), "word clock locked", "no lock"))
}

func (r *MADIReport) panelADI648(p map[int]int) {
	lock, sync := p[2] >= 1, p[2] == 2
	r.madiInput(p[0] == 1, p[1] == 1, lock, sync)
	r.lamp("madi-err", !lock)
	r.syncLamp("madi-sync", lock, sync)
	r.lamp("madi-64", bit(p[5], 0))
	r.lamp("madi-96", bit(p[5], 1))
	r.lampRow("madi-audio", append(bitsOf(p[3], 0, 4), bitsOf(p[4], 0, 4)...))
	locks, syncs := make([]bool, 8), make([]bool, 8)
	for i := range locks {
		v := p[0x10+i/2] >> (4 * (i % 2)) & 7
		locks[i], syncs[i] = v >= 1, v == 2
	}
	r.syncRow("adat-sync", "adat-in", locks, syncs)
	r.lampRow("adat-audio", append(bitsOf(p[0x14], 0, 4), bitsOf(p[0x15], 0, 4)...))
	r.lamp("frame-madi", bit(p[0x16], 0))
	r.lamp("frame-wck", bit(p[0x16], 1))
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
	r.socket("word-in", p[6] == 1, either(p[6] == 1, "word clock locked", "no lock"))
}

func (r *MADIReport) panelOctaMic(p map[int]int) {
	lock, sync := lowByte(p[25]), highByte(p[25])
	for id, b := range map[string]int{"wc": 0, "madi": 5, "adat": 6} {
		r.syncLamp("lock-"+id, bit(lock, b), bit(sync, b))
	}
	// One lamp for the four AES inputs, which share one connector.
	aes, aesSync := lock>>1&15, sync>>1&15
	r.syncLamp("lock-aes", aes != 0, aes&^aesSync == 0)
	r.lockSocket("aes-io", aes != 0, aes&^aesSync == 0)
	r.lockSocket("word-in", bit(lock, 0), bit(sync, 0))
	r.lockSocket("madi-opt-in", bit(lock, 5), bit(sync, 5))
	r.lockSocket("adat-in-1", bit(lock, 6), bit(sync, 6))
	for ch := 0; ch < 8; ch++ {
		n, high := "-"+strconv.Itoa(ch+1), highByte(p[ch])
		r.lamp("48v"+n, bit(high, 2))
		r.lamp("pad"+n, bit(high, 3))
	}
}
