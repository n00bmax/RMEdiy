package converters

import (
	"fmt"
	"strconv"
)

var adi642Unit = madiDecoder{[]int{0, 80, 81, 82, 83, 84, 85, 86, 87}, decodeADI642, (*MADIReport).panelADI642}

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
