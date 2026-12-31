package main

import (
	"fmt"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/n00bmax/RMEdiy/internal/adi"
	"gitlab.com/gomidi/midi/v2"
	"gitlab.com/gomidi/midi/v2/drivers"
	"k8s.io/klog/v2"
)

// Device discovery for the ADI-2 family.
//
// Two signals are used, in order of confidence:
//
//  1. The MIDI port name. RME's class compliant and driver ports carry the
//     model in their name ("ADI-2 Pro", "ADI-2/4 Pro SE"), which identifies
//     both the port pair and the SysEx device id without touching the wire.
//  2. A SysEx probe. A status request is addressed to each candidate id and
//     the device answers only to its own, so whichever reply arrives names the
//     real device. This covers ports that are named just "ADI-2", or anything
//     generic like "USB MIDI Interface".
//
// Discovery runs when device.id is 0 (or device.auto is set), so a fresh
// config.yaml needs no MIDI port numbers at all.

// adiSignatures maps a lower-cased MIDI port name fragment to a device id.
// Order matters: the most specific model name has to win, because "ADI-2/4
// Pro SE" also contains "pro".
var adiSignatures = []struct {
	match string
	id    adi.DeviceID
}{
	{"adi-2/4 pro se", adi.Pro24},
	{"adi-2/4 pro", adi.Pro24},
	{"adi-2/4", adi.Pro24},
	{"adi-2 pro", adi.Pro},
	{"adi 2 pro", adi.Pro},
	{"adi-2 dac", adi.DAC},
	{"adi 2 dac", adi.DAC},
}

// MIDIPort describes one port for the setup UI.
type MIDIPort struct {
	Number int    `json:"number"`
	Name   string `json:"name"`
	Match  bool   `json:"match"`
}

// ADIDiscovery is the outcome of a discovery pass.
type ADIDiscovery struct {
	Found    bool         `json:"found"`
	ID       adi.DeviceID `json:"id"`
	Model    string       `json:"model"`
	InPort   int          `json:"midi_port_in"`
	OutPort  int          `json:"midi_port_out"`
	InName   string       `json:"midi_in_name"`
	OutName  string       `json:"midi_out_name"`
	Method   string       `json:"method"`
	Inputs   []MIDIPort   `json:"inputs"`
	Outputs  []MIDIPort   `json:"outputs"`
	Detail   string       `json:"detail"`
	Detected time.Time    `json:"detected_at,omitzero"`
}

var (
	lastDiscovery   ADIDiscovery
	lastDiscoveryMu sync.RWMutex
)

// LastDiscovery returns the most recent discovery result for the API.
func LastDiscovery() ADIDiscovery {
	lastDiscoveryMu.RLock()
	defer lastDiscoveryMu.RUnlock()
	return lastDiscovery
}

// ListMIDIPorts enumerates the ports, flagging the ones that look like an
// RME device. Used by the setup UI so port numbers can be picked from a list
// rather than guessed.
func ListMIDIPorts() ([]MIDIPort, []MIDIPort) {
	var ins, outs []MIDIPort
	for _, port := range midi.GetInPorts() {
		name := port.String()
		ins = append(ins, MIDIPort{Number: port.Number(), Name: name, Match: looksLikeRME(name)})
	}
	for _, port := range midi.GetOutPorts() {
		name := port.String()
		outs = append(outs, MIDIPort{Number: port.Number(), Name: name, Match: looksLikeRME(name)})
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

func looksLikeRME(name string) bool {
	lower := strings.ToLower(name)
	for _, family := range rmeFamilies {
		if strings.Contains(lower, family) {
			return true
		}
	}
	return false
}

// matchSignature returns the device id a port name implies, and whether the
// name identified the model outright.
func matchSignature(name string) (adi.DeviceID, bool) {
	lower := strings.ToLower(name)
	for _, sig := range adiSignatures {
		if strings.Contains(lower, sig.match) {
			return sig.id, true
		}
	}
	return 0, false
}

// DiscoverADI looks for an ADI-2 on the MIDI ports. probe controls whether it
// is allowed to put a status request on the wire when port names alone are not
// conclusive.
func DiscoverADI(probe bool) ADIDiscovery {
	result := ADIDiscovery{InPort: -1, OutPort: -1, Detected: time.Now()}
	result.Inputs, result.Outputs = ListMIDIPorts()

	if len(result.Inputs) == 0 || len(result.Outputs) == 0 {
		result.Detail = "no MIDI ports are available"
		rememberDiscovery(result)
		return result
	}

	// Pass one: a port name that names the model.
	for _, in := range result.Inputs {
		id, ok := matchSignature(in.Name)
		if !ok {
			continue
		}
		out, found := matchingOutPort(in.Name, result.Outputs)
		if !found {
			continue
		}
		result.Found = true
		result.ID = id
		result.Model = adi.Devices[id]
		result.InPort, result.InName = in.Number, in.Name
		result.OutPort, result.OutName = out.Number, out.Name
		result.Method = "port name"
		result.Detail = fmt.Sprintf("matched %q", in.Name)
		rememberDiscovery(result)
		return result
	}

	if !probe {
		result.Detail = "no MIDI port name identified an ADI-2"
		rememberDiscovery(result)
		return result
	}

	// Pass two: ask. Candidate ports are the RME-looking ones first, then
	// everything else, because a generic USB MIDI adapter can be in front of
	// an ADI-2 too.
	for _, in := range orderCandidates(result.Inputs) {
		out, found := matchingOutPort(in.Name, result.Outputs)
		if !found {
			continue
		}
		id, ok := probeADI(in.Number, out.Number)
		if !ok {
			continue
		}
		result.Found = true
		result.ID = id
		result.Model = adi.Devices[id]
		result.InPort, result.InName = in.Number, in.Name
		result.OutPort, result.OutName = out.Number, out.Name
		result.Method = "sysex probe"
		result.Detail = fmt.Sprintf("device answered on %q", in.Name)
		rememberDiscovery(result)
		return result
	}

	result.Detail = "no device answered a SysEx status request"
	rememberDiscovery(result)
	return result
}

func rememberDiscovery(result ADIDiscovery) {
	lastDiscoveryMu.Lock()
	lastDiscovery = result
	lastDiscoveryMu.Unlock()
}

// orderCandidates puts RME-looking ports first while keeping the rest.
func orderCandidates(ports []MIDIPort) []MIDIPort {
	ordered := make([]MIDIPort, 0, len(ports))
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
func matchingOutPort(inName string, outs []MIDIPort) (MIDIPort, bool) {
	best := MIDIPort{Number: -1}
	bestScore := 0
	target := normalizePortName(inName)
	for _, out := range outs {
		score := portNameScore(target, normalizePortName(out.Name))
		if score > bestScore {
			best, bestScore = out, score
		}
	}
	return best, bestScore > 0
}

// shownPortName is a port's name for people: as the system writes it, without
// the number gomidi adds.
func shownPortName(name string) string {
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
func normalizePortName(name string) string {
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

// probeADI sends a status request for each known device id and waits for an
// answer. An ADI-2 ignores requests addressed to a different id, so the reply
// identifies the device: the id sits at byte 3 of the SysEx payload, after the
// 00 20 0D manufacturer header and before the command byte.
func probeADI(inPort, outPort int) (adi.DeviceID, bool) {
	in, err := midi.InPort(inPort)
	if err != nil {
		klog.V(3).Infof("discovery: cannot open MIDI in %d: %v", inPort, err)
		return 0, false
	}
	defer in.Close()
	out, err := midi.OutPort(outPort)
	if err != nil {
		klog.V(3).Infof("discovery: cannot open MIDI out %d: %v", outPort, err)
		return 0, false
	}
	defer out.Close()

	answer := make(chan adi.DeviceID, 1)
	stop, err := in.Listen(func(msg []byte, _ int32) {
		id, ok := deviceIDFromSysEx(msg)
		if !ok {
			return
		}
		select {
		case answer <- id:
		default:
		}
	}, drivers.ListenConfig{SysEx: true, SysExBufferSize: sysExBuffer})
	if err != nil {
		klog.V(3).Infof("discovery: cannot listen on MIDI in %d: %v", inPort, err)
		return 0, false
	}
	defer stop()

	for id := range adi.Devices {
		if err := out.Send(statusRequestFor(id)); err != nil {
			klog.V(3).Infof("discovery: send to MIDI out %d failed: %v", outPort, err)
			continue
		}
		select {
		case found := <-answer:
			return found, true
		case <-time.After(250 * time.Millisecond):
		}
	}
	// A reply can still land after the last request's window.
	select {
	case found := <-answer:
		return found, true
	case <-time.After(250 * time.Millisecond):
		return 0, false
	}
}

// deviceIDFromSysEx pulls the device id out of an RME SysEx reply. The driver
// hands over the payload without the F0/F7 framing, so byte 0 starts the
// 00 20 0D manufacturer header.
func deviceIDFromSysEx(msg []byte) (adi.DeviceID, bool) {
	if len(msg) < 5 {
		return 0, false
	}
	start := 0
	if msg[0] == 0xF0 {
		start = 1
	}
	if len(msg) < start+5 {
		return 0, false
	}
	if msg[start] != SysExHeader[0] || msg[start+1] != SysExHeader[1] || msg[start+2] != SysExHeader[2] {
		return 0, false
	}
	id := adi.DeviceID(msg[start+3])
	if _, known := adi.Devices[id]; !known {
		return 0, false
	}
	return id, true
}

// statusRequestFor builds the "send me your status" SysEx for one device id,
// independent of the globals the running device uses.
func statusRequestFor(id adi.DeviceID) []byte {
	message := append([]byte{}, sysexBase...)
	message = append(message, byte(id), byte(0x03), byte(0x09))
	return append(message, SysExClose...)
}
