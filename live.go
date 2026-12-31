package main

import (
	"net/http"

	"github.com/n00bmax/RMEdiy/internal/adi"
	"github.com/n00bmax/RMEdiy/internal/config"
	"github.com/n00bmax/RMEdiy/internal/hub"
	"github.com/n00bmax/RMEdiy/internal/madi"
	"github.com/n00bmax/RMEdiy/internal/totalmix"
)

// describeState tells the hub what a page can be told, and where to read it. The levels
// come first, because they are the only ones where a few milliseconds show.
func describeState(h *hub.Hub) {
	h.Version = AssetVersion
	h.MayRead = func(r *http.Request) bool {
		return !config.Current().Auth.RequireAuthForReads || sameOrigin(r)
	}

	// The main pair of the other desks, for the Overview.
	h.Feed(hub.Feed{Name: "monitors", Always: true,
		Wants: func(o hub.Options, _ hub.Shown) bool { return o.Monitors },
		Data: func(hub.Shown) interface{} {
			desks := totalmix.Services()
			if len(desks) < 2 {
				return nil
			}
			pairs := make(map[string]totalmix.MonitorPair, len(desks)-1)
			for _, desk := range desks[1:] {
				pairs[desk.ID()] = desk.MonitorPair()
			}
			return pairs
		}})
	h.Feed(hub.Feed{Name: hub.RMS,
		Wants: func(_ hub.Options, s hub.Shown) bool { return s.RMS },
		Data:  func(hub.Shown) interface{} { return totalmix.Main.RmsSnapshot() }})
	h.Feed(hub.Feed{Name: hub.Pre,
		Wants: func(_ hub.Options, s hub.Shown) bool { return s.Pre },
		Data:  func(hub.Shown) interface{} { return totalmix.Main.PreSnapshot() }})
	h.Feed(hub.Feed{Name: hub.Audio, PerPage: true,
		Wants: func(_ hub.Options, s hub.Shown) bool { return s.Any() },
		Data:  func(s hub.Shown) interface{} { return audioMeter.Frame().only(s) }})

	// desk is a topic that needs TotalMix.
	desk := func(read func() interface{}) func() (interface{}, bool) {
		return func() (interface{}, bool) {
			if totalmix.Main == nil {
				return nil, false
			}
			return read(), true
		}
	}
	// A converter's meters go out in the same frame as TotalMix's, keyed the same way.
	// Every element that can draw a TotalMix channel can then draw an ADI-8 QS input.
	h.Topic(hub.Meters, desk(func() interface{} { return meterSnapshot(totalmix.Main) }), nil)
	h.Topic(hub.Holds, func() (interface{}, bool) {
		if totalmix.Main == nil || totalmix.Main.Config().HoldListenPort <= 0 {
			return nil, false
		}
		return totalmix.Main.Holds(), true
	}, nil)
	h.Topic(hub.Status, func() (interface{}, bool) { return apiStatusPayload(), true }, nil)
	h.Topic(hub.MADI, func() (interface{}, bool) { return madi.LastMADIScan(), true }, nil)
	h.Topic(hub.Channels, desk(func() interface{} { return totalmix.Main.Channels() }), nil)
	h.Topic(hub.Sends, desk(func() interface{} { return totalmix.Main.Sends() }),
		func(keys map[string]struct{}) (interface{}, bool) {
			if totalmix.Main == nil {
				return nil, false
			}
			return totalmix.Main.SendsFor(keys), true
		})
	h.Topic(hub.Controls, desk(func() interface{} { return totalmix.Main.Controls("") }),
		func(keys map[string]struct{}) (interface{}, bool) {
			if totalmix.Main == nil {
				return nil, false
			}
			return totalmix.Main.ControlsFor(keys), true
		})
	h.Topic(hub.ADI, func() (interface{}, bool) { return adi.StatusSnapshot(), true }, nil)
	h.Topic(hub.Speakers, func() (interface{}, bool) {
		if totalmix.Main == nil || !totalmix.Main.Enabled() {
			return nil, false
		}
		view, err := speakerView(totalmix.Main)
		return view, err == nil
	}, nil)
}

// watchADI passes on every change of the ADI-2's settings.
func watchADI() {
	for range adi.StatusBroker.Subscribe() {
		hub.Invalidate(hub.ADI)
	}
}

// meterSnapshot is the one place a meter map is assembled: TotalMix's
// channels plus every polled converter's. The hub and the REST endpoint both
// read it, because they each built their own and only the hub's learned
// about the converters - so the websocket carried an ADI-8 QS input and
// GET /api/totalmix/meters did not, for the same device at the same moment.
func meterSnapshot(device *totalmix.Service) map[string]float32 {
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
