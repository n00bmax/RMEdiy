package converters

import (
	"fmt"
	"strconv"
)

var dmc842Unit = madiDecoder{[]int{0, 15, 16, 17, 18, 19, 20, 21, 22, 23}, decodeDMC842, (*MADIReport).panelDMC}

// decodeDMC842: table 21.3.
func decodeDMC842(p map[int]int) MADIReport {
	s1, s2, s3 := p[16], p[17], p[23]
	r := MADIReport{Table: &MADITable{Columns: []string{"Mic", "Gain", "Mode", "Lock", "SRC", "DPP", "M/S", "Stereo"}}}
	r.fact("clock", setupClock(s1))
	hostLocks(&r, p[22])
	r.fact("word clock out", Either(Bit(s2, 3), "follows Fs", "always single speed"))
	r.fact("analog out", pick(outputLevels, s1>>5&3)+", "+Either(Bit(s3, 0), "from the mics", "from the option card"))
	r.fact("digital out", Either(Bit(s2, 4), "from the mics", "from the option card"))
	r.fact("gain sets", pick([]string{"auto", "the microphone (AES42)", "the DMC"}, s3>>1&3))
	r.fact("auto device", OnOff(Bit(s2, 6)))
	r.fact("delay comp", OnOff(Bit(s2, 5)))
	r.fact("follow clock", OnOff(Bit(s2, 2)))
	r.fact("peak hold", OnOff(Bit(s2, 1)))
	if Bit(s2, 0) {
		r.fact("keys", "locked")
	}
	for ch := 0; ch < 8; ch++ {
		set, state, odd := p[ch*2+1], p[18+ch/2], ch%2
		ms := ""
		if odd == 0 {
			ms = OnOff(Bit(set, 2))
		}
		lock := "no"
		if Bit(state, odd*2) {
			lock = Either(Bit(state, odd*2+1), "synced", "NOT synced")
		}
		r.Table.Rows = append(r.Table.Rows, []string{strconv.Itoa(ch + 1), fmt.Sprintf("%+d dB", p[ch*2]),
			Either(Bit(state, 4+odd), "Mode 2", "Mode 1"), lock, OnOff(Bit(set, 3)),
			OnOff(Bit(set, 0)), ms, OnOff(Bit(set, 1))})
	}
	return r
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

func (r *MADIReport) panelDMC(p map[int]int) {
	r.panelHost(p[16], p[22])
	for ch := 0; ch < 8; ch++ {
		r.panelDMC842(ch, p)
	}
}
