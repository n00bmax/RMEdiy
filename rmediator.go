package main

import (
	"encoding/json"
	"fmt"
	"github.com/n00bmax/RMEdiy/internal/hub"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/julienschmidt/httprouter"
	"github.com/n00bmax/RMEdiy/internal/adi"
	"github.com/n00bmax/RMEdiy/internal/adibackup"
	"github.com/n00bmax/RMEdiy/internal/auth"
	"github.com/n00bmax/RMEdiy/internal/cables"
	"github.com/n00bmax/RMEdiy/internal/config"
	"github.com/n00bmax/RMEdiy/internal/httpjson"
	"github.com/n00bmax/RMEdiy/internal/madi"
	"github.com/n00bmax/RMEdiy/internal/metercolor"
	"github.com/n00bmax/RMEdiy/internal/midiport"
	"github.com/n00bmax/RMEdiy/internal/osc"
	"github.com/n00bmax/RMEdiy/internal/totalmix"
	"github.com/n00bmax/RMEdiy/signalrgb"
	"k8s.io/klog/v2"
)

func RmediyColor(w http.ResponseWriter, r *http.Request, ps httprouter.Params) {
	// Legacy endpoint, but it still changes the device, so it is gated like
	// any other write.
	if !auth.RequireWrite(w, r) {
		return
	}
	col, err := strconv.Atoi(ps.ByName("color"))
	klog.V(3).Infof("got color sync  %v request\n", col)
	if err != nil {
		klog.Error(err)
		http.Error(w, "invalid color", http.StatusBadRequest)
		return
	}
	if col < 0 || col >= len(metercolor.Names) {
		http.Error(w, "invalid color", http.StatusBadRequest)
		return
	}
	if err := metercolor.ChangeRequest(col); err != nil {
		http.Error(w, err.Error(), http.StatusBadGateway)
	}
}

func RmediyStatus(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	jData, err := json.Marshal(sanitizedConfig().ADI)
	if err != nil {
		klog.Error(err)
		http.Error(w, "failed to encode status", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	if _, err := w.Write(jData); err != nil {
		klog.ErrorS(err, "failed to write response")
	}

}

// apiStatusPayload is the single source of truth for /api/status and for the
// status frames pushed over the websocket, so the console sees the same shape
// however it got there.
func apiStatusPayload() map[string]interface{} {
	cfg := config.Current()
	lastStatusUpdate, lastStatusChange := adi.StatusTimes()
	return map[string]interface{}{
		"adi": map[string]interface{}{
			"id":             cfg.ADI.ID,
			"name":           cfg.ADI.Name,
			"midi_port_in":   cfg.ADI.InPort,
			"midi_port_out":  cfg.ADI.OutPort,
			"last_update":    timeOrNil(lastStatusUpdate),
			"last_change":    timeOrNil(lastStatusChange),
			"status_loaded":  adi.StatusLoaded(),
			"online":         adi.StatusLoaded() && !adi.ListenerLooksDeaf(adi.Now(), adi.DeafAfter()),
			"parameter_sets": len(adi.Parameters()),
			// The once-per-second status message. parseADIStatus has
			// decoded it since it was written and nothing ever read the
			// result, so the console had no way to know which output the
			// unit is actually driving - only which one it is set to.
			"device_status": adi.UnitStatus(),
		},
		"totalmix":   totalMixStatus(),
		"limits":     cfg.Limits,
		"audio":      audioMeter.Status(),
		"watches":    levelWatches.Status(),
		"meter_sync": metercolor.Sync.State(),
		"auth": map[string]interface{}{
			"mode":               cfg.Auth.Mode,
			"admin_groups":       cfg.Auth.AdminGroups,
			"reads_require_auth": cfg.Auth.RequireAuthForReads,
			"login_url":          auth.LoginURL(),
		},
		"server": map[string]interface{}{
			"ip":       cfg.Rmediator.IP,
			"port":     cfg.Rmediator.Port,
			"disabled": cfg.Rmediator.Disabled,
			"auth":     cfg.Rmediator.APIKey != "",
			"clients":  hub.Default.Clients(),
		},
	}
}

// timeOrNil leaves out a time that has not happened yet. As a date it reads
// as the year 1.
func timeOrNil(at time.Time) interface{} {
	if at.IsZero() {
		return nil
	}
	return at
}

func APIStatus(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	httpjson.Write(w, http.StatusOK, apiStatusPayload())
}

func APIConfig(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	cfg := config.Current()
	switch r.Method {
	case http.MethodGet:
		httpjson.Write(w, http.StatusOK, sanitizedConfig())
	case http.MethodPut:
		if !auth.RequireAPIKey(w, r) {
			return
		}
		// Start from what is set now, so leaving something out keeps it. The
		// copy is a deep one: decoding into shared slices would change the
		// running configuration.
		var next config.Config
		current, err := json.Marshal(cfg)
		if err == nil {
			err = json.Unmarshal(current, &next)
		}
		if err != nil {
			httpjson.Error(w, http.StatusInternalServerError, err.Error())
			return
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&next); err != nil {
			// Naming the offending field turns "invalid JSON config" into
			// something a user can act on; the console shows this verbatim.
			httpjson.Error(w, http.StatusBadRequest, "invalid JSON config: "+err.Error())
			return
		}
		if next.Rmediator.APIKey == "" || next.Rmediator.APIKey == "configured" {
			next.Rmediator.APIKey = cfg.Rmediator.APIKey
		}
		// Same for the OIDC secrets: the API never hands them out, so a save
		// round-trip must not blank them.
		if next.Auth.OIDC.ClientSecret == "" || next.Auth.OIDC.ClientSecret == "configured" {
			next.Auth.OIDC.ClientSecret = cfg.Auth.OIDC.ClientSecret
		}
		if next.Auth.OIDC.CookieSecret == "" || next.Auth.OIDC.CookieSecret == "configured" {
			next.Auth.OIDC.CookieSecret = cfg.Auth.OIDC.CookieSecret
		}
		if err := config.Check(next); err != nil {
			httpjson.Error(w, http.StatusBadRequest, err.Error())
			return
		}
		if err := config.Save("config.yaml", next); err != nil {
			httpjson.Error(w, http.StatusInternalServerError, err.Error())
			return
		}
		config.Set(next)
		httpjson.Write(w, http.StatusOK, map[string]interface{}{"config": sanitizedConfig(), "restart_required": true})
	default:
		httpjson.Error(w, http.StatusMethodNotAllowed, "method not allowed")
	}
}

func APIADIStatus(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	httpjson.Write(w, http.StatusOK, adi.StatusSnapshot())
}

func APIADIParameters(w http.ResponseWriter, r *http.Request, ps httprouter.Params) {
	setting := ps.ByName("setting")
	if setting == "" || setting == "all" {
		httpjson.Write(w, http.StatusOK, adi.Parameters())
		return
	}
	address, err := strconv.Atoi(setting)
	if err != nil {
		httpjson.Error(w, http.StatusBadRequest, "invalid parameter address")
		return
	}
	httpjson.Write(w, http.StatusOK, adi.Parameters()[address])
}

// APIMIDIPorts lists the MIDI ports so the setup UI can offer real names
// instead of bare numbers, and reports the last discovery pass.
func APIMIDIPorts(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	cfg := config.Current()
	inputs, outputs := midiport.List()
	httpjson.Write(w, http.StatusOK, map[string]interface{}{
		"inputs":    inputs,
		"outputs":   outputs,
		"discovery": adi.LastDiscovery(),
		"active": map[string]interface{}{
			"id":            cfg.ADI.ID,
			"name":          cfg.ADI.Name,
			"midi_port_in":  cfg.ADI.InPort,
			"midi_port_out": cfg.ADI.OutPort,
			"auto":          cfg.ADI.Auto,
		},
	})
}

// APIADIDiscover re-runs detection. It is a write operation because the probe
// puts SysEx status requests on every candidate MIDI port.
func APIADIDiscover(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	if !auth.RequireAPIKey(w, r) {
		return
	}
	result := adi.Discover(true)
	httpjson.Write(w, http.StatusOK, map[string]interface{}{
		"discovery": result,
		// Detection does not re-open MIDI ports under the running TUI; apply
		// the values in Setup and restart to switch devices.
		"restart_required": result.Found && (result.ID != config.Current().ADI.ID || result.InPort != config.Current().ADI.InPort || result.OutPort != config.Current().ADI.OutPort),
	})
}

// APIMADILevels serves the converters' last level replies with the raw
// bytes alongside the decode, so a decode that looks wrong can be
// checked against what the unit actually sent rather than argued about.
func APIMADILevels(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	httpjson.Write(w, http.StatusOK, map[string]interface{}{
		"levels": madi.AllMADILevels(), "status_replies": madi.MADIStatusReplies(),
	})
}

// APIMADIScan reports, and on POST re-runs, the search for RME Premium Line
// devices reachable over MIDI - including MIDI embedded in a MADI stream.
func APIMADIScan(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	if r.Method == http.MethodPost {
		if !auth.RequireWrite(w, r) {
			return
		}
		// ?listen=10 watches the ports instead of querying them, which tells
		// a silent device apart from a transport that carries no MIDI.
		if seconds := r.URL.Query().Get("listen"); seconds != "" {
			value, err := strconv.Atoi(seconds)
			if err != nil {
				httpjson.Error(w, http.StatusBadRequest, "listen must be a number of seconds")
				return
			}
			httpjson.Write(w, http.StatusOK, madi.ListenMADI(value))
			return
		}
		httpjson.Write(w, http.StatusOK, madi.ScanMADI())
		return
	}
	httpjson.Write(w, http.StatusOK, madi.LastMADIScan())
}

func APITotalMixStatus(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	// ?device= selects one host; without it this reports the primary, which
	// is what every existing client expects.
	if selected := r.URL.Query().Get("device"); selected != "" {
		device := totalmix.ByID(selected)
		if device == nil {
			httpjson.Error(w, http.StatusNotFound, fmt.Sprintf("no TotalMix device %q", selected))
			return
		}
		status := device.Status()
		status["id"] = device.ID()
		httpjson.Write(w, http.StatusOK, status)
		return
	}
	httpjson.Write(w, http.StatusOK, totalMixStatus())
}

func APITotalMixChannels(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	device := totalMixFor(r)
	if device == nil {
		httpjson.Write(w, http.StatusOK, []*totalmix.Channel{})
		return
	}
	httpjson.Write(w, http.StatusOK, device.Channels())
}

// APITotalMixSends returns the routing matrix: how much of each source
// channel reaches each destination output pair.
func APITotalMixSends(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	device := totalMixFor(r)
	if device == nil {
		httpjson.Write(w, http.StatusOK, map[string]interface{}{"sends": []totalmix.Send{}})
		return
	}
	httpjson.Write(w, http.StatusOK, map[string]interface{}{
		"main_destination": device.MainDestination(),
		"sends":            device.Sends(),
	})
}

// APIMeterColorPush takes a colour from outside RMEdiy and maps it onto the
// ADI-2's six meter colours. It exists for SignalRGB's device plugin, which
// renders a canvas colour per frame: doing the mapping here keeps the colour
// table in one place instead of duplicating it in JavaScript, and lets RMEdiy
// rate-limit the writes so a 60 fps effect does not flood the MIDI port.
func APIMeterColorPush(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	if !auth.RequireAPIKey(w, r) {
		return
	}
	var req struct {
		R   int    `json:"r"`
		G   int    `json:"g"`
		B   int    `json:"b"`
		Hex string `json:"hex"`
		By  string `json:"by"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		httpjson.Error(w, http.StatusBadRequest, "invalid JSON request")
		return
	}
	if req.Hex != "" {
		red, green, blue, err := metercolor.ParseHex(req.Hex)
		if err != nil {
			httpjson.Error(w, http.StatusBadRequest, err.Error())
			return
		}
		req.R, req.G, req.B = red, green, blue
	}
	by := req.By
	if by == "" {
		by = "signalrgb"
	}
	// A push only takes effect when it owns the colour; otherwise the screen
	// sampler and SignalRGB would fight over the device.
	if source := config.Current().Sync.RGB.ColourSource(); source != config.RGBSourceSignalRGB {
		reason := fmt.Sprintf("the colour source is %q; set it to signalrgb to accept pushes", source)
		metercolor.Sync.NoteRefusal(reason)
		httpjson.Error(w, http.StatusConflict, reason)
		return
	}
	index, err := metercolor.Sync.Push(req.R, req.G, req.B, by)
	if err != nil {
		httpjson.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	httpjson.Write(w, http.StatusOK, map[string]interface{}{
		"index": index, "name": metercolor.Name(index), "sync": metercolor.Sync.State(),
	})
}

// APIMeterColor reports the ADI-2 meter colour, the live screen colour the
// sync detected and which meter colour that maps to.
func APIMeterColor(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	current := -1
	if values, ok := adi.StatusAddress(12); ok {
		if value, ok := values[33]; ok {
			current = value
		}
	}
	httpjson.Write(w, http.StatusOK, map[string]interface{}{
		"current":      current,
		"current_name": metercolor.Name(current),
		"options":      metercolor.Names,
		"sync":         metercolor.Sync.State(),
	})
}

// APIMeterColorSync turns the sync loop on or off, or samples the screen once
// without changing the device.
func APIMeterColorSync(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	if !auth.RequireAPIKey(w, r) {
		return
	}
	var req struct {
		Enabled *bool  `json:"enabled"`
		Sample  bool   `json:"sample"`
		Source  string `json:"source"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		httpjson.Error(w, http.StatusBadRequest, "invalid JSON request")
		return
	}
	if req.Source != "" {
		if err := metercolor.Sync.SetSource(req.Source); err != nil {
			httpjson.Error(w, http.StatusBadRequest, err.Error())
			return
		}
		// Choosing the screen as the source is the same gesture as asking for
		// it to run; anything else has already stopped the sampler.
		if req.Source == config.RGBSourceScreen && req.Enabled == nil {
			enabled := true
			req.Enabled = &enabled
		}
	}
	if req.Sample {
		state, err := metercolor.Sync.Sample()
		if err != nil {
			httpjson.Error(w, http.StatusInternalServerError, err.Error())
			return
		}
		httpjson.Write(w, http.StatusOK, map[string]interface{}{"sync": state})
		return
	}
	if req.Enabled == nil {
		if req.Source != "" {
			httpjson.Write(w, http.StatusOK, map[string]interface{}{"sync": metercolor.Sync.State()})
			return
		}
		httpjson.Error(w, http.StatusBadRequest, "enabled, source or sample is required")
		return
	}
	if err := metercolor.Sync.Switch(*req.Enabled); err != nil {
		httpjson.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	httpjson.Write(w, http.StatusOK, map[string]interface{}{"sync": metercolor.Sync.State()})
}

// APITotalMixControls exposes every OSC address the device has reported.
// Optional ?prefix=/mix/ narrows the list.
func APITotalMixControls(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	device := totalMixFor(r)
	if device == nil {
		httpjson.Write(w, http.StatusOK, []totalmix.Control{})
		return
	}
	httpjson.Write(w, http.StatusOK, device.Controls(r.URL.Query().Get("prefix")))
}

// APITotalMixSetMeterSource is kept for older clients.
func APITotalMixSetMeterSource(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	device := totalMixFor(r)
	if !auth.RequireAPIKey(w, r) {
		return
	}
	if device == nil || !device.Enabled() {
		httpjson.Error(w, http.StatusServiceUnavailable, "totalmix is disabled")
		return
	}
	var req struct {
		Source string `json:"source"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		httpjson.Error(w, http.StatusBadRequest, "invalid JSON request")
		return
	}
	if err := device.SetMeterSource(req.Source); err != nil {
		httpjson.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	httpjson.Write(w, http.StatusOK, map[string]interface{}{"ok": true, "source": device.MeterSource()})
}

// APITotalMixSetControl writes any mirrored address, using whatever argument
// type the device last reported for it.
func APITotalMixSetControl(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	device := totalMixFor(r)
	if !auth.RequireAPIKey(w, r) {
		return
	}
	if device == nil || !device.Enabled() {
		httpjson.Error(w, http.StatusServiceUnavailable, "totalmix is disabled")
		return
	}
	var req struct {
		Address string      `json:"address"`
		Value   interface{} `json:"value"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		httpjson.Error(w, http.StatusBadRequest, "invalid JSON request")
		return
	}
	if err := device.SetControl(req.Address, req.Value); err != nil {
		httpjson.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	httpjson.Write(w, http.StatusOK, map[string]interface{}{"ok": true, "address": req.Address, "value": req.Value})
}

// APITotalMixSetControls writes many mirrored addresses in one request.
//
// A submix copy is 160 writes and a stored scene is thousands, and one HTTP
// round trip each makes both slow enough to watch. The writes go out in the
// order given, because order matters where one address gates another, and the
// first failure stops the run and is reported with how many had already been
// applied - a half-copied submix the caller does not know about is worse than
// a refused one.
//
// Bounded twice: maxBulkBody before decoding, because a count checked after
// the decode has already paid for the allocation, and maxBulkWrites after it.
const (
	maxBulkWrites = 8192
	maxBulkBody   = 2 << 20
)

func APITotalMixSetControls(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	device := totalMixFor(r)
	if !auth.RequireAPIKey(w, r) {
		return
	}
	if device == nil || !device.Enabled() {
		httpjson.Error(w, http.StatusServiceUnavailable, "totalmix is disabled")
		return
	}
	var req struct {
		Writes []struct {
			Address string      `json:"address"`
			Value   interface{} `json:"value"`
		} `json:"writes"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		httpjson.Error(w, http.StatusBadRequest, "invalid JSON request")
		return
	}
	if len(req.Writes) == 0 {
		httpjson.Error(w, http.StatusBadRequest, "no writes given")
		return
	}
	if len(req.Writes) > maxBulkWrites {
		httpjson.Error(w, http.StatusBadRequest,
			fmt.Sprintf("too many writes: %d, the limit is %d", len(req.Writes), maxBulkWrites))
		return
	}
	if err := device.Answering(); err != nil {
		httpjson.Error(w, http.StatusServiceUnavailable, err.Error())
		return
	}
	for i, one := range req.Writes {
		if i%16 == 15 {
			time.Sleep(5 * time.Millisecond) // UDP has no flow control
		}
		if err := device.SetControl(one.Address, one.Value); err != nil {
			httpjson.Write(w, http.StatusBadRequest, map[string]interface{}{
				"ok": false, "applied": i, "address": one.Address,
				"error": fmt.Sprintf("stopped after %d of %d, at %s: %v", i, len(req.Writes), one.Address, err),
			})
			return
		}
	}
	httpjson.Write(w, http.StatusOK, map[string]interface{}{"ok": true, "applied": len(req.Writes)})
}

// APIADIModel serves the parameter metadata the console needs to render real
// controls: display scale, units, steps, option lists and EQ band grouping.
func APIADIModel(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	httpjson.Write(w, http.StatusOK, map[string]interface{}{
		"sections":  adi.CurrentModel.Sections,
		"params":    adi.ModelForDevice(),
		"device":    config.Current().ADI.Name,
		"available": adi.Available.Load(),
	})
}

// APIADISetValue writes one ADI-2 parameter in display units (dB, Hz and so
// on), converting with the parameter's scale. The raw endpoint stays available
// for anything the model does not describe.
func APIADISetValue(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	if !auth.RequireAPIKey(w, r) {
		return
	}
	var req struct {
		Address int      `json:"address"`
		Index   int      `json:"index"`
		Value   *float64 `json:"value"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		httpjson.Error(w, http.StatusBadRequest, "invalid JSON request")
		return
	}
	if req.Value == nil {
		httpjson.Error(w, http.StatusBadRequest, "value is required")
		return
	}
	meta, ok := adi.LookupParam(req.Address, req.Index)
	if !ok {
		httpjson.Error(w, http.StatusNotFound, fmt.Sprintf("no parameter %d.%d in the model", req.Address, req.Index))
		return
	}
	value := *req.Value
	if value < meta.Min {
		value = meta.Min
	}
	if value > meta.Max {
		value = meta.Max
	}
	raw := adi.Limit(req.Address, req.Index, meta.Raw(value))
	value = meta.Display(raw)
	if err := sendRecorded(recorderFor(r), meta, raw); err != nil {
		httpjson.Error(w, http.StatusBadGateway, err.Error())
		return
	}
	httpjson.Write(w, http.StatusOK, map[string]interface{}{
		"ok": true, "address": req.Address, "index": req.Index,
		"value": value, "raw": raw, "unit": meta.Unit,
	})
}

func APITotalMixMeters(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	device := totalMixFor(r)
	if device == nil {
		httpjson.Write(w, http.StatusOK, map[string]float32{})
		return
	}
	httpjson.Write(w, http.StatusOK, meterSnapshot(device))
}

// APITotalMixOSCLog returns the most recent inbound OSC messages with what
// RMEdiy made of each one. This is the tool for confirming an address against a
// real device: anything tagged "unmatched" is an address this build ignores.
func APITotalMixOSCLog(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	device := totalMixFor(r)
	if device == nil {
		httpjson.Write(w, http.StatusOK, []totalmix.OSCLogEntry{})
		return
	}
	log := device.RecentOSC()
	if r.URL.Query().Get("levels") == "0" {
		log = withoutLevels(log)
	}
	if last, err := strconv.Atoi(r.URL.Query().Get("last")); err == nil && last >= 0 && last < len(log) {
		log = log[len(log)-last:]
	}
	httpjson.Write(w, http.StatusOK, log)
}

// withoutLevels leaves out the meter messages and TotalMix's bare "/" ping,
// which between them are nearly everything it sends.
func withoutLevels(log []totalmix.OSCLogEntry) []totalmix.OSCLogEntry {
	out := []totalmix.OSCLogEntry{}
	for _, m := range log {
		if m.Address != "/" && !strings.Contains(m.Address, "/level") {
			out = append(out, m)
		}
	}
	return out
}

func APIADISet(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	if !auth.RequireAPIKey(w, r) {
		return
	}
	var req MCPCommandRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		httpjson.Error(w, http.StatusBadRequest, "invalid JSON request")
		return
	}
	if req.Channel < 0 || req.Param < 0 {
		httpjson.Error(w, http.StatusBadRequest, "invalid channel or parameter")
		return
	}
	if err := adi.SendCommand(req.Channel, req.Param, req.Value); err != nil {
		httpjson.Error(w, http.StatusBadGateway, err.Error())
		return
	}
	httpjson.Write(w, http.StatusOK, map[string]interface{}{"ok": true, "channel": req.Channel, "param": req.Param, "value": req.Value})
}

func APITotalMixChannelAction(w http.ResponseWriter, r *http.Request, ps httprouter.Params) {
	device := totalMixFor(r)
	if !auth.RequireAPIKey(w, r) {
		return
	}
	if device == nil || !device.Enabled() {
		httpjson.Error(w, http.StatusServiceUnavailable, "totalmix is disabled")
		return
	}
	id, err := strconv.Atoi(ps.ByName("id"))
	if err != nil {
		httpjson.Error(w, http.StatusBadRequest, "invalid channel id")
		return
	}
	action := ps.ByName("action")
	switch action {
	case "level":
		value, err := numberPayload(r, "value")
		if err == nil {
			err = device.SetChannelLevel(id, float32(value))
		}
		if err != nil {
			httpjson.Error(w, http.StatusBadRequest, err.Error())
			return
		}
	case "pan":
		value, err := numberPayload(r, "value")
		if err == nil {
			err = device.SetChannelPan(id, float32(value))
		}
		if err != nil {
			httpjson.Error(w, http.StatusBadRequest, err.Error())
			return
		}
	case "mute":
		value, err := boolPayload(r, "mute")
		if err == nil {
			err = device.MuteChannel(id, value)
		}
		if err != nil {
			httpjson.Error(w, http.StatusBadRequest, err.Error())
			return
		}
	case "name":
		// A name set here is the user's, survives restarts, and is never
		// overwritten by the device.
		var payload struct {
			Name  string `json:"name"`
			Value string `json:"value"`
		}
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
			httpjson.Error(w, http.StatusBadRequest, "invalid JSON request")
			return
		}
		name := payload.Name
		if name == "" {
			name = payload.Value
		}
		if err := device.SetChannelName(id, name); err != nil {
			httpjson.Error(w, http.StatusBadRequest, err.Error())
			return
		}
	case "solo":
		value, err := boolPayload(r, "solo")
		if err == nil {
			err = device.SoloChannel(id, value)
		}
		if err != nil {
			httpjson.Error(w, http.StatusBadRequest, err.Error())
			return
		}
	default:
		httpjson.Error(w, http.StatusNotFound, "unknown channel action")
		return
	}
	httpjson.Write(w, http.StatusOK, map[string]interface{}{"ok": true, "id": id, "action": action})
}

func APITotalMixHardwareLevel(w http.ResponseWriter, r *http.Request, ps httprouter.Params) {
	device := totalMixFor(r)
	if !auth.RequireAPIKey(w, r) {
		return
	}
	if device == nil || !device.Enabled() {
		httpjson.Error(w, http.StatusServiceUnavailable, "totalmix is disabled")
		return
	}
	kind := ps.ByName("kind")
	id, err := strconv.Atoi(ps.ByName("id"))
	if err != nil {
		httpjson.Error(w, http.StatusBadRequest, "invalid hardware id")
		return
	}
	value, err := numberPayload(r, "value")
	if err == nil {
		err = device.SetHardwareLevel(kind, id, float32(value))
	}
	if err != nil {
		httpjson.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	httpjson.Write(w, http.StatusOK, map[string]interface{}{"ok": true, "kind": kind, "id": id, "level": value})
}

// APITotalMixMixSend sets one submix send: how much of a source channel
// reaches a destination hardware output.
func APITotalMixMixSend(w http.ResponseWriter, r *http.Request, ps httprouter.Params) {
	device := totalMixFor(r)
	if !auth.RequireAPIKey(w, r) {
		return
	}
	if device == nil || !device.Enabled() {
		httpjson.Error(w, http.StatusServiceUnavailable, "totalmix is disabled")
		return
	}
	source, err := strconv.Atoi(ps.ByName("source"))
	if err != nil {
		httpjson.Error(w, http.StatusBadRequest, "invalid source channel")
		return
	}
	destination, err := strconv.Atoi(ps.ByName("destination"))
	if err != nil {
		httpjson.Error(w, http.StatusBadRequest, "invalid destination channel")
		return
	}
	value, err := numberPayload(r, "value")
	if err == nil {
		err = device.SetMixSend(ps.ByName("bus"), source, destination, float32(value))
	}
	if err != nil {
		httpjson.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	httpjson.Write(w, http.StatusOK, map[string]interface{}{
		"ok": true, "bus": ps.ByName("bus"), "source": source, "destination": destination, "level": value,
	})
}

func APITotalMixMasterLevel(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	device := totalMixFor(r)
	if !auth.RequireAPIKey(w, r) {
		return
	}
	if device == nil || !device.Enabled() {
		httpjson.Error(w, http.StatusServiceUnavailable, "totalmix is disabled")
		return
	}
	value, err := numberPayload(r, "value")
	if err == nil {
		err = device.SetMasterLevel(float32(value))
	}
	if err != nil {
		httpjson.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	httpjson.Write(w, http.StatusOK, map[string]interface{}{"ok": true, "level": value})
}

func APITotalMixOSC(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	device := totalMixFor(r)
	if !auth.RequireAPIKey(w, r) {
		return
	}
	if device == nil || !device.Enabled() {
		httpjson.Error(w, http.StatusServiceUnavailable, "totalmix is disabled")
		return
	}
	var req struct {
		Address string          `json:"address"`
		Args    json.RawMessage `json:"args"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		httpjson.Error(w, http.StatusBadRequest, "invalid JSON request")
		return
	}
	args, err := osc.JSONArgs(req.Args)
	if err != nil {
		httpjson.Error(w, http.StatusBadRequest, "invalid args")
		return
	}
	if err := device.Send(req.Address, args...); err != nil {
		httpjson.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	httpjson.Write(w, http.StatusOK, map[string]interface{}{"ok": true, "address": req.Address, "args": args})
}
func RmediySet(w http.ResponseWriter, r *http.Request, ps httprouter.Params) {
	if !auth.RequireWrite(w, r) {
		return
	}

	c, err := strconv.Atoi(ps.ByName("channel"))
	if err != nil {
		klog.Error(err)
		http.Error(w, "invalid channel", http.StatusBadRequest)
		return
	}
	p, err := strconv.Atoi(ps.ByName("param"))
	if err != nil {
		klog.Error(err)
		http.Error(w, "invalid param", http.StatusBadRequest)
		return
	}
	v, err := strconv.Atoi(ps.ByName("value"))
	if err != nil {
		klog.Error(err)
		http.Error(w, "invalid value", http.StatusBadRequest)
		return
	}
	opt, known := adi.Parameters()[c][p]
	if !known {
		http.Error(w, "the ADI-2 has no such parameter", http.StatusBadRequest)
		return
	}
	if err := adi.SendCommand(c, p, v); err != nil {
		http.Error(w, err.Error(), http.StatusBadGateway)
		return
	}
	shown := strconv.Itoa(v)
	if v >= 0 && v < len(opt.Options) {
		shown = fmt.Sprint(opt.Options[v])
	}
	fmt.Fprintf(w, "Sent %v to the device: %s", opt.Name, shown)
}

func RmediySettings(w http.ResponseWriter, r *http.Request, ps httprouter.Params) {
	setting := ps.ByName("setting")
	var jData []byte
	var err error
	if setting == "all" {
		jData, err = json.Marshal(adi.Parameters())
		if err != nil {
			klog.Error(err)
			http.Error(w, "failed to encode settings", http.StatusInternalServerError)
			return
		}
	} else if setting, err := strconv.Atoi(setting); err == nil {
		values, _ := adi.StatusAddress(setting)
		jData, err = json.Marshal(values)
		if err != nil {
			klog.Error(err)
			http.Error(w, "failed to encode setting", http.StatusInternalServerError)
			return
		}
	} else {
		http.Error(w, "the setting is an address number, or all", http.StatusBadRequest)
		return
	}
	w.Header().Set("Content-Type", "application/json")

	w.Write(jData)
}

// MCP-compatible endpoints -------------------------------------------------
type MCPCommandRequest struct {
	Channel int `json:"channel"`
	Param   int `json:"param"`
	Value   int `json:"value"`
}

func MCPStatus(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	jData, err := json.Marshal(adi.StatusSnapshot())
	if err != nil {
		klog.Error(err)
		http.Error(w, "failed to encode status", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	if _, err := w.Write(jData); err != nil {
		klog.ErrorS(err, "failed to write mcp status response")
	}
}

func MCPCommand(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	// This puts arbitrary SysEx on the MIDI bus. It predates the role system
	// and was left open; it is a write like any other.
	if !auth.RequireWrite(w, r) {
		return
	}
	var req MCPCommandRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		klog.ErrorS(err, "invalid mcp command request")
		http.Error(w, "invalid request", http.StatusBadRequest)
		return
	}

	// Validate minimally
	if req.Channel < 0 || req.Param < 0 {
		http.Error(w, "invalid parameters", http.StatusBadRequest)
		return
	}

	if err := adi.SendCommand(req.Channel, req.Param, req.Value); err != nil {
		httpjson.Error(w, http.StatusBadGateway, err.Error())
		return
	}

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]interface{}{"status": "ok"})
}

func MCPUnifiedStatus(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	httpjson.Write(w, http.StatusOK, map[string]interface{}{
		"adi":      adi.StatusSnapshot(),
		"totalmix": totalMixStatus(),
	})
}

func MCPTotalMixCommand(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	if !auth.RequireAPIKey(w, r) {
		return
	}
	APITotalMixOSC(w, r, nil)
}

/* framePolicy publishes who may put the console in an iframe.
 *
 * It wraps the whole router rather than the page routes, because the frame
 * is only the start: once the page is framed it fetches app.js and opens the
 * websocket, and a policy that covered the document alone would be a policy
 * with holes in it.
 *
 * With no frame_ancestors configured it sends nothing at all, which is what
 * a browser reads as "anyone may frame this" and is how RMEdiy has always
 * behaved - adding a default here would break every wall display that is
 * already embedding the console.
 */
func framePolicy(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if ancestors := config.Current().Auth.FrameAncestors; len(ancestors) > 0 {
			w.Header().Set("Content-Security-Policy",
				"frame-ancestors "+strings.Join(ancestors, " "))
		}
		next.ServeHTTP(w, r)
	})
}

// fromAnotherSite says whether another website's page made this request.
// Browsers send Sec-Fetch-Site only to https and loopback addresses, so on a
// plain LAN address the Origin is all there is to go by.
func fromAnotherSite(r *http.Request) bool {
	if site := r.Header.Get("Sec-Fetch-Site"); site != "" {
		return site == "cross-site"
	}
	return !sameOrigin(r)
}

func sameOrigin(r *http.Request) bool {
	origin := r.Header.Get("Origin")
	if origin == "" {
		return true // not a browser, or nothing it would object to
	}
	u, err := url.Parse(origin)
	return err == nil && u.Host != "" && (strings.EqualFold(u.Host, r.Host) || strings.EqualFold(u.Host, r.Header.Get("X-Forwarded-Host")))
}

// sameSiteWrites refuses a change that another website's page asks for.
// This machine is usually a trusted address, so without it any page open in
// its browser could post to RMEdiy. Browsers set Sec-Fetch-Site themselves and
// a page cannot alter it; other programs do not send it and are not affected.
func sameSiteWrites(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		writes := r.Method != http.MethodGet && r.Method != http.MethodHead && r.Method != http.MethodOptions
		// The one GET that changes the device, kept for old clients.
		writes = writes || strings.HasPrefix(r.URL.Path, "/metercolor/")
		if writes && fromAnotherSite(r) {
			httpjson.Error(w, http.StatusForbidden, "changes requested by another website are refused")
			return
		}
		// No request is larger than a batch of writes. Handlers that expect
		// less say so themselves.
		r.Body = http.MaxBytesReader(w, r.Body, maxBulkBody)
		next.ServeHTTP(w, r)
	})
}

func initRmediator() {
	cfg := config.Current()
	router := httprouter.New()
	router.GET("/", auth.ReadGatePage(WebIndex))
	router.GET("/app.js", auth.ReadGatePage(WebAsset))
	router.GET("/js/:file", auth.ReadGatePage(WebScript))
	router.GET("/css/:file", auth.ReadGatePage(WebStyle))
	router.GET("/rme-logo.png", auth.ReadGatePage(WebAsset))
	router.GET("/manifest.webmanifest", auth.ReadGatePage(WebAsset))
	router.GET("/img/:name", auth.ReadGate(WebImage))
	router.GET("/status", auth.ReadGate(RmediyStatus))
	router.GET("/metercolor/:color", auth.ReadGate(RmediyColor))
	router.GET("/settings/:setting", auth.ReadGate(RmediySettings))
	router.GET("/api/status", auth.ReadGate(APIStatus))
	router.GET("/api/docs", auth.ReadGate(APIDocs))
	router.GET("/api/devices", auth.ReadGate(APIDevices))
	router.GET("/api/connections", auth.ReadGate(APIConnections))
	router.GET("/api/config", auth.ReadGate(APIConfig))
	router.PUT("/api/config", APIConfig)
	router.GET("/api/adi/status", auth.ReadGate(APIADIStatus))
	router.GET("/api/adi/parameters", auth.ReadGate(APIADIParameters))
	router.GET("/api/adi/parameters/:setting", auth.ReadGate(APIADIParameters))
	router.POST("/api/adi/set", APIADISet)
	router.GET("/api/midi/ports", auth.ReadGate(APIMIDIPorts))
	router.GET("/api/displays", auth.ReadGate(APIDisplays))
	router.GET("/api/displays/preview", auth.ReadGate(APIDisplayPreview))
	router.POST("/api/adi/discover", APIADIDiscover)
	router.GET("/api/midi/madi", auth.ReadGate(APIMADIScan))
	router.POST("/api/midi/madi/scan", APIMADIScan)
	router.GET("/api/midi/madi/levels", auth.ReadGate(APIMADILevels))
	router.GET("/api/totalmix/status", auth.ReadGate(APITotalMixStatus))
	router.GET("/api/totalmix/channels", auth.ReadGate(APITotalMixChannels))
	router.GET("/api/totalmix/meters", auth.ReadGate(APITotalMixMeters))
	router.GET("/api/totalmix/osc/log", auth.ReadGate(APITotalMixOSCLog))

	// Console render diagnostics. Reads and reports both change nothing on
	// any device, so neither is gated: the setups most likely to need these
	// numbers are the ones least likely to have a key to hand.
	router.POST("/api/console/stats", APIConsoleStatsReport)
	router.GET("/api/console/stats", auth.ReadGate(APIConsoleStats))
	router.POST("/api/console/error", APIConsoleErrorReport)
	router.GET("/api/console/errors", auth.ReadGate(APIConsoleErrors))
	router.GET("/api/totalmix/sends", auth.ReadGate(APITotalMixSends))
	router.GET("/api/totalmix/controls", auth.ReadGate(APITotalMixControls))
	router.POST("/api/totalmix/control", APITotalMixSetControl)
	router.POST("/api/totalmix/controls", APITotalMixSetControls)
	router.GET("/api/rew", auth.ReadGate(APIREW))
	router.GET("/api/rew/measurements/:id/:kind", auth.ReadGate(APIREWCurve))
	router.GET("/api/rew/audio", auth.ReadGate(APIREWAudio))
	router.GET("/api/rew/status", auth.ReadGate(APIREWStatus))
	router.POST("/api/rew/session", APIREWSessionStart)
	router.PUT("/api/rew/session", APIREWSessionKeep)
	router.DELETE("/api/rew/session", APIREWSessionEnd)
	router.GET("/api/rew/room", auth.ReadGate(APIREWRoom))
	router.POST("/api/rew/measurements/:id/correct", APIREWCorrect)
	router.GET("/api/history", auth.ReadGate(APIHistory))
	router.GET("/api/undo", auth.ReadGate(APIUndoList))
	router.POST("/api/undo", APIUndo)
	router.GET("/api/audio/loopbacks", auth.ReadGate(APIAudioLoopbacks))
	router.PUT("/api/audio/loopbacks", APIAudioLoopbacksSave)
	router.GET("/api/cables", auth.ReadGate(cables.APICables))
	router.PUT("/api/cables", cables.APICablesSave)
	router.GET("/api/totalmix/hidden", auth.ReadGate(totalmix.APITotalMixHidden))
	router.GET("/api/levels/history", auth.ReadGate(totalmix.APILevelHistory))
	router.GET("/api/watches", auth.ReadGate(APIWatches))
	router.POST("/api/watches", APIWatchSave)
	router.DELETE("/api/watches/:id", APIWatchDelete)
	router.POST("/api/totalmix/mute-all", APIMuteAll)
	router.POST("/api/totalmix/trim", APITotalMixTrim)
	router.GET("/api/groups", auth.ReadGate(APIGroups))
	router.POST("/api/groups", APIGroupSave)
	router.POST("/api/groups/:id/act", APIGroupAct)
	router.DELETE("/api/groups/:id", APIGroupDelete)
	router.GET("/api/scenes", auth.ReadGate(APIScenes))
	router.GET("/api/scenes/:id", auth.ReadGate(APIScene))
	router.GET("/api/scenes/:id/changes", auth.ReadGate(APISceneChanges))
	router.GET("/api/speakers", auth.ReadGate(APISpeakers))
	router.PUT("/api/speakers", APISpeakersSave)
	router.POST("/api/speakers/act", APISpeakersAct)
	router.GET("/api/protected", auth.ReadGate(APIProtected))
	router.POST("/api/protected", APIProtect)
	router.POST("/api/scenes", APISceneSave)
	router.POST("/api/scenes/:id/recall", APISceneRecall)
	router.DELETE("/api/scenes/:id", APISceneDelete)
	router.POST("/api/totalmix/metersource", APITotalMixSetMeterSource)
	router.GET("/api/adi/model", auth.ReadGate(APIADIModel))
	router.GET("/api/adi/metercolor", auth.ReadGate(APIMeterColor))
	router.GET("/api/signalrgb/plugin", auth.ReadGate(signalrgb.APISignalRGBPlugin))
	router.POST("/api/signalrgb/plugin/install", signalrgb.APISignalRGBPluginInstall)
	router.POST("/api/adi/metercolor/sync", APIMeterColorSync)
	router.POST("/api/adi/metercolor/push", APIMeterColorPush)
	router.POST("/api/adi/value", APIADISetValue)
	router.GET("/api/adi/backups", auth.ReadGate(adibackup.APIADIBackups))
	router.GET("/api/adi/backups/:id", auth.ReadGate(adibackup.APIADIBackup))
	router.POST("/api/adi/backups", adibackup.APIADIBackupSave)
	router.DELETE("/api/adi/backups/:id", adibackup.APIADIBackupDelete)
	router.POST("/api/totalmix/channel/:id/:action", APITotalMixChannelAction)
	router.POST("/api/totalmix/hardware/:kind/:id/level", APITotalMixHardwareLevel)
	router.POST("/api/totalmix/master/level", APITotalMixMasterLevel)
	router.POST("/api/totalmix/mix/:bus/:source/:destination", APITotalMixMixSend)
	router.POST("/api/totalmix/osc", APITotalMixOSC)
	// Live push for the console and Home Assistant: status, channel state,
	// ADI parameters and meter frames.
	router.GET("/ws", auth.ReadGate(hub.ServeWS))
	// Identity and the OIDC flow.
	router.GET("/api/auth/me", auth.Me)
	router.GET("/auth/login", auth.Login)
	router.GET("/auth/callback", auth.Callback)
	router.POST("/auth/key", auth.KeyLogin)
	router.POST("/auth/logout", auth.Logout)
	// MCP. The paths below it are older plain JSON endpoints, kept for clients
	// that use them.
	router.POST("/mcp", APIMCP)
	router.GET("/mcp/status", auth.ReadGate(MCPStatus))
	router.POST("/mcp/command", MCPCommand)
	router.GET("/mcp/unified/status", auth.ReadGate(MCPUnifiedStatus))
	router.POST("/mcp/totalmix/command", MCPTotalMixCommand)

	router.POST("/set/:channel/:param/:value", RmediySet)

	addr := cfg.Rmediator.IP + ":" + cfg.Rmediator.Port
	if cfg.Rmediator.IP == "" {
		addr = ":" + cfg.Rmediator.Port
	}
	klog.Infof("RMEdiator serving requests at %s", addr)
	if reason := auth.ValidateEmbedding(cfg); reason != "" {
		klog.Warning(reason)
	}
	if len(cfg.Auth.FrameAncestors) > 0 {
		klog.Infof("console may be framed by: %s", strings.Join(cfg.Auth.FrameAncestors, " "))
	}
	go func() {
		server := &http.Server{Addr: addr, Handler: framePolicy(sameSiteWrites(router)), ReadHeaderTimeout: 10 * time.Second}
		if err := server.ListenAndServe(); err != nil {
			klog.ErrorS(err, "RMEdiator HTTP server exited")
		}
	}()
}

type RmediatorSettings struct {
	adi.Parameter
	Current     int
	CurrentText string
}

func sanitizedConfig() config.Config {
	clean := config.Current()
	if clean.Rmediator.APIKey != "" {
		clean.Rmediator.APIKey = "configured"
	}
	if clean.Auth.OIDC.ClientSecret != "" {
		clean.Auth.OIDC.ClientSecret = "configured"
	}
	if clean.Auth.OIDC.CookieSecret != "" {
		clean.Auth.OIDC.CookieSecret = "configured"
	}
	return clean
}

func totalMixStatus() map[string]interface{} {
	cfg := config.Current()
	if totalmix.Main == nil {
		return map[string]interface{}{
			"enabled":    cfg.TotalMix.AnyEnabled(),
			"configured": cfg.TotalMix.Primary(),
		}
	}
	status := totalmix.Main.Status()
	status["configured"] = cfg.TotalMix.Primary()
	status["devices"] = len(totalmix.Services())
	return status
}

func numberPayload(r *http.Request, field string) (float64, error) {
	var raw interface{}
	if err := json.NewDecoder(r.Body).Decode(&raw); err != nil {
		return 0, fmt.Errorf("invalid JSON request")
	}
	return valueAsNumber(raw, field)
}

func boolPayload(r *http.Request, field string) (bool, error) {
	var raw interface{}
	if err := json.NewDecoder(r.Body).Decode(&raw); err != nil {
		return false, fmt.Errorf("invalid JSON request")
	}
	return valueAsBool(raw, field)
}

func valueAsNumber(raw interface{}, field string) (float64, error) {
	switch v := raw.(type) {
	case float64:
		return v, nil
	case string:
		number, err := strconv.ParseFloat(strings.TrimSpace(v), 64)
		if err == nil && !osc.Finite(number) {
			err = fmt.Errorf("%q is not a number", v)
		}
		return number, err
	case map[string]interface{}:
		if value, ok := v[field]; ok {
			return valueAsNumber(value, field)
		}
		if value, ok := v["value"]; ok {
			return valueAsNumber(value, field)
		}
	}
	return 0, fmt.Errorf("missing numeric field %q", field)
}

func valueAsBool(raw interface{}, field string) (bool, error) {
	switch v := raw.(type) {
	case bool:
		return v, nil
	case float64:
		return v != 0, nil
	case string:
		switch strings.ToUpper(strings.TrimSpace(v)) {
		case "ON", "TRUE", "1", "YES":
			return true, nil
		case "OFF", "FALSE", "0", "NO":
			return false, nil
		}
	case map[string]interface{}:
		if value, ok := v[field]; ok {
			return valueAsBool(value, field)
		}
		if value, ok := v["value"]; ok {
			return valueAsBool(value, field)
		}
	}
	return false, fmt.Errorf("missing boolean field %q", field)
}
