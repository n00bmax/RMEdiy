package desk

import (
	"github.com/n00bmax/RMEdiy/internal/madi"
	"github.com/n00bmax/RMEdiy/internal/totalmix"
)

// meterSnapshot is the one place a meter map is assembled: TotalMix's
// channels plus every polled converter's. The hub and the REST endpoint both
// read it, because they each built their own and only the hub's learned
// about the converters - so the websocket carried an ADI-8 QS input and
// GET /api/totalmix/meters did not, for the same device at the same moment.
func Meters(device *totalmix.Service) map[string]float32 {
	var meters map[string]float32
	if device != nil {
		meters = device.Meters()
	}
	if meters == nil {
		meters = map[string]float32{}
	}
	madi.AddMeters(meters)
	return meters
}
