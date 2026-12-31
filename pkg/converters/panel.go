package converters

import (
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
