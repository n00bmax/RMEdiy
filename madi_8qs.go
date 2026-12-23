package main

import "strconv"

// Decoder for the ADI-8 QS status dump, from chapter 19.3 of its manual
// (version 1.6). Same shape as the ADI-6432's: the unit answers a status
// request with index/value pairs, and without this they are 45 hex bytes
// that mean nothing to anybody reading the device rail.
//
// Note the model id is 41h, not a neighbour of the other converters. See
// madiModels for what that cost.

const adi8QSModelID = 0x41

// MADI8QSState is one ADI-8 QS as it reports itself.
type MADI8QSState struct {
	OutputLevel    string `json:"output_level"`
	ReferenceLevel string `json:"reference_level"`

	AnalogInput  string `json:"analog_input"`
	AnalogOutput string `json:"analog_output"`
	Limiter      string `json:"limiter"`

	ClockSource string `json:"clock_source"`
	ClockRange  string `json:"clock_range"`
	ClockOut    string `json:"clock_out"`
	FollowClock bool   `json:"follow_clock"`

	DigitalInput      string `json:"digital_input"`
	AutoDevice        bool   `json:"auto_device"`
	DelayCompensation bool   `json:"delay_compensation"`
	PeakHold          string `json:"peak_hold"`
	LockKeys          bool   `json:"lock_keys"`

	// Lock says a signal is present, sync says it runs at this unit's own
	// rate. Lock without sync is the interesting case: the input is there
	// and will not play cleanly, which no single "connected" flag says.
	OptionLock bool `json:"option_lock"`
	OptionSync bool `json:"option_sync"`
	WordLock   bool `json:"word_lock"`
	WordSync   bool `json:"word_sync"`
	ADAT1Lock  bool `json:"adat1_lock"`
	ADAT1Sync  bool `json:"adat1_sync"`
	ADAT2Lock  bool `json:"adat2_lock"`
	ADAT2Sync  bool `json:"adat2_sync"`
	// One entry per AES port, 1 to 4. Lock/Sync 2 carries AES 1 and
	// Lock/Sync 3 the other three, which is why a single flag was wrong.
	AESLock []bool `json:"aes_lock"`
	AESSync []bool `json:"aes_sync"`

	TrimOut     []float64 `json:"trim_out"`
	TrimIn      []float64 `json:"trim_in"`
	MuteOutputs []bool    `json:"mute_outputs"`
}

var adi8QSAnalogIn = [5]string{"+4 dBu", "+13 dBu", "+19 dBu", "+24 dBu", "Digital input"}
var adi8QSAnalogOut = [4]string{"+4 dBu", "+13 dBu", "+19 dBu", "+24 dBu"}
var adi8QSLimiter = [4]string{"Off", "Digital", "Analog", "Analog + digital"}
var adi8QSClock = [6]string{
	"Internal 44.1 kHz", "Internal 48 kHz", "Word clock", "Option card", "AES", "ADAT",
}
var adi8QSRange = [3]string{"Single Speed", "Double Speed", "Quad Speed"}
var adi8QSPeakHold = [4]string{"Off", "Auto reset", "Manual", "Reset"}

// OPTN on the front panel is the Option slot - whatever card is fitted in
// it. On this rig that is the I64 MADI card, but the unit does not report
// which card it has, so the name must not claim one.
var adi8QSDigitalIn = [3]string{"Option card", "ADAT", "AES"}

// adi8QSLevel turns the 0..48 code into the dB figure the unit displays.
// The steps are not uniform: 4 dB down to -50, then 2 dB to -20, then 1 dB
// to 0, so a linear formula gets everything except the ends wrong.
func adi8QSLevel(v int) string {
	switch {
	case v <= 0:
		return "-inf"
	case v <= 13:
		return itoaDB(-102 + 4*v)
	case v <= 28:
		return itoaDB(-48 + 2*(v-14))
	case v <= 48:
		return itoaDB(-19 + (v - 29))
	}
	return "?"
}

func itoaDB(db int) string {
	if db == 0 {
		return "0 dB"
	}
	return strconv.Itoa(db) + " dB"
}

// trim is 4..28 in half-dB steps with 16 as unity, so -6 dB to +6 dB.
func adi8QSTrim(v int) float64 { return float64(v-16) / 2 }

func decodeADI8QS(modelID int, params map[int]int) (MADI8QSState, bool) {
	if modelID != adi8QSModelID {
		return MADI8QSState{}, false
	}
	// Setup 1-4 and the three lock/sync bytes are what carries the state.
	// A dump missing any of them is a partial reply, and reporting half a
	// panel as though it were the whole one is worse than reporting none.
	for _, need := range []int{0, 17, 18, 19, 20, 21, 22, 23, 26} {
		if _, ok := params[need]; !ok {
			return MADI8QSState{}, false
		}
	}
	set1, set2, set3, set4 := params[17], params[18], params[19], params[20]
	ls1, ls2, ls3 := params[21], params[22], params[23]

	s := MADI8QSState{
		OutputLevel:    adi8QSLevel(params[0]),
		ReferenceLevel: adi8QSLevel(params[26]),

		AnalogInput:  pick(adi8QSAnalogIn[:], (set1>>4)&0x07),
		AnalogOutput: pick(adi8QSAnalogOut[:], (set1>>2)&0x03),
		Limiter:      pick(adi8QSLimiter[:], set1&0x03),

		FollowClock: bit(set2, 6),
		ClockOut:    map[bool]string{true: "Always single speed", false: "Follows Fs"}[bit(set2, 5)],
		ClockSource: pick(adi8QSClock[:], (set2>>2)&0x07),
		ClockRange:  pick(adi8QSRange[:], set2&0x03),

		AutoDevice:        bit(set3, 6),
		DelayCompensation: bit(set3, 5),
		PeakHold:          pick(adi8QSPeakHold[:], (set3>>3)&0x03),
		DigitalInput:      pick(adi8QSDigitalIn[:], (set3>>1)&0x03),
		LockKeys:          bit(set3, 0),

		WordSync:   bit(ls1, 3),
		WordLock:   bit(ls1, 2),
		OptionSync: bit(ls1, 1),
		OptionLock: bit(ls1, 0),

		ADAT1Sync: bit(ls2, 5),
		ADAT1Lock: bit(ls2, 4),
		ADAT2Sync: bit(ls2, 3),
		ADAT2Lock: bit(ls2, 2),
		AESSync:   []bool{bit(ls2, 1), bit(ls3, 5), bit(ls3, 3), bit(ls3, 1)},
		AESLock:   []bool{bit(ls2, 0), bit(ls3, 4), bit(ls3, 2), bit(ls3, 0)},
	}
	_ = set4

	for ch := 0; ch < 8; ch++ {
		if v, ok := params[1+ch]; ok {
			s.TrimOut = append(s.TrimOut, adi8QSTrim(v))
		}
		if v, ok := params[9+ch]; ok {
			s.TrimIn = append(s.TrimIn, adi8QSTrim(v))
		}
	}
	// Mute is four bits per byte: outputs 1-4 in parameter 24, 5-8 in 25.
	for ch := 0; ch < 8; ch++ {
		reg, shift := 24, ch
		if ch >= 4 {
			reg, shift = 25, ch-4
		}
		s.MuteOutputs = append(s.MuteOutputs, bit(params[reg], shift))
	}
	return s, true
}
