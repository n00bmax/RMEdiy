package converters

/*
The ADI-6432's SysEx parameter table, decoded.

RME publish it in the unit's manual, chapter 17.4: 37 parameters, where the
first five are packed bitfields and the remaining 32 are four-bit groups of
per-channel flags. `parseMADIParameters` keeps the raw index/value pairs
because the meaning is per model and RME have not published a table for
every one of them - but for model 0x63 the table exists, so there is no
reason to make a person read hex.

What the unit reports is deliberately the whole front panel: the manual says
"upon request the CPU will report the complete device status. This includes
all controls and LEDs on the front plate." So this decode is what the panel
is showing, and the console can draw it.
*/

// adi6432ModelID is the Model ID byte RME assign the ADI-6432.
const adi6432ModelID = 0x63

// Shared by both decoders. They were closures inside decodeADI6432 until the
// ADI-8 QS needed the same two.
func Bit(v, n int) bool { return v&(1<<n) != 0 }

// pick names a coded value, and says so rather than guessing when the code is
// outside the table - a clock select of 7 against a six-entry list would
// otherwise panic, and RME leave codes spare.
func pick(list []string, i int) string {
	if i < 0 || i >= len(list) {
		return "unknown"
	}
	return list[i]
}

// MADI6432State is one ADI-6432's decoded status.
type MADI6432State struct {
	// settings byte 1 (parameter 0) - what the buttons are set to
	MADIInput  string `json:"madi_input"`  // BNC | Optical
	MADIFrame  string `json:"madi_frame"`  // 48k | 96k
	MADIFormat string `json:"madi_format"` // 56ch | 64ch
	LockKeys   bool   `json:"lock_keys"`
	SerialBaud int    `json:"serial_baud"`

	// settings byte 2 (parameter 1) - the clock section
	ClockSource string `json:"clock_source"` // Internal 44.1 kHz | Internal 48 kHz | AES | MADI | Word clock
	ClockRange  string `json:"clock_range"`  // Single Speed | Double Speed | Quad Speed

	// info byte 1 (parameter 2) - the MADI and AES input state
	Redundancy  bool   `json:"redundancy"`   // the documented "MADI input override"
	ActiveInput string `json:"active_input"` // what is really in use once redundancy is applied
	MADILock    bool   `json:"madi_lock"`
	MADISync    bool   `json:"madi_sync"`
	MADIIn96k   bool   `json:"madi_in_96k_frame"`
	MADIIn64ch  bool   `json:"madi_in_64ch"`
	AESIn192k   bool   `json:"aes_in_192k"`
	AESIn96k    bool   `json:"aes_in_96k"`

	// info byte 2 (parameter 3) - word clock
	WordLock bool `json:"word_lock"`
	Word192k bool `json:"word_192k"`
	Word96k  bool `json:"word_96k"`

	// info byte 3 (parameter 4) - MIDI and the serial port
	MIDIInDIN  bool   `json:"midi_in_din"`
	MIDIInMADI bool   `json:"midi_in_madi"`
	COMRx      bool   `json:"com_rx"`
	COMTx      bool   `json:"com_tx"`
	MIDIRemote string `json:"midi_remote"` // Off | DIN | MADI

	// Per-channel flags, 32 each. MADI audio is one flag per stereo pair, so
	// index 0 is channels 1/2; the AES rows are one flag per AES port, each
	// of which also carries two channels.
	MADIAudio []bool `json:"madi_audio"`
	AESLock   []bool `json:"aes_lock"`
	AESSync   []bool `json:"aes_sync"`
	AESAudio  []bool `json:"aes_audio"`
}

var adi6432Baud = [4]int{9600, 19200, 115200, 38400}

var adi6432Clock = [5]string{
	"Internal 44.1 kHz", "Internal 48 kHz", "AES", "MADI", "Word clock",
}

var adi6432Range = [3]string{"Single Speed", "Double Speed", "Quad Speed"}

// DecodeADI6432 turns a value response into named state. It reports false
// when the dump is not an ADI-6432's or is too short to be one: the five
// packed bytes are what everything else is derived from, so a partial reply
// is no better than none.
func DecodeADI6432(modelID int, params map[int]int) (MADI6432State, bool) {
	if modelID != adi6432ModelID || params == nil {
		return MADI6432State{}, false
	}
	for i := 0; i <= 4; i++ {
		if _, ok := params[i]; !ok {
			return MADI6432State{}, false
		}
	}
	set1, set2 := params[0], params[1]
	info1, info2, info3 := params[2], params[3], params[4]

	s := MADI6432State{
		MADIFrame:  map[bool]string{true: "96k", false: "48k"}[Bit(set1, 5)],
		MADIFormat: map[bool]string{true: "64ch", false: "56ch"}[Bit(set1, 4)],
		LockKeys:   Bit(set1, 2),
		SerialBaud: adi6432Baud[set1&0x03],

		ClockSource: pick(adi6432Clock[:], (set2>>4)&0x07),
		ClockRange:  pick(adi6432Range[:], set2&0x03),

		Redundancy: Bit(info1, 6),
		MADILock:   Bit(info1, 5),
		MADISync:   Bit(info1, 4),
		MADIIn96k:  Bit(info1, 3),
		MADIIn64ch: Bit(info1, 2),
		AESIn192k:  Bit(info1, 1),
		AESIn96k:   Bit(info1, 0),

		WordLock: Bit(info2, 6),
		Word192k: Bit(info2, 5),
		Word96k:  Bit(info2, 4),

		MIDIInDIN:  Bit(info3, 5),
		MIDIInMADI: Bit(info3, 4),
		COMRx:      Bit(info3, 3),
		COMTx:      Bit(info3, 2),
		MIDIRemote: pick([]string{"Off", "DIN", "MADI"}, info3&0x03),

		MADIAudio: adi6432Flags(params, 5),
		AESLock:   adi6432Flags(params, 13),
		AESSync:   adi6432Flags(params, 21),
		AESAudio:  adi6432Flags(params, 29),
	}

	// Which socket is carrying the signal. The select button says one thing;
	// in redundancy mode the unit has quietly switched to the other, and the
	// manual's table in 17.3 is the exclusive-or of the two. Reporting the
	// button alone would name the wrong cable in the one case where somebody
	// urgently needs to know which cable is live.
	selected := "BNC"
	if Bit(set1, 6) {
		selected = "Optical"
	}
	s.MADIInput = selected
	s.ActiveInput = selected
	if s.Redundancy {
		if selected == "BNC" {
			s.ActiveInput = "Optical"
		} else {
			s.ActiveInput = "BNC"
		}
	}
	return s, true
}

// adi6432Flags unpacks eight consecutive parameters of four bits each into
// the 32 flags they describe. A parameter the dump did not carry reads as
// all-clear rather than dropping the ones after it, so the indices of the
// flags that did arrive stay correct.
func adi6432Flags(params map[int]int, first int) []bool {
	out := make([]bool, 32)
	for group := 0; group < 8; group++ {
		v := params[first+group]
		for b := 0; b < 4; b++ {
			out[group*4+b] = v&(1<<b) != 0
		}
	}
	return out
}
