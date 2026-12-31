package converters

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

// panelHost is the block on the right of the Micstasy and DMC-842.
func (r *MADIReport) panelHost(s1, locks int) {
	r.oneOf(s1>>5&3, "level-13", "level-19", "level-24")
	source := s1 >> 3 & 3
	r.lamp("clock-int", source == 0)
	r.inputClockLamp("clock-optn", source == 1, source == 0, Bit(locks, 0), Bit(locks, 1))
	r.inputClockLamp("clock-aes", source == 2, source == 0, Bit(locks, 2), Bit(locks, 3))
	r.inputClockLamp("clock-wck", source == 3, source == 0, Bit(locks, 4), Bit(locks, 5))
	r.lamp("clock-48", source == 0 && Bit(s1, 0))
	r.lamp("clock-441", source == 0 && !Bit(s1, 0))
	r.oneOf(s1>>1&3, "", "speed-ds", "speed-qs")
	r.wordSocket(source == 3, Bit(locks, 4))
	r.lockSocket("aes-io", Bit(locks, 2), Bit(locks, 3))
}
