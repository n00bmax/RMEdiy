package converters

import (
	"fmt"
	"strconv"
	"strings"
)

// Decoders for the converters and preamps that share the ADI-6432's SysEx
// format. Each follows the MIDI chapter of that unit's own manual. They all
// produce the same report, so the console and MCP draw any of them without
// knowing the model. The ADI-6432 and ADI-8 QS have their own structs, because
// the Hardware page draws their front panels.
//
// Only the ADI-6432 and ADI-8 QS have been tested on hardware.

const (
	ModelMSeries  = 0x32 // M-32 AD manual, 19.1; the DA units share it
	ModelDMC842   = 0x42 // DMC-842 manual, 21.1
	ModelADI642   = 0x62 // ADI-642 manual, 16.1
	ModelADI648   = 0x64 // ADI-648 manual, 15.1
	ModelMicstasy = 0x68 // Micstasy manual, 20.1
	ModelOctaMic  = 0x69 // OctaMic XTC manual, 29.1
)

// MADIReading is one named value. State is "good", "bad" or empty.
type MADIReading struct {
	Name  string `json:"name"`
	Value string `json:"value"`
	State string `json:"state,omitempty"`
}

// MADILamps is a row of flags, one per channel or port. Tone is "lock" or
// "audio".
type MADILamps struct {
	Name string `json:"name"`
	Tone string `json:"tone"`
	On   []bool `json:"on"`
}

// MADITable is the settings of each channel of a preamp.
type MADITable struct {
	Columns []string   `json:"columns"`
	Rows    [][]string `json:"rows"`
}

// MADIReport is one unit as it describes itself.
type MADIReport struct {
	// Model replaces the family name where the dump says which unit it is.
	Model   string        `json:"model,omitempty"`
	Facts   []MADIReading `json:"facts"`
	Lamps   []MADILamps   `json:"lamps,omitempty"`
	Table   *MADITable    `json:"table,omitempty"`
	Routing []MADIReading `json:"routing,omitempty"`
	// ADNames and DANames name the metered channels where "In 1" is wrong.
	ADNames []string `json:"ad_names,omitempty"`
	DANames []string `json:"da_names,omitempty"`
	// Panel is the front panel's lamps by id: "on", "off" or "flash". A lamp
	// that is missing is one the unit does not report.
	Panel map[string]string `json:"panel,omitempty"`
	// Sockets is what the unit reports about its sockets, by id.
	Sockets map[string]MADISocket `json:"sockets,omitempty"`
	// Displays is what the front's two-digit gain displays read.
	Displays []string `json:"displays,omitempty"`
}

func (r *MADIReport) fact(name, value string) { r.add(name, value, "") }
func (r *MADIReport) add(name, value, state string) {
	r.Facts = append(r.Facts, MADIReading{name, value, state})
}

func (r *MADIReport) lock(name string, lock, sync bool) {
	switch {
	case lock && sync:
		r.add(name, "locked and synced", "good")
	case lock:
		r.add(name, "locked, NOT synced", "bad")
	default:
		r.add(name, "no lock", "")
	}
}

func (r *MADIReport) lamps(name, tone string, on ...bool) {
	r.Lamps = append(r.Lamps, MADILamps{name, tone, on})
}

func Either(on bool, yes, no string) string {
	if on {
		return yes
	}
	return no
}

func bitsOf(v, first, count int) []bool {
	out := make([]bool, count)
	for i := range out {
		out[i] = Bit(v, first+i)
	}
	return out
}

var speedNames = []string{"Single Speed", "Double Speed", "Quad Speed"}
var outputLevels = []string{"+13 dBu", "+19 dBu", "+24 dBu"}
var remoteNames = []string{"Off", "DIN", "MADI"}

// activeMADI is the socket in use. In redundancy mode the unit has switched
// to the one that is not selected.
func activeMADI(optical, redundancy bool) string {
	name := Either(optical != redundancy, "Optical", "BNC")
	if redundancy {
		name += ", by redundancy"
	}
	return name
}

type madiDecoder struct {
	needs  []int // a dump without these is a partial reply
	decode func(map[int]int) MADIReport
}

var Decoders = map[int]madiDecoder{
	ModelMSeries:  {[]int{0, 1, 2, 3, 4, 5, 6}, decodeMSeries},
	ModelDMC842:   {[]int{0, 15, 16, 17, 18, 19, 20, 21, 22, 23}, decodeDMC842},
	ModelADI642:   {[]int{0, 80, 81, 82, 83, 84, 85, 86, 87}, decodeADI642},
	ModelADI648:   {[]int{0, 1, 2, 3, 4, 5, 6, 0x10, 0x11, 0x12, 0x13, 0x14, 0x15, 0x16, 0x20, 0x30}, decodeADI648},
	ModelMicstasy: {[]int{0, 23, 24, 25, 26}, decodeMicstasy},
	ModelOctaMic:  {[]int{0, 7, 13, 20, 21, 22, 24, 25}, decodeOctaMic},
}

func Decode(model int, params map[int]int) (*MADIReport, bool) {
	d, ok := Decoders[model]
	if !ok {
		return nil, false
	}
	for _, need := range d.needs {
		if _, ok := params[need]; !ok {
			return nil, false
		}
	}
	r := d.decode(params)
	r.panel(model, params)
	return &r, true
}

// decodeMSeries: M-32 and M-16, AD and DA. Table 19.3.
func decodeMSeries(p map[int]int) MADIReport {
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
	r.fact("clock", pick([]string{"Internal 44.1 kHz", "Internal 48 kHz", "Word clock", "MADI", "ADAT"}, s2>>4&7)+
		", "+pick(speedNames, s2&3))
	r.add("word clock", Either(Bit(i2, 6), "locked", "no lock"), Either(Bit(i2, 6), "good", ""))
	r.fact("word clock out", Either(Bit(s2, 3), "always single speed", "follows Fs"))
	r.fact("follow clock", OnOff(Bit(s2, 2)))
	r.fact("analog level", pick(outputLevels, s3>>5&3))
	r.fact("limiter", OnOff(Bit(s3, 4)))
	r.fact("peak hold", pick([]string{"off", "auto reset", "manual", "reset"}, s3>>2&3))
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
	// Both came with firmware 2.1.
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
	return r
}

// setupClock is the clock part of Setup 1, which the Micstasy and DMC-842 share.
func setupClock(v int) string {
	source := pick([]string{"", "Option card", "AES", "Word clock"}, v>>3&3)
	if source == "" {
		source = Either(Bit(v, 0), "Internal 48 kHz", "Internal 44.1 kHz")
	}
	return source + ", " + pick(speedNames, v>>1&3)
}

func hostLocks(r *MADIReport, v int) {
	r.lock("option card", Bit(v, 0), Bit(v, 1))
	r.lock("AES", Bit(v, 2), Bit(v, 3))
	r.lock("word clock", Bit(v, 4), Bit(v, 5))
}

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

// decodeADI642: table 16.4.
func decodeADI642(p map[int]int) MADIReport {
	s1, s2, i1, i2, i3 := p[80], p[81], p[85], p[86], p[87]
	r := MADIReport{}
	r.fact("MADI input", activeMADI(Bit(s1, 6), Bit(i1, 6)))
	r.lock("MADI", Bit(i1, 4), Bit(i2, 4))
	r.fact("MADI in", Either(Bit(i2, 5), "64ch", "56ch")+", "+Either(Bit(i2, 6), "96k", "48k")+" frame")
	r.fact("MADI out", Either(Bit(s1, 3), "64ch", "56ch")+", "+Either(Bit(s1, 4), "96k", "48k")+" frame")
	r.fact("clock", pick(adi6432Clock[:], s1&7)+", "+pick(speedNames, s2>>4&3))
	r.add("word clock", Either(Bit(i1, 5), "locked", "no lock"), Either(Bit(i1, 5), "good", ""))
	r.fact("AES in", Either(Bit(i3, 1), "192k", Either(Bit(i3, 0), "96k", "single speed")))
	r.fact("MIDI remote", pick(remoteNames, i3>>2&3))
	r.fact("serial port", strconv.Itoa(adi6432Baud[s2>>2&3])+" baud")
	switch {
	case Bit(s2, 1):
		r.fact("delay comp", fmt.Sprintf("follows the first unit, position %d", i3>>4&7+1))
	case Bit(s2, 0):
		r.fact("delay comp", "on, first unit")
	default:
		r.fact("delay comp", "off")
	}
	if p[79] == 0x49 { // 7.6: it fixes the routing, and the matrix waits unused
		r.fact("routing", "set by Auto Channel; the matrix below is not in use")
	}
	r.lamps("AES lock", "lock", bitsOf(i1, 0, 4)...)
	r.lamps("AES sync", "lock", bitsOf(i2, 0, 4)...)
	// One byte each for MADI 1-4 and 5-8. The table does not say how the
	// eight flags divide the 64 channels.
	r.lamps("MADI audio", "audio", append(bitsOf(p[82], 0, 4), bitsOf(p[83], 0, 4)...)...)
	r.lamps("AES audio", "audio", bitsOf(p[84], 0, 4)...)

	input := func(v int) (string, int) {
		switch {
		case v < 64:
			return "MADI in", v + 1
		case v < 72:
			return "AES in", v - 63
		case v == 72:
			return "muted", 0
		}
		return "unknown", 0
	}
	r.route(p, 0, 64, "MADI out", input)
	r.route(p, 64, 8, "AES out", input)
	if v, ok := p[72]; ok {
		// The right side is always the next input (7.7).
		name, n := input(v)
		last := n
		if n > 0 && v != 63 && v != 71 {
			last++
		}
		r.Routing = append(r.Routing, MADIReading{Name: "phones", Value: numbered(name, n, last)})
	}
	return r
}

func numbered(name string, from, to int) string {
	switch {
	case from == 0:
		return name
	case from == to:
		return fmt.Sprintf("%s %d", name, from)
	}
	return fmt.Sprintf("%s %d-%d", name, from, to)
}

// route lists a matrix, with consecutive outputs fed from consecutive inputs
// as one line.
func (r *MADIReport) route(p map[int]int, first, count int, out string, input func(int) (string, int)) {
	for i := 0; i < count; {
		v, ok := p[first+i]
		if !ok {
			i++
			continue
		}
		name, n := input(v)
		end := i + 1
		for end < count {
			next, ok := p[first+end]
			if !ok {
				break
			}
			step := end - i
			if n == 0 {
				step = 0 // muted has no number to count up
			}
			if nextName, m := input(next); nextName != name || m != n+step {
				break
			}
			end++
		}
		last := n
		if n > 0 {
			last = n + end - i - 1
		}
		r.Routing = append(r.Routing, MADIReading{Name: numbered(out, i+1, end), Value: numbered(name, n, last)})
		i = end
	}
}

// decodeADI648: table 1 to 3 of chapter 15.
func decodeADI648(p map[int]int) MADIReport {
	r := MADIReport{}
	r.fact("MADI input", activeMADI(p[0] == 1, p[1] == 1))
	r.lock("MADI", p[2] >= 1, p[2] == 2)
	r.fact("MADI in", Either(Bit(p[5], 0), "64ch", "56ch")+", "+Either(Bit(p[5], 1), "96k", "48k")+" frame")
	r.fact("96k frame", "MADI "+OnOff(Bit(p[0x16], 0))+", word clock "+OnOff(Bit(p[0x16], 1)))
	r.fact("clock", pick([]string{"unknown", "Internal 44.1 kHz", "Internal 48 kHz", "Word clock", "MADI", "ADAT"}, p[0x20]))
	r.add("word clock", Either(p[6] == 1, "locked", "no lock"), Either(p[6] == 1, "good", ""))
	r.fact("matrix", OnOff(p[0x30] == 1))
	lock, sync := make([]bool, 8), make([]bool, 8)
	for i := range lock {
		v := p[0x10+i/2] >> (4 * (i % 2)) & 7
		lock[i], sync[i] = v >= 1, v == 2
	}
	r.lamps("ADAT lock", "lock", lock...)
	r.lamps("ADAT sync", "lock", sync...)
	r.lamps("MADI audio", "audio", append(bitsOf(p[3], 0, 4), bitsOf(p[4], 0, 4)...)...)
	r.lamps("ADAT audio", "audio", append(bitsOf(p[0x14], 0, 4), bitsOf(p[0x15], 0, 4)...)...)
	if p[0x30] == 1 {
		// Blocks of eight channels. The manual numbers them and does not say
		// which numbers are MADI and which are ADAT.
		r.route(p, 0x40, 16, "matrix out", func(v int) (string, int) {
			if v < 16 {
				return "matrix in", v + 1
			}
			return "no input", 0
		})
	}
	return r
}

// The OctaMic XTC sends two data bytes for every index, kept here as
// low | high<<7.
func LowByte(v int) int  { return v & 0x7F }
func HighByte(v int) int { return v >> 7 & 0x7F }

var octaMicRouting = []string{"Mic 1-8", "ADAT in", "AES in", "MADI 1-8", "MADI 9-16", "MADI 17-24", "MADI 25-32", "MADI 33-40",
	"MADI 41-48", "MADI 49-56", "MADI 57-64", "Playback 1-8", "Playback 5-12", "Playback 9-16", "Playback 13-20", "Playback 17-24"}

// octaMicPhones is value table 1. It repeats: eight mono inputs, then the same
// eight as pairs.
var octaMicPhones = func() []string {
	out := []string{"Playback 1/2", "Playback 3/4"}
	block := func(name string, first, count int) {
		for i := 0; i < count; i++ {
			out = append(out, fmt.Sprintf("%s %d", name, first+i))
		}
	}
	pairs := func(name string, first, count int) {
		for i := 0; i < count; i += 2 {
			out = append(out, fmt.Sprintf("%s %d/%d", name, first+i, first+i+1))
		}
	}
	block("Mic", 1, 8)
	pairs("Mic", 1, 8)
	out = append(out, "Mic 1-8", "Mic 1-8 S")
	for _, name := range []string{"ADAT", "AES"} {
		block(name, 1, 8)
		pairs(name, 1, 8)
	}
	for first := 1; first <= 57; first += 8 {
		block("MADI", first, 8)
		pairs("MADI", first, 8)
	}
	return out
}()

// decodeOctaMic: table 29.3.
func decodeOctaMic(p map[int]int) MADIReport {
	clock, madi := p[21], p[22]
	r := MADIReport{
		Table:   &MADITable{Columns: []string{"Mic", "Gain", "48V", "Pad / Inst", "Phase", "Mute", "AutoSet", "Group"}},
		ADNames: []string{"Mic 1", "Mic 2", "Mic 3", "Mic 4", "Mic 5", "Mic 6", "Mic 7", "Mic 8"},
		DANames: []string{"Phones 1 L", "Phones 1 R", "Phones 2 L", "Phones 2 R"},
	}
	r.fact("clock", pick([]string{"Internal", "Word clock", "AES 1", "AES 2", "AES 3", "AES 4", "ADAT", "MADI"}, clock&15)+
		", "+pick([]string{"32 kHz", "44.1 kHz", "48 kHz", "64 kHz", "88.2 kHz", "96 kHz", "128 kHz", "176.4 kHz", "192 kHz"}, HighByte(clock)&15))
	r.fact("word clock out", Either(Bit(clock, 4), "always single speed", "follows Fs"))
	r.fact("word clock termination", OnOff(Bit(clock, 5)))
	lock, sync := LowByte(p[25]), HighByte(p[25])
	r.lock("word clock", Bit(lock, 0), Bit(sync, 0))
	r.lock("MADI", Bit(lock, 5), Bit(sync, 5))
	r.lock("ADAT", Bit(lock, 6), Bit(sync, 6))
	r.fact("MADI format", Either(Bit(madi, 2), "64ch", "56ch")+", "+Either(Bit(madi, 3), "48k", "96k")+" frame")
	delay := pick([]string{"off", "manual", "Auto-ID", "Auto CA"}, madi&3)
	if madi&3 != 0 {
		delay += fmt.Sprintf(", ID %d", HighByte(madi)&7+1)
	}
	r.fact("delay comp", delay)
	for i := 0; i < 2; i++ {
		vol, bal, set := p[8+3*i], p[9+3*i], p[10+3*i]
		db := float64(HighByte(vol)) + float64(LowByte(vol)&15)/10 - 65
		parts := []string{fmt.Sprintf("%.1f dB", db), "from " + pick(octaMicPhones, set&0xFF),
			Either(Bit(set, 11), "high", "low") + " level"}
		if b := LowByte(bal); b != 0 {
			parts = append(parts, fmt.Sprintf("balance %s %.2f", Either(HighByte(bal)&1 == 1, "L", "R"), float64(b)/100))
		}
		if Bit(set, 8) {
			parts = append(parts, "muted")
		}
		if inv := set >> 9 & 3; inv != 0 {
			parts = append(parts, "phase inverted "+pick([]string{"", "both", "left", "right"}, inv))
		}
		r.fact(fmt.Sprintf("phones %d", i+1), strings.Join(parts, ", "))
	}
	r.lamps("AES lock", "lock", bitsOf(lock, 1, 4)...)
	r.lamps("AES sync", "lock", bitsOf(sync, 1, 4)...)
	r.lamps("group on", "audio", bitsOf(p[24], 0, 4)...)
	r.lamps("group AutoSet", "audio", bitsOf(HighByte(p[24]), 0, 4)...)

	for i, names := range [][2]string{{"ADAT out", "ADAT 2 out"}, {"AES out", ""}, {"MADI out 1-8", "MADI out 9-16"},
		{"MADI out 17-24", "MADI out 25-32"}, {"MADI out 33-40", "MADI out 41-48"}, {"MADI out 49-56", "MADI out 57-64"},
		{"Record 9-16", "Record 17-24"}} {
		v := p[14+i]
		r.Routing = append(r.Routing, MADIReading{Name: names[0], Value: octaMicRouting[LowByte(v)&15]})
		if names[1] != "" {
			value := octaMicRouting[HighByte(v)&15]
			if i == 0 && HighByte(clock)&15 >= 3 { // above 48 kHz it takes ADAT out's source (13.2)
				value = octaMicRouting[LowByte(v)&15] + ", second half"
			}
			r.Routing = append(r.Routing, MADIReading{Name: names[1], Value: value})
		}
	}
	for ch := 0; ch < 8; ch++ {
		low, high := LowByte(p[ch]), HighByte(p[ch])
		gain := low & 0x3F
		if gain > 0 {
			gain += 9 // 0 is 0 dB, 1 is 10 dB
		}
		group := "-"
		if g := high >> 4 & 7; g > 0 {
			group = strconv.Itoa(g)
		}
		r.Table.Rows = append(r.Table.Rows, []string{strconv.Itoa(ch + 1), fmt.Sprintf("%d dB", gain),
			OnOff(Bit(high, 2)), Either(ch < 4, "pad ", "inst ") + OnOff(Bit(high, 3)),
			Either(Bit(low, 6), "inverted", "normal"), OnOff(Bit(high, 0)), OnOff(Bit(high, 1)), group})
	}
	return r
}

func OnOff(on bool) string {
	if on {
		return "on"
	}
	return "off"
}
