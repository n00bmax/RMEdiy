package converters

import (
	"fmt"
	"strconv"
)

var micstasyUnit = madiDecoder{[]int{0, 23, 24, 25, 26}, decodeMicstasy, (*MADIReport).panelMic}

// decodeMicstasy: table 20.3.
func decodeMicstasy(p map[int]int) MADIReport {
	s1, s2 := p[24], p[25]
	r := MADIReport{Table: &MADITable{Columns: []string{"Mic", "Gain", "48V", "Input", "Hi Z", "Lo cut", "Phase", "M/S", "AutoSet"}}}
	r.fact("clock", setupClock(s1))
	hostLocks(&r, p[26])
	r.fact("word clock out", Either(Bit(p[26], 6), "always single speed", "follows Fs"))
	r.fact("analog out", pick(outputLevels, s1>>5&3))
	r.fact("digital out", Either(Bit(p[1], 1), "from the option card", "from the preamps"))
	r.fact("AutoSet limit", pick([]string{"-1 dB", "-3 dB", "-6 dB", "-12 dB"}, s2>>3&3))
	r.fact("auto device", OnOff(Bit(s2, 6)))
	r.fact("delay comp", OnOff(Bit(s2, 5)))
	r.fact("follow clock", OnOff(Bit(s2, 2)))
	r.fact("peak hold", OnOff(Bit(s2, 1)))
	if Bit(s2, 0) {
		r.fact("keys", "locked")
	}
	if Bit(p[1], 6) { // 11.13: the unit darkens its lamps 10 seconds after the last key
		r.fact("display", "auto dark, the unit's own lamps may be off")
	}
	for ch := 0; ch < 8; ch++ {
		coarse, fine, set := p[ch*3], p[ch*3+1], p[ch*3+2]
		ms := ""
		if ch%2 == 0 { // set for a pair, on its first channel
			ms = OnOff(Bit(set, 4))
		}
		auto := OnOff(Bit(set, 2))
		if ch > 0 && Bit(fine, 1) {
			auto += ", linked down"
		}
		gain := float64(coarse-9) + float64(fine&1)/2
		r.Table.Rows = append(r.Table.Rows, []string{strconv.Itoa(ch + 1), fmt.Sprintf("%+.1f dB", gain),
			OnOff(Bit(set, 6)), Either(Bit(set, 0), "front", "rear"), OnOff(Bit(set, 1)),
			OnOff(Bit(set, 3)), Either(Bit(set, 5), "inverted", "normal"), ms, auto})
	}
	return r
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

func (r *MADIReport) panelMic(p map[int]int) {
	r.panelHost(p[24], p[26])
	for ch := 0; ch < 8; ch++ {
		r.panelMicstasy(ch, p[ch*3], p[ch*3+1], p[ch*3+2], p[ch/2*6+2])
	}
}
