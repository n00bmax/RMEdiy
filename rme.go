package main

import (
	"fmt"
	"time"

	"gitlab.com/gomidi/midi/v2"
	"k8s.io/klog/v2"
)

var SysExHeader = []byte{0x00, 0x20, 0x0d}
var lastUpdate time.Time
var lastChange time.Time

type (
	DeviceID        uint8
	CommandID       uint8
	ParamTransfer   uint8
	RequestCommand  uint8
	ParamCommand    CommandID
	TransferCommand CommandID
)

var ADIDevices = map[DeviceID]string{
	ADI2DAC: "ADI-2 DAC",
	ADI2Pro: "ADI-2 PRO",
	ADI24:   "ADI-2 2/4",
}

type RMERequest struct {
	CommandID
	Option uint8
}

// Device IDs
const (
	ADI2DAC DeviceID = iota + 0x71
	ADI2Pro
	ADI24
)

// CommandIDs
const (
	RemoteParam ParamCommand = iota + 1
	DeviceParam
	DeviceRequest RequestCommand = iota + 1
	DeviceRequestPreset
	NameTransferToRemote TransferCommand = iota + 1
	NameTransferToDevice
	Status
)

// Parameter-Transfers
const (
	InputChannel ParamTransfer = iota
	InputEQLeftAndBassTreble
	InputEQRight
	LineOutEQChannel
	LineOutEQLeftAndBassTreble
	LineOutEQRight
	Phones12EQChannel
	Phones12EQLeftAndBassTreble
	Phones12EQRight
	Phones34EQChannel
	Phones34EQLeftAndBassTreble
	Phones34EQRight
	Device
	PresetEQChannel
	PresetEQLeftAndBassTreble
	PresetEQRight
)

type RMESysExMessage struct {
	Header [3]byte
	DeviceID
	CommandID
}

var CurrentDeviceStatusMap = map[int]map[int]int{}

func GetRMEStatus() error {
	if out == nil {
		return fmt.Errorf("no ADI-2 MIDI output port is open")
	}
	send, err := midi.SendTo(out)
	if err != nil {
		return fmt.Errorf("cannot open the ADI-2 MIDI output: %w", err)
	}
	if err := send(generateSysexStatusRequest()); err != nil {
		return fmt.Errorf("ADI-2 status request failed: %w", err)
	}
	return nil
}

// StartADIStatusPolling asks the ADI-2 for its full parameter state on a
// ticker, for as long as the process runs.
//
// This used to live inside the terminal UI's setup, so a -headless run asked
// the device once at startup and never again: every value the console, the
// API and Home Assistant served was a shadow captured at boot. A colour
// written from the console reached the hardware and then read back as the old
// one, which looked exactly like a write that had failed.
func StartADIStatusPolling() {
	if !adiAvailable {
		return
	}
	interval := time.Duration(config.Sync.Interval) * time.Second
	if interval <= 0 {
		interval = 10 * time.Second
	}
	go func() {
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for range ticker.C {
			if err := GetRMEStatus(); err != nil {
				klog.V(2).ErrorS(err, "ADI-2 status poll failed")
			}
		}
	}()
	klog.Infof("ADI-2 status polling every %v", interval)
}
func SetCurrentStatusMap(vals map[int]map[int]int) {
	klog.V(3).Info(vals)
	change := false
	for i, p := range vals {
		for k, v := range p {
			if k == 0 {
				continue
			}
			_, exists := CurrentDeviceStatusMap[i]
			if !exists {
				CurrentDeviceStatusMap[i] = make(map[int]int)
			}
			if CurrentDeviceStatusMap[i][k] != v {
				change = true
			}
			CurrentDeviceStatusMap[i][k] = v

		}
	}
	if change {
		// for k, p := range vals {
		// 	if vals[k] == nil {
		// 		continue
		// 	}
		// 	if CurrentDeviceStatusMap[p] == nil {
		// 		CurrentDeviceStatusMap[k] = make(map[int]int)
		// 	}
		// 	CurrentDeviceStatusMap[k]
		// 	maps.Copy(CurrentDeviceStatusMap[k], vals[k])
		// }
		// maps.Copy(CurrentDeviceStatusMap, vals)
		// The whole parameter map at Info level floods a headless log on every
		// SysEx frame; it is a debugging aid, not an event.
		klog.V(3).Infoln(CurrentDeviceStatusMap)
		lastChange = time.Now()
		StatusBroker.Publish(CurrentDeviceStatusMap)
	}

}
func SendCommand(channel, parameterIndex, parameterValue int) {
	var mess = []byte{}
	if channel == 12 {
		klog.V(3).Infoln(channel, parameterIndex)

		mess = append([]byte{}, rmeSysExCommandBase...)
		mess = append(mess, generateDeviceCommand(parameterIndex, parameterValue)...)

	} else if channel >= 0 && channel <= 15 {
		klog.V(3).Infoln(channel, parameterIndex)
		mess = append([]byte{}, rmeSysExCommandBase...)
		if isEQAddress(channel) {
			// EQ frequencies need the factor-of-ten flag to reach past 2047 Hz.
			mess = append(mess, generateEQCommand(channel, parameterIndex, parameterValue)...)
		} else {
			mess = append(mess, generateChannelCommand(channel, parameterIndex, parameterValue)...)
		}
	} else {
		klog.Infof("invalid parameter channel address: %d", channel)
		return
	}
	mess = append(mess, SysExClose...)

	if out == nil {
		klog.Error("cannot send to the ADI-2: no MIDI output port is open")
		return
	}
	send, err := midi.SendTo(out)
	if err != nil {
		klog.ErrorS(err, "cannot open the ADI-2 MIDI output")
		return
	}

	klog.V(3).Infof("ADI-2 SysEx % X", mess)

	// The result of the send was being discarded, so a write that never left
	// the machine looked identical to one the device applied.
	if err := send(mess); err != nil {
		klog.ErrorS(err, "ADI-2 SysEx send failed",
			"address", channel, "index", parameterIndex, "value", parameterValue)
		return
	}

	// The ADI-2 does not echo a parameter it was told to change, and the next
	// status poll can be a full interval away. Without this the console shows
	// the old value for up to ten seconds after a click, which reads as the
	// write having been ignored.
	SetCurrentStatusMap(map[int]map[int]int{channel: {parameterIndex: parameterValue}})
}
