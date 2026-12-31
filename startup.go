package main

import (
	"fmt"
	"sync/atomic"

	"github.com/n00bmax/RMEdiy/internal/adi"
	"github.com/n00bmax/RMEdiy/internal/config"
	"github.com/n00bmax/RMEdiy/internal/screen"
	"gitlab.com/gomidi/midi/v2"
	"gitlab.com/gomidi/midi/v2/drivers"
	"k8s.io/klog/v2"
)

var out drivers.Out

// adiAvailable reports whether an ADI-2 was identified at startup. When it is
// false RMEdiy still runs: the TotalMix backend, the REST API and the console
// work on their own, which is what a machine with only a Fireface needs.
var adiAvailable atomic.Bool

// startConfig reads the configuration, finds the ADI-2 it does not name, and says
// in the log what RMEdiy is going to do.
func startConfig() error {
	if err := config.Load(); err != nil {
		return err
	}
	resolveADIDevice()

	// A missing ADI-2 is not fatal. A machine that only has a Fireface still
	// gets the TotalMix backend, the REST API and the console.
	_, found := adi.Devices[config.Running.ID]
	adiAvailable.Store(found)
	if found {
		config.Running.Name = adi.Devices[config.Running.ID]
		klog.Infof("ADI-2: %v (id %#x) on MIDI in %d, out %d", config.Running.Name, uint8(config.Running.ID), config.Running.InPort, config.Running.OutPort)
	} else {
		config.Running.Name = ""
		klog.Warning("No ADI-2 identified; running without it. " + adiHelpText())
	}

	klog.Infof("RMEdiator port: %v", config.Running.Rmediator.Port)

	// A build without screen capture cannot serve the "screen" colour source,
	// and ColourSource() falls back to screen for anything it does not
	// recognise - so an unset source in a default build resolves to the one
	// mode that can never work. Say so once, loudly, instead of letting the
	// sampler return an error every refresh into a log nobody reads.
	if config.Running.Sync.RGB.ColourSource() == config.RGBSourceScreen && !screen.Built {
		klog.Warningf("sync.rgb.source resolves to %q but this build has no "+
			"screen capture; set it to %q or %q, or use a binary built with "+
			"-tags screencapture",
			config.RGBSourceScreen, config.RGBSourceSignalRGB, config.RGBSourceManual)
	}

	// Bound to every interface with authorisation switched off means any host
	// on the LAN can mute channels, move faders and put SysEx on the MIDI
	// bus. That is a reasonable choice for a bench test and a bad one to
	// leave running, and it is otherwise invisible - nothing in the console
	// or the logs says the door is open.
	if config.Running.Auth.Mode == config.AuthModeOpen {
		bind := config.Running.Rmediator.IP
		if bind == "" || bind == "0.0.0.0" || bind == "::" {
			klog.Warningf("SECURITY: auth.mode=open and listening on %q - any host "+
				"on this network can control the hardware with no key. Set "+
				"auth.mode: apikey, or bind to 127.0.0.1, before leaving it up.",
				bind)
		}
	}
	klog.Infof("Sync interval: %vs, RGB sync: %v (%vms)", config.Running.Sync.Interval, config.Running.Sync.RGB.Enabled, config.Running.Sync.RGB.RefreshRate)
	for _, cfg := range config.Running.TotalMix {
		if !cfg.Enabled {
			continue
		}
		klog.Infof("TotalMix %q (%s): send %s:%d, listen :%d, meters %v",
			cfg.Name, cfg.Mode, cfg.Host, cfg.Port, cfg.ListenPort, cfg.MetersEnabled())
	}
	if !config.Running.TotalMix.AnyEnabled() {
		klog.Info("TotalMix disabled")
	}
	return nil
}

// resolveADIDevice fills in whatever the config left for us to detect. It is
// a no-op when the id and both port numbers are already set and auto is off.
func resolveADIDevice() {
	_, known := adi.Devices[config.Running.ID]
	needsPorts := config.Running.InPort < 0 || config.Running.OutPort < 0
	if known && !needsPorts && !config.Running.Auto {
		ins, outs := ListMIDIPorts()
		if in, out, moved := movedADIPorts(config.Running.ID, config.Running.InPort, config.Running.OutPort, ins, outs); moved {
			klog.Warningf("The ADI-2 is on MIDI in %d, out %d now, not on the saved in %d, out %d", in, out, config.Running.InPort, config.Running.OutPort)
			config.Running.InPort, config.Running.OutPort = in, out
		}
		return
	}
	found := DiscoverADI(true)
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
func movedADIPorts(id adi.DeviceID, in, out int, ins, outs []MIDIPort) (int, int, bool) {
	named := func(ports []MIDIPort, number int) bool {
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
		if pair, ok := matchingOutPort(port.Name, outs); ok {
			return port.Number, pair.Number, true
		}
	}
	return in, out, false
}

// adiHelpText explains what to do when no ADI-2 turned up.
func adiHelpText() string {
	return fmt.Sprintf(
		"Connect the device and leave device.id at 0 for auto detection, or set device.id to %#x (%v), %#x (%v) or %#x (%v).\nMIDI in ports:\n%vMIDI out ports:\n%v",
		uint8(adi.DAC), adi.Devices[adi.DAC],
		uint8(adi.Pro), adi.Devices[adi.Pro],
		uint8(adi.Pro24), adi.Devices[adi.Pro24],
		midi.GetInPorts(), midi.GetOutPorts())
}
