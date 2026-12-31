// Package devices lists the hardware RMEdiy talks to and when each unit answered.
package devices

import (
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/julienschmidt/httprouter"
	"github.com/n00bmax/RMEdiy/internal/adi"
	"github.com/n00bmax/RMEdiy/internal/config"
	"github.com/n00bmax/RMEdiy/internal/httpjson"
	"github.com/n00bmax/RMEdiy/internal/madi"
	"github.com/n00bmax/RMEdiy/internal/midiport"
	"github.com/n00bmax/RMEdiy/internal/rmenet"
	"github.com/n00bmax/RMEdiy/internal/totalmix"
)

// The device registry.
//
// RMEdiy started with exactly one ADI-2 and exactly one TotalMix host baked
// into globals. A real rig is not that: an ADI-2 on USB MIDI, one or more
// interfaces each with their own TotalMix instance on their own OSC ports, and
// MADI converters reachable over MIDI. The registry is the single list of
// what exists, whatever the transport, and it is what the console's device
// rail and /api/devices are built from.
//
// TotalMix hosts are genuinely plural: totalMixes holds one service per
// configured host. The ADI-2 path still has one instance, because its SysEx
// state lives in package globals; the registry is shaped to hold more so that
// refactor does not change this interface when it happens.

// DeviceEntry is one piece of hardware, described uniformly.
type Entry struct {
	ID        string                 `json:"id"`
	Kind      string                 `json:"kind"`      // adi2 | totalmix | madi | network | server
	Name      string                 `json:"name"`      // what the device calls itself
	Model     string                 `json:"model"`     // what it is
	Transport string                 `json:"transport"` // how we reach it
	Status    string                 `json:"status"`    // short label for the UI
	Detail    string                 `json:"detail"`
	Online    bool                   `json:"online"`
	Primary   bool                   `json:"primary,omitempty"`
	Extra     map[string]interface{} `json:"extra,omitempty"`
}

// Devices assembles the registry.
func List() []Entry {
	entries := []Entry{AdiEntry()}

	for i, service := range totalmix.Services() {
		status := service.Status()
		online, _ := status["online"].(bool)
		name, _ := status["device"].(string)
		if name == "" {
			name = service.Config().Name
		}
		label := "no reply"
		if online {
			label = "answering"
		}
		detail := fmt.Sprintf("%d channels, %d metered", len(service.Channels()), len(service.Meters()))
		if mismatch, _ := status["mode_mismatch"].(bool); mismatch {
			// Worth shouting about: meters still read correctly because their
			// scale comes from the address, but no control will work.
			label = "dialect!"
			detail = fmt.Sprintf("speaking %v, configured %s - controls will not work",
				status["observed_mode"], service.Config().Mode)
		}
		entries = append(entries, Entry{
			ID:        service.ID(),
			Kind:      "totalmix",
			Name:      name,
			Model:     service.Config().Name,
			Transport: fmt.Sprintf("OSC %s:%d <- :%d", service.Config().Host, service.Config().Port, service.Config().ListenPort),
			Status:    label,
			Online:    online,
			Primary:   i == 0,
			Detail:    detail,
			Extra:     status,
		})
	}

	for _, device := range madi.LastMADIScan().Devices {
		online, label := madi.Answering(device, time.Now()), "answering"
		if !online {
			label = "no reply"
		}
		entries = append(entries, Entry{
			ID:        "madi-" + strings.ReplaceAll(device.UnitKey(), "/", "-"),
			Kind:      "madi",
			Name:      device.Model,
			Model:     device.Model,
			Transport: "MIDI on " + midiport.Shown(device.PortName),
			Status:    label,
			Online:    online,
			Detail:    fmt.Sprintf("device id %d, model %#02x", device.DeviceID, device.ModelID),
		})
	}

	for _, unit := range rmenet.List() {
		label, detail := "answering", ""
		if !unit.Online {
			label, detail = "no reply", unit.Trouble
		}
		entries = append(entries, Entry{
			ID:        unit.ID,
			Kind:      "network",
			Name:      unit.Name,
			Model:     unit.Model,
			Transport: "HTTP " + unit.Host,
			Status:    label,
			Online:    unit.Online,
			Detail:    detail,
		})
	}

	return entries
}

func AdiEntry() Entry {
	cfg := config.Current()
	entry := Entry{
		ID:        "adi2",
		Kind:      "adi2",
		Model:     "ADI-2",
		Primary:   true,
		Transport: "MIDI SysEx",
	}
	if !adi.Available.Load() {
		entry.Name = "not detected"
		entry.Status = "absent"
		entry.Detail = "connect one, or set device.id"
		return entry
	}
	entry.Name = cfg.ADI.Name
	entry.Model = cfg.ADI.Name
	entry.Transport = fmt.Sprintf("MIDI in %d / out %d", cfg.ADI.InPort, cfg.ADI.OutPort)
	entry.Online = adi.StatusLoaded() && !adi.ListenerLooksDeaf(adi.Now(), adi.DeafAfter())
	if adi.StatusLoaded() && !entry.Online {
		entry.Status = "no reply"
		entry.Detail = "it answered before and has stopped"
	} else if entry.Online {
		entry.Status = "answering"
		entry.Detail = fmt.Sprintf("%d parameter sets", len(adi.Parameters()))
	} else {
		entry.Status = "wait"
		entry.Detail = "no status received yet"
	}
	return entry
}

// APIDevices lists every known device.
func APIDevices(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	httpjson.Write(w, http.StatusOK, map[string]interface{}{
		"devices": List(),
		"counts": map[string]int{
			"totalmix": len(totalmix.Services()),
			"madi":     len(madi.LastMADIScan().Devices),
			"network":  len(rmenet.List()),
		},
	})
}
