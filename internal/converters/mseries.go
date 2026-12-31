package converters

import (
	"fmt"
)

var mseriesUnit = madiDecoder{[]int{0, 1, 2, 3, 4}, decodeMSeries, (*MADIReport).panelMSeries}

// mSeriesPro tells the M-32 Pro and Pro II from the older units, which share the model id.
// Only the Pro has presets, at index 48. The older manuals print "30h, 42" for a reserved
// value, so index 42 must be missing as well.
func mSeriesPro(p map[int]int) bool {
	_, preset := p[48]
	_, old := p[42]
	return preset && !old
}

// decodeMSeriesPro: the MIDI implementation chart of the M-32 AD and DA Pro and Pro II
// (docs.rme-audio.com, chapter 510). Many of the older settings are not in it, so none of
// those are shown. Not tried on the unit itself.
func decodeMSeriesPro(p map[int]int) MADIReport {
	s1, s2, s3, i1, i2 := p[0], p[1], p[2], p[3], p[4]
	r := MADIReport{Model: "M-32 " + Either(Bit(i1, 0), "DA", "AD") + " Pro"}
	r.fact("MADI input", Either(Bit(s1, 6), "Optical", "BNC"))
	r.lock("MADI", Bit(i1, 5), Bit(i1, 4))
	r.fact("MADI in", Either(Bit(i1, 3), "96k", "48k")+" frame")
	r.fact("MADI format", Either(Bit(s1, 4), "64ch", "56ch")+", "+Either(Bit(s1, 5), "96k", "48k")+" frame")
	r.fact("clock", pick(mSeriesClocks[:4], s2>>4&7)+", "+pick(speedNames, s2&3))
	r.add("word clock", Either(Bit(i2, 6), "locked", "no lock"), Either(Bit(i2, 6), "good", ""))
	r.fact("word clock out", Either(Bit(s2, 3), "always single speed", "follows Fs"))
	r.fact("follow clock", OnOff(Bit(s2, 2)))
	r.fact("analog level", pick(outputLevels, s3>>5&3))
	r.fact("peak hold", pick(peakHolds, s3>>2&3))
	r.fact("preset", fmt.Sprint(p[48]&15+1)+Either(Bit(p[48], 6), ", changed since", ""))
	r.cooling(p)
	return r
}

var mSeriesClocks = []string{"Internal 44.1 kHz", "Internal 48 kHz", "Word clock", "MADI", "ADAT"}
var peakHolds = []string{"off", "auto reset", "manual", "reset"}

// cooling is the fan and the temperature. The older units have both from firmware 2.1.
func (r *MADIReport) cooling(p map[int]int) {
	if fan := p[39]; fan>>5&3 != 0 {
		speed := "off"
		if fan&7 != 0 {
			speed = fmt.Sprintf("speed %d of 5", fan&7)
		}
		r.fact("fan", pick([]string{"", "silent", "cool", "normal"}, fan>>5&3)+", "+speed)
	}
	if t := p[40]; t != 0 {
		r.fact("temperature", fmt.Sprintf("%d °C", t))
	}
}

// decodeMSeries: M-32 and M-16, AD and DA. Table 19.3.
func decodeMSeries(p map[int]int) MADIReport {
	if mSeriesPro(p) {
		return decodeMSeriesPro(p)
	}
	s1, s2, s3, i1, i2, i3 := p[0], p[1], p[2], p[3], p[4], p[5]
	da := Bit(i1, 0)
	r := MADIReport{Model: Either(Bit(i1, 1), "M-32 ", "M-16 ") + Either(da, "DA", "AD")}
	if da {
		r.fact("source", Either(Bit(s1, 0), "ADAT", "MADI"))
	}
	r.fact("MADI input", activeMADI(Bit(s1, 6), Bit(i1, 6)))
	r.lock("MADI", Bit(i1, 5), Bit(i1, 4))
	r.fact("MADI in", Either(Bit(i1, 2), "64ch", "56ch")+", "+Either(Bit(i1, 3), "96k", "48k")+" frame")
	r.fact("MADI out", Either(Bit(s1, 4), "64ch", "56ch")+", "+Either(Bit(s1, 5), "96k", "48k")+" frame")
	// The table prints 1, 16, 32 and 48; the blocks start at these (chapter 8.2).
	r.fact("MADI channels from", pick([]string{"1", "17", "33", "49"}, s1>>2&3))
	r.fact("clock", pick(mSeriesClocks, s2>>4&7)+
		", "+pick(speedNames, s2&3))
	r.add("word clock", Either(Bit(i2, 6), "locked", "no lock"), Either(Bit(i2, 6), "good", ""))
	r.fact("word clock out", Either(Bit(s2, 3), "always single speed", "follows Fs"))
	r.fact("follow clock", OnOff(Bit(s2, 2)))
	r.fact("analog level", pick(outputLevels, s3>>5&3))
	r.fact("limiter", OnOff(Bit(s3, 4)))
	r.fact("peak hold", pick(peakHolds, s3>>2&3))
	r.fact("MIDI remote", pick(remoteNames, p[6]&3))
	if Bit(s3, 0) {
		r.fact("keys", "locked")
	}
	if da {
		r.lamps("ADAT lock", "lock", Bit(i2, 0), Bit(i3, 4), Bit(i3, 2), Bit(i3, 0))
		r.lamps("ADAT sync", "lock", Bit(i2, 1), Bit(i3, 5), Bit(i3, 3), Bit(i3, 1))
	} else {
		r.lock("ADAT reference", Bit(i2, 0), Bit(i2, 1))
	}
	r.cooling(p)
	return r
}

func (r *MADIReport) panelMSeries(p map[int]int) {
	if mSeriesPro(p) { // there is no picture of it to light
		return
	}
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
