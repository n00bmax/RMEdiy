package adi

import (
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/n00bmax/RMEdiy/internal/midiport"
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
	id    DeviceID
}{
	{"adi-2/4 pro se", Pro24},
	{"adi-2/4 pro", Pro24},
	{"adi-2/4", Pro24},
	{"adi-2 pro", Pro},
	{"adi 2 pro", Pro},
	{"adi-2 dac", DAC},
	{"adi 2 dac", DAC},
}

// ADIDiscovery is the outcome of a discovery pass.
type ADIDiscovery struct {
	Found    bool            `json:"found"`
	ID       DeviceID        `json:"id"`
	Model    string          `json:"model"`
	InPort   int             `json:"midi_port_in"`
	OutPort  int             `json:"midi_port_out"`
	InName   string          `json:"midi_in_name"`
	OutName  string          `json:"midi_out_name"`
	Method   string          `json:"method"`
	Inputs   []midiport.Port `json:"inputs"`
	Outputs  []midiport.Port `json:"outputs"`
	Detail   string          `json:"detail"`
	Detected time.Time       `json:"detected_at,omitzero"`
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

// matchSignature returns the device id a port name implies, and whether the
// name identified the model outright.
func matchSignature(name string) (DeviceID, bool) {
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
func Discover(probe bool) ADIDiscovery {
	result := ADIDiscovery{InPort: -1, OutPort: -1, Detected: time.Now()}
	result.Inputs, result.Outputs = midiport.List()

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
		out, found := midiport.MatchingOut(in.Name, result.Outputs)
		if !found {
			continue
		}
		result.Found = true
		result.ID = id
		result.Model = Devices[id]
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
	for _, in := range midiport.Candidates(result.Inputs) {
		out, found := midiport.MatchingOut(in.Name, result.Outputs)
		if !found {
			continue
		}
		id, ok := probeADI(in.Number, out.Number)
		if !ok {
			continue
		}
		result.Found = true
		result.ID = id
		result.Model = Devices[id]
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

// probeADI sends a status request for each known device id and waits for an
// answer. An ADI-2 ignores requests addressed to a different id, so the reply
// identifies the device: the id sits at byte 3 of the SysEx payload, after the
// 00 20 0D manufacturer header and before the command byte.
func probeADI(inPort, outPort int) (DeviceID, bool) {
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

	answer := make(chan DeviceID, 1)
	stop, err := in.Listen(func(msg []byte, _ int32) {
		id, ok := deviceIDFromSysEx(msg)
		if !ok {
			return
		}
		select {
		case answer <- id:
		default:
		}
	}, drivers.ListenConfig{SysEx: true, SysExBufferSize: midiport.SysExBuffer})
	if err != nil {
		klog.V(3).Infof("discovery: cannot listen on MIDI in %d: %v", inPort, err)
		return 0, false
	}
	defer stop()

	for id := range Devices {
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
func deviceIDFromSysEx(msg []byte) (DeviceID, bool) {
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
	if msg[start] != midiport.SysExHeader[0] || msg[start+1] != midiport.SysExHeader[1] || msg[start+2] != midiport.SysExHeader[2] {
		return 0, false
	}
	id := DeviceID(msg[start+3])
	if _, known := Devices[id]; !known {
		return 0, false
	}
	return id, true
}

// statusRequestFor builds the "send me your status" SysEx for one device id,
// independent of the globals the running device uses.
func statusRequestFor(id DeviceID) []byte {
	message := append([]byte{}, sysexBase...)
	message = append(message, byte(id), byte(0x03), byte(0x09))
	return append(message, SysExClose...)
}
