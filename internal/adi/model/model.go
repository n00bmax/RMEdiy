// Package model names the ADI-2 models. The configuration needs them, and so does the
// code that talks to the unit.
package model

// DeviceID is the ADI-2 model, as it stands in every message.
type DeviceID uint8

// Device IDs
const (
	DAC DeviceID = iota + 0x71
	Pro
	Pro24
)

// ADIDevices are the models by name.
var Devices = map[DeviceID]string{
	DAC:   "ADI-2 DAC",
	Pro:   "ADI-2 PRO",
	Pro24: "ADI-2 2/4",
}
