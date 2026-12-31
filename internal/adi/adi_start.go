package adi

import (
	"fmt"
	"sync/atomic"

	"github.com/n00bmax/RMEdiy/internal/config"
	"github.com/n00bmax/RMEdiy/internal/midiport"
	"gitlab.com/gomidi/midi/v2"
	"gitlab.com/gomidi/midi/v2/drivers"
	"k8s.io/klog/v2"
)

var Out drivers.Out

// adiAvailable reports whether an ADI-2 was identified at startup. When it is
// false RMEdiy still runs: the TotalMix backend, the REST API and the console
// work on their own, which is what a machine with only a Fireface needs.
var Available atomic.Bool

// identifyADI settles which ADI-2 is used and on which ports, at the start.
func Identify() {
	resolveADIDevice()

	// A missing ADI-2 is not fatal. A machine that only has a Fireface still
	// gets the TotalMix backend, the REST API and the console.
	_, found := Devices[config.Running.ID]
	Available.Store(found)
	if found {
		config.Running.Name = Devices[config.Running.ID]
		klog.Infof("ADI-2: %v (id %#x) on MIDI in %d, out %d", config.Running.Name, uint8(config.Running.ID), config.Running.InPort, config.Running.OutPort)
	} else {
		config.Running.Name = ""
		klog.Warning("No ADI-2 identified; running without it. " + adiHelpText())
	}
}

// resolveADIDevice fills in whatever the config left for us to detect. It is
// a no-op when the id and both port numbers are already set and auto is off.
func resolveADIDevice() {
	_, known := Devices[config.Running.ID]
	needsPorts := config.Running.InPort < 0 || config.Running.OutPort < 0
	if known && !needsPorts && !config.Running.Auto {
		ins, outs := midiport.List()
		if in, out, moved := movedADIPorts(config.Running.ID, config.Running.InPort, config.Running.OutPort, ins, outs); moved {
			klog.Warningf("The ADI-2 is on MIDI in %d, out %d now, not on the saved in %d, out %d", in, out, config.Running.InPort, config.Running.OutPort)
			config.Running.InPort, config.Running.OutPort = in, out
		}
		return
	}
	found := Discover(true)
	if !found.Found {
		klog.Warningf("ADI-2 auto detection found nothing: %s", found.Detail)
		return
	}
	klog.Infof("Detected %s via %s (MIDI in %d %q, out %d %q)",
		found.Model, found.Method, found.InPort, found.InName, found.OutPort, found.OutName)
	if !known || config.Running.Auto {
		config.Running.ID = found.ID
	}
	if config.Running.InPort < 0 || config.Running.Auto {
		config.Running.InPort = found.InPort
	}
	if config.Running.OutPort < 0 || config.Running.Auto {
		config.Running.OutPort = found.OutPort
	}
}

// movedADIPorts finds the ADI-2 by name when the saved numbers no longer lead
// to it. A port number is only a place in a list that Windows builds again at
// every start, so after a restart the saved one can belong to another device.
// Saved ports stay as they are when no port carries the unit's name, because it
// can be connected through an ordinary MIDI interface.
func movedADIPorts(id DeviceID, in, out int, ins, outs []midiport.Port) (int, int, bool) {
	named := func(ports []midiport.Port, number int) bool {
		for _, port := range ports {
			if port.Number == number {
				found, ok := matchSignature(port.Name)
				return ok && found == id
			}
		}
		return false
	}
	if named(ins, in) && named(outs, out) {
		return in, out, false
	}
	for _, port := range ins {
		if found, ok := matchSignature(port.Name); !ok || found != id {
			continue
		}
		if pair, ok := midiport.MatchingOut(port.Name, outs); ok {
			return port.Number, pair.Number, true
		}
	}
	return in, out, false
}

// adiHelpText explains what to do when no ADI-2 turned up.
func adiHelpText() string {
	return fmt.Sprintf(
		"Connect the device and leave device.id at 0 for auto detection, or set device.id to %#x (%v), %#x (%v) or %#x (%v).\nMIDI in ports:\n%vMIDI out ports:\n%v",
		uint8(DAC), Devices[DAC],
		uint8(Pro), Devices[Pro],
		uint8(Pro24), Devices[Pro24],
		midi.GetInPorts(), midi.GetOutPorts())
}

// openADI opens the port to the ADI-2, if there is one.
func Open() {
	if !Available.Load() {
		return
	}
	var err error
	if Out, err = midi.OutPort(config.Running.ADI.OutPort); err != nil {
		klog.ErrorS(err, "cannot open the ADI-2 MIDI out port", "port", config.Running.ADI.OutPort)
		Available.Store(false)
	}
}

// startADI listens to the ADI-2 and asks for its settings.
func Start() {
	SetSysexBase()
	klog.Info(sysexDeviceBase)
	klog.Info(rmeSysExCommandBase)

	go SysExListener()

	if err := GetRMEStatus(); err != nil {
		// The model was identified but the port would not open - another
		// application may be holding it. Carry on so the console can report
		// what happened and still drive TotalMix.
		klog.ErrorS(err, "could not reach the ADI-2; continuing without it")
		Available.Store(false)
	}
}
