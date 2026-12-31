package adi

import "github.com/n00bmax/RMEdiy/internal/adi/model"

// DeviceID is the ADI-2 model, as it stands in every message.
type DeviceID = model.DeviceID

const (
	DAC   = model.DAC
	Pro   = model.Pro
	Pro24 = model.Pro24
)

// Devices are the models by name.
var Devices = model.Devices
