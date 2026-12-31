package converters

import (
	"fmt"
	"strconv"
)

// The 12Mic, 12Mic-D and AVB Tool share one table, the MIDI implementation chart in RME's
// online manuals (docs.rme-audio.com, 12mic, 12micd and avbtool, chapter 511). They have
// more settings over HTTP than over MIDI. None has been tried on the unit itself.
//
// Like the OctaMic XTC they send two data bytes for every index.

var (
	mic12Unit   = netMicUnit(12, false)
	mic12DUnit  = netMicUnit(12, true)
	avbToolUnit = netMicUnit(4, false)
)

// TwoBytes tells whether a model sends two data bytes for every index.
func TwoBytes(model int) bool {
	return model == ModelOctaMic || model == Model12Mic || model == Model12MicD || model == ModelAVBTool
}

func netMicUnit(mics int, dante bool) madiDecoder {
	needs := []int{12, 13, 14, 15, 21, 23, 26}
	for ch := 0; ch < mics; ch++ {
		needs = append(needs, ch)
	}
	return madiDecoder{needs, func(p map[int]int) MADIReport { return decodeNetMic(p, mics, dante) },
		func(*MADIReport, map[int]int) {}} // there is no picture of these to light
}

var netClocks = []string{"Internal", "Word clock", "MADI coaxial", "MADI optical", "AVB 1", "AVB 2", "AVB 3", "AVB 4",
	"AVB 5", "AVB 6", "AVB 7", "AVB 8", "AVB CRF"}
var netRates = []string{"44.1 kHz", "48 kHz", "88.2 kHz", "96 kHz", "176.4 kHz", "192 kHz"}

// netVolume is a headphone or line output: half dB steps in eight bits, 255 is 0 dB.
func netVolume(v int) string {
	text := fmt.Sprintf("%.1f dB", float64(LowByte(v)|(HighByte(v)&1)<<7)/2-127.5)
	if Bit(HighByte(v), 1) {
		text += ", muted"
	}
	return text
}

func decodeNetMic(p map[int]int, mics int, dante bool) MADIReport {
	r := MADIReport{Table: &MADITable{Columns: []string{"Mic", "Gain", "48V", "Jack", "Hi Z", "Phase", "AutoSet", "Group"}},
		DANames: []string{"Phones L", "Phones R"}}
	chosen, now := p[21], p[26]
	r.fact("clock", pick(netClocks, LowByte(now)&15)+", "+pick(netRates, HighByte(now)&15))
	r.fact("clock setting", pick(netClocks, LowByte(chosen)&15)+", "+pick(netRates, HighByte(chosen)&15))
	r.fact("word clock out", Either(Bit(chosen, 4), "always single speed", "follows Fs"))
	low, high := LowByte(p[23]), HighByte(p[23])
	r.lock("word clock", Bit(low, 0), Bit(high, 0))
	r.lock("MADI coaxial", Bit(low, 1), Bit(high, 1))
	r.lock("MADI optical", Bit(low, 2), Bit(high, 2))
	if dante {
		r.fact("network clock", Either(Bit(low, 6), "this unit is the leader", "follows another unit"))
		r.fact("preferred leader", OnOff(Bit(HighByte(chosen), 4)))
		r.fact("sync to external", OnOff(Bit(HighByte(chosen), 5)))
		if Bit(high, 6) {
			r.add("network audio", "muted, the clock is not in sync", "bad")
		}
	} else if _, sent := p[24]; sent {
		// Three words make one row: word clock and MADI, then AVB 1-8 on the primary port,
		// 1-8 on the secondary port, and the clock stream on both.
		lock := low | LowByte(p[24])<<7 | LowByte(p[25])<<14
		sync := high | HighByte(p[24])<<7 | HighByte(p[25])<<14
		r.lamps("AVB lock", "lock", bitsOf(lock, 3, 8)...)
		r.lamps("AVB sync", "lock", bitsOf(sync, 3, 8)...)
		r.lamps("AVB lock, secondary", "lock", bitsOf(lock, 11, 8)...)
		r.lamps("AVB sync, secondary", "lock", bitsOf(sync, 11, 8)...)
		r.lock("AVB CRF", Bit(lock, 19), Bit(sync, 19))
		r.lock("AVB CRF, secondary", Bit(lock, 20), Bit(sync, 20))
	}
	r.fact("phones", netVolume(p[14])+" / "+netVolume(p[15]))
	mode := []string{"linked", "independent", "balanced"}
	r.fact("phones mode", pick(mode, HighByte(p[15])>>2&3))
	if left, ok := p[16]; ok && mics == 4 {
		right := p[17]
		r.fact("analog out", netVolume(left)+" / "+netVolume(right))
		r.fact("analog out mode", pick(mode, HighByte(right)>>2&3))
		r.fact("analog out level", Either(Bit(HighByte(right), 4), "+19 dBu", "+4 dBu"))
		r.DANames = append(r.DANames, "Out 3", "Out 4")
	}
	if preset, ok := p[48]; ok {
		r.fact("preset", strconv.Itoa(preset&15+1)+Either(Bit(preset, 6), ", changed since", ""))
	}
	for ch := 0; ch < mics; ch++ {
		name, gain, bits := strconv.Itoa(ch+1), LowByte(p[ch]), HighByte(p[ch])
		jack, highZ := "XLR", ""
		if ch < 4 { // only the first four are combo sockets
			jack, highZ = Either(Bit(p[12], ch), "TRS", "XLR"), OnOff(Bit(p[13], ch))
		}
		group := bits >> 4 & 7
		r.Table.Rows = append(r.Table.Rows, []string{name, strconv.Itoa(gain) + " dB", OnOff(Bit(bits, 2)), jack, highZ,
			Either(Bit(bits, 3), "inverted", "normal"), OnOff(Bit(bits, 1)), Either(group == 0, "", strconv.Itoa(group))})
		r.ADNames = append(r.ADNames, "Mic "+name)
	}
	return r
}
