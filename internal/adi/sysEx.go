package adi

import (
	"fmt"
	"slices"
	"sync"

	"bytes"

	"github.com/n00bmax/RMEdiy/internal/config"
	"github.com/n00bmax/RMEdiy/internal/midiport"
	"gitlab.com/gomidi/midi/v2"
	"gitlab.com/gomidi/midi/v2/drivers"
	"k8s.io/klog/v2"
)

var baseMu sync.RWMutex

var sysexBase = []byte{0xF0, 0x00, 0x20, 0x0D}

var sysexDeviceBase = []byte{}

var rmeSysExCommandBase = []byte{}

var SysExClose = []byte{0xF7}

func SetSysexBase() {
	baseMu.Lock()
	defer baseMu.Unlock()
	klog.Info(byte(config.Current().ADI.ID))
	sysexDeviceBase = slices.Concat(sysexBase, []byte{byte(config.Current().ADI.ID)})
	rmeSysExCommandBase = slices.Concat(sysexDeviceBase, []byte{0x02})
}

// bases gives how a request and a command begin. Detecting another unit changes both
// while the poll uses them. Neither slice is ever written to.
func bases() (device, command []byte) {
	baseMu.RLock()
	defer baseMu.RUnlock()
	return sysexDeviceBase, rmeSysExCommandBase
}

/* The input handle dies across sleep the same way the output one does, and
 * this side is worse: a send that fails at least logs, where a listener that
 * has stopped delivering is completely silent. The symptom is a console whose
 * every ADI-2 value is whatever it was before the machine slept - no error
 * anywhere, and indistinguishable from a device nobody has touched.
 *
 * So the listener is restartable, and StartADIStatusPolling watches whether
 * replies are still arriving.
 */
var (
	listenMu   sync.Mutex
	stopListen func()
	listenName string
)

// RestartSysExListener reopens the input port and listens again. It is also
// how the listener starts, so there is one code path rather than two.
func RestartSysExListener() error {
	listenMu.Lock()
	defer listenMu.Unlock()

	if stopListen != nil {
		stopListen()
		stopListen = nil
	}
	/* By name, not by the configured index: Windows renumbers the ports when
	 * it rebuilds the device list on wake, and gomidi puts that index in the
	 * name. Reopening a number can hand back a different device entirely. */
	want := listenName
	if want == "" {
		port, err := midi.InPort(config.Current().InPort)
		if err != nil {
			return fmt.Errorf("opening the ADI-2 MIDI in port: %w", err)
		}
		listenName = port.String()
		return listenOn(port)
	}
	ports := midi.GetInPorts()
	names := make([]string, len(ports))
	for i, port := range ports {
		names[i] = port.String()
	}
	at := midiport.FindByName(want, names)
	if at < 0 {
		return fmt.Errorf("no MIDI in port matches %q any more", want)
	}
	listenName = ports[at].String()
	return listenOn(ports[at])
}

func listenOn(in drivers.In) error {
	stop, err := midi.ListenTo(in, sysExHandler, midi.UseSysEx(), midi.SysExBufferSize(midiport.SysExBuffer))
	if err != nil {
		_ = in.Close()
		return fmt.Errorf("listening on %s: %w", in.String(), err)
	}
	// Stopping only takes the reader away. The port has to be closed as well, or the unit's
	// messages pile up in it and rtmidi prints a line for each one from the 1024th on.
	stopListen = func() { stop(); _ = in.Close() }
	klog.InfoS("listening for ADI-2 SysEx", "port", in.String())
	return nil
}

func SysExListener() {
	if err := RestartSysExListener(); err != nil {
		klog.ErrorS(err, "cannot listen for ADI-2 SysEx")
	}
}

func sysExHandlerBody(msg midi.Message, timestampms int32) {
	var bt []byte
	switch {

	case msg.GetSysEx(&bt):
		if len(bt) < 5 || !bytes.Equal(bt[:3], midiport.SysExHeader) {
			return // not from an RME device, and a panic here ends the process
		}
		switch msgByte := bytes.Clone(bt); int(msgByte[4]) {
		case 1:
			markStatusUpdate()

			klog.V(3).Infof("\ngot sysex setting device: % X\n", msgByte)

			parsedStatus := ParseStatus(msgByte[5:])
			klog.V(3).Infof("\ngot sysex setting device: %#v\n", parsedStatus)

			if len(parsedStatus) != 0 {
				go SetCurrentStatusMap(parsedStatus)

			}
		case 7:
			// The once-per-second status message. It is the only thing
			// the ADI-2 sends unprompted, so it is also the proof that
			// the listener's handle is still alive.
			markStatusUpdate()
			recordADIStatus(msgByte)
		case 5:
			// klog.Infof("\ngot sysex eq: % X\n", bt)
		}
	default:
		klog.V(2).Infof("unidentified: % X\n", bt)
		// ignore
	}
}

var sysExHandler = sysExHandlerBody

func generateSysexStatusRequest() []byte {
	// A new slice each time: two requests at once must not share one.
	device, _ := bases()
	return slices.Concat(device, []byte{0x03, 0x09}, SysExClose)
}
