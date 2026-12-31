package converters

import "slices"

var adi648Unit = madiDecoder{[]int{0, 1, 2, 3, 4, 5, 6, 0x10, 0x11, 0x12, 0x13, 0x14, 0x15, 0x16, 0x20, 0x30}, decodeADI648, (*MADIReport).panelADI648}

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
