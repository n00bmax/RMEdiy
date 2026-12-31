package midiport

import (
	"strconv"
	"strings"

	"gitlab.com/gomidi/midi/v2"
)

// sysExBuffer sizes every MIDI listener, MADI and ADI-2 alike. gomidi writes
// SysEx into a fixed buffer with no bounds check, so a message one byte
// longer than it panics inside the MIDI callback thread - where nothing
// of ours runs yet and nothing can recover - and takes the whole server
// down. The level poller had 512, enough while one unit answered; the
// rescan that found the second converter brought a status dump past it
// and the process died with "index out of range [512] with length 512".
// A Premium Line parameter dump is two bytes per parameter, so 8 KiB is
// an order of magnitude past any of them, for 8 KiB of memory. The ADI-2
// listener used gomidi's unstated 1024 default and the discovery probe
// 1024 by hand; neither has overflowed, but a port can carry another
// unit's traffic, so every listener gets the same room.
const SysExBuffer = 8192

// SysExHeader is RME's manufacturer number, which every one of its messages begins with.
var SysExHeader = []byte{0x00, 0x20, 0x0d}

// MIDIPort describes one port for the setup UI.
type Port struct {
	Number int    `json:"number"`
	Name   string `json:"name"`
	Match  bool   `json:"match"`
}

// ListMIDIPorts enumerates the ports, flagging the ones that look like an
// RME device. Used by the setup UI so port numbers can be picked from a list
// rather than guessed.
func List() ([]Port, []Port) {
	var ins, outs []Port
	for _, port := range midi.GetInPorts() {
		name := port.String()
		ins = append(ins, Port{Number: port.Number(), Name: name, Match: LooksLikeRME(name)})
	}
	for _, port := range midi.GetOutPorts() {
		name := port.String()
		outs = append(outs, Port{Number: port.Number(), Name: name, Match: LooksLikeRME(name)})
	}
	return ins, outs
}

// rmeFamilies are the name fragments RME hardware shows up under. Used only
// to order and flag candidates, never to decide the SysEx device id.
var rmeFamilies = []string{
	"adi-2", "adi 2", "fireface", "rme",
	"ufx", "ucx", "uc ", "babyface", "digiface", "madiface", "hdsp", "fface",
	"octamic",
}

func LooksLikeRME(name string) bool {
	lower := strings.ToLower(name)
	for _, family := range rmeFamilies {
		if strings.Contains(lower, family) {
			return true
		}
	}
	return false
}

// orderCandidates puts RME-looking ports first while keeping the rest.
func Candidates(ports []Port) []Port {
	ordered := make([]Port, 0, len(ports))
	for _, port := range ports {
		if port.Match {
			ordered = append(ordered, port)
		}
	}
	for _, port := range ports {
		if !port.Match {
			ordered = append(ordered, port)
		}
	}
	return ordered
}

// matchingOutPort finds the output that belongs with an input. Host MIDI
// stacks name the two sides of one device almost identically, so the best
// scoring name wins.
//
// There is no positional fallback on purpose. The two lists are not aligned -
// on Windows the output list usually starts with "Microsoft GS Wavetable
// Synth", so guessing by index would happily aim an ADI-2 SysEx stream at a
// software synth. No name match means no answer, and the caller moves on.
func MatchingOut(inName string, outs []Port) (Port, bool) {
	best := Port{Number: -1}
	bestScore := 0
	target := Normalize(inName)
	for _, out := range outs {
		score := portNameScore(target, Normalize(out.Name))
		if score > bestScore {
			best, bestScore = out, score
		}
	}
	return best, bestScore > 0
}

// shownPortName is a port's name for people: as the system writes it, without
// the number gomidi adds.
func Shown(name string) string {
	fields := strings.Fields(name)
	if n := len(fields); n > 2 {
		_, last := strconv.Atoi(fields[n-1])
		_, before := strconv.Atoi(fields[n-2])
		if last == nil && before == nil {
			fields = fields[:n-1]
		}
	}
	return strings.Join(fields, " ")
}

// normalizePortName strips the decoration host MIDI stacks add, so the two
// sides of one device compare equal:
//
//	"ADI-2 Pro Midi Port 1 4"  (in)  -> "adi-2 pro midi port 1"
//	"ADI-2 Pro Midi Port 1 5"  (out) -> "adi-2 pro midi port 1"
//
// That trailing number is the port index gomidi appends to every name, and it
// differs between the input and output lists. A leading "2- " index that
// Windows adds for a second instance of a device is dropped too, as are the
// IN/OUT direction words some drivers include.
func Normalize(name string) string {
	lower := strings.ToLower(strings.TrimSpace(name))
	if dash := strings.Index(lower, "- "); dash > 0 && dash <= 3 {
		lower = lower[dash+2:]
	}
	fields := strings.Fields(lower)
	if len(fields) > 1 {
		if _, err := strconv.Atoi(fields[len(fields)-1]); err == nil {
			fields = fields[:len(fields)-1]
		}
	}
	lower = strings.Join(fields, " ")
	for _, word := range []string{" input", " output", " in", " out", "midiin", "midiout"} {
		lower = strings.ReplaceAll(lower, word, "")
	}
	return strings.Join(strings.Fields(lower), " ")
}

func portNameScore(a, b string) int {
	switch {
	case a == "" || b == "":
		return 0
	case a == b:
		return 3
	case strings.Contains(a, b) || strings.Contains(b, a):
		return 2
	default:
		return 0
	}
}

// matchOutPortName finds the port that is the same device as want, ignoring
// the index gomidi appends to every name. It returns -1 rather than a guess:
// there is deliberately no positional fallback, because the index is the one
// thing known to have moved, and an earlier version of the discovery code
// happily paired the ADI-2 with "Microsoft GS Wavetable Synth" by position.
// A synth accepts SysEx and silently discards it, so the wrong answer here
// looks exactly like a working port.
func FindByName(want string, names []string) int {
	target := Normalize(want)
	if target == "" {
		return -1
	}
	for i, name := range names {
		if Normalize(name) == target {
			return i
		}
	}
	return -1
}
