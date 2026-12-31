package main

import (
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/julienschmidt/httprouter"
	"github.com/n00bmax/RMEdiy/internal/adi"
	"github.com/n00bmax/RMEdiy/internal/config"
	"github.com/n00bmax/RMEdiy/internal/httpjson"
	"github.com/n00bmax/RMEdiy/internal/madi"
	"github.com/n00bmax/RMEdiy/internal/midiport"
	"k8s.io/klog/v2"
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
type DeviceEntry struct {
	ID        string                 `json:"id"`
	Kind      string                 `json:"kind"`      // adi2 | totalmix | madi | server
	Name      string                 `json:"name"`      // what the device calls itself
	Model     string                 `json:"model"`     // what it is
	Transport string                 `json:"transport"` // how we reach it
	Status    string                 `json:"status"`    // short label for the UI
	Detail    string                 `json:"detail"`
	Online    bool                   `json:"online"`
	Primary   bool                   `json:"primary,omitempty"`
	Extra     map[string]interface{} `json:"extra,omitempty"`
}

var (
	totalMixes   []*TotalMixService
	totalMixesMu sync.RWMutex
)

// startTotalMixServices brings up one service per enabled host.
func startTotalMixServices() {
	totalMixesMu.Lock()
	defer totalMixesMu.Unlock()
	for _, cfg := range config.Current().TotalMix {
		if !cfg.Enabled {
			continue
		}
		service := NewTotalMixService(cfg)
		if err := service.Start(); err != nil {
			klog.ErrorS(err, "failed to start TotalMix service", "device", cfg.ID, "name", cfg.Name)
			continue
		}
		totalMixes = append(totalMixes, service)
	}
	// The unqualified endpoints act on the first host, which keeps every
	// existing client and the Home Assistant integration working unchanged.
	if len(totalMixes) > 0 {
		totalMix = totalMixes[0]
		totalMix.startRMSFeed()
	}
}

func stopTotalMixServices() {
	PersistNow() // the save on stopping runs in the background, too late here
	totalMixesMu.RLock()
	defer totalMixesMu.RUnlock()
	for _, service := range totalMixes {
		service.Stop()
	}
}

// TotalMixServices returns every running host.
func TotalMixServices() []*TotalMixService {
	totalMixesMu.RLock()
	defer totalMixesMu.RUnlock()
	out := make([]*TotalMixService, len(totalMixes))
	copy(out, totalMixes)
	return out
}

// totalMixByID finds a host by its configured id, falling back to the primary
// so an unqualified request keeps working.
func totalMixByID(id string) *TotalMixService {
	if id == "" {
		return totalMix
	}
	for _, service := range TotalMixServices() {
		if service.cfg.ID == id {
			return service
		}
	}
	return nil
}

// totalMixFor resolves the ?device= selector on a request, and notes for undo
// what a request from the console changes.
func totalMixFor(r *http.Request) *TotalMixService {
	return totalMixByID(r.URL.Query().Get("device")).recorded(recorderFor(r))
}

// Devices assembles the registry.
func Devices() []DeviceEntry {
	entries := []DeviceEntry{adiEntry()}

	for i, service := range TotalMixServices() {
		status := service.Status()
		online, _ := status["online"].(bool)
		name, _ := status["device"].(string)
		if name == "" {
			name = service.cfg.Name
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
				status["observed_mode"], service.cfg.Mode)
		}
		entries = append(entries, DeviceEntry{
			ID:        service.cfg.ID,
			Kind:      "totalmix",
			Name:      name,
			Model:     service.cfg.Name,
			Transport: fmt.Sprintf("OSC %s:%d <- :%d", service.cfg.Host, service.cfg.Port, service.cfg.ListenPort),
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
		entries = append(entries, DeviceEntry{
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

	return entries
}

func adiEntry() DeviceEntry {
	cfg := config.Current()
	entry := DeviceEntry{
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
		"devices": Devices(),
		"counts": map[string]int{
			"totalmix": len(TotalMixServices()),
			"madi":     len(madi.LastMADIScan().Devices),
		},
	})
}
