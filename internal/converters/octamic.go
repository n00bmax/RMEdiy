package converters

import (
	"fmt"
	"strconv"
	"strings"
)

// The OctaMic XTC sends two data bytes for every index, kept here as
// low | high<<7.
func LowByte(v int) int { return v & 0x7F }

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

var octamicUnit = madiDecoder{[]int{0, 7, 13, 20, 21, 22, 24, 25}, decodeOctaMic, (*MADIReport).panelOctaMic}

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
