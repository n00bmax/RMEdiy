package desk

import (
	"encoding/json"
	"fmt"
	"github.com/julienschmidt/httprouter"
	"github.com/n00bmax/RMEdiy/internal/auth"
	"github.com/n00bmax/RMEdiy/internal/config"
	"github.com/n00bmax/RMEdiy/internal/httpjson"
	"github.com/n00bmax/RMEdiy/internal/osc"
	"github.com/n00bmax/RMEdiy/internal/totalmix"
	"net/http"
	"strconv"
	"strings"
	"time"
)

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
	httpjson.Write(w, http.StatusOK, Status())
}

func APITotalMixChannels(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	device := For(r)
	if device == nil {
		httpjson.Write(w, http.StatusOK, []*totalmix.Channel{})
		return
	}
	httpjson.Write(w, http.StatusOK, device.Channels())
}

// APITotalMixSends returns the routing matrix: how much of each source
// channel reaches each destination output pair.
func APITotalMixSends(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	device := For(r)
	if device == nil {
		httpjson.Write(w, http.StatusOK, map[string]interface{}{"sends": []totalmix.Send{}})
		return
	}
	httpjson.Write(w, http.StatusOK, map[string]interface{}{
		"main_destination": device.MainDestination(),
		"sends":            device.Sends(),
	})
}

// APITotalMixControls exposes every OSC address the device has reported.
// Optional ?prefix=/mix/ narrows the list.
func APITotalMixControls(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	device := For(r)
	if device == nil {
		httpjson.Write(w, http.StatusOK, []totalmix.Control{})
		return
	}
	httpjson.Write(w, http.StatusOK, device.Controls(r.URL.Query().Get("prefix")))
}

// APITotalMixSetMeterSource is kept for older clients.
func APITotalMixSetMeterSource(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	device := For(r)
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
	device := For(r)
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
// Bounded twice: maxBody before decoding, because a count checked after
// the decode has already paid for the allocation, and maxBulkWrites after it.
const maxBulkWrites = 8192

func APITotalMixSetControls(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	device := For(r)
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

func APITotalMixMeters(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	device := For(r)
	if device == nil {
		httpjson.Write(w, http.StatusOK, map[string]float32{})
		return
	}
	httpjson.Write(w, http.StatusOK, Meters(device))
}

// APITotalMixOSCLog returns the most recent inbound OSC messages with what
// RMEdiy made of each one. This is the tool for confirming an address against a
// real device: anything tagged "unmatched" is an address this build ignores.
func APITotalMixOSCLog(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	device := For(r)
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

func APITotalMixChannelAction(w http.ResponseWriter, r *http.Request, ps httprouter.Params) {
	device := For(r)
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
		value, err := httpjson.Number(r, "value")
		if err == nil {
			err = device.SetChannelLevel(id, float32(value))
		}
		if err != nil {
			httpjson.Error(w, http.StatusBadRequest, err.Error())
			return
		}
	case "pan":
		value, err := httpjson.Number(r, "value")
		if err == nil {
			err = device.SetChannelPan(id, float32(value))
		}
		if err != nil {
			httpjson.Error(w, http.StatusBadRequest, err.Error())
			return
		}
	case "mute":
		value, err := httpjson.Bool(r, "mute")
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
		value, err := httpjson.Bool(r, "solo")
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
	device := For(r)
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
	value, err := httpjson.Number(r, "value")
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
	device := For(r)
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
	value, err := httpjson.Number(r, "value")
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
	device := For(r)
	if !auth.RequireAPIKey(w, r) {
		return
	}
	if device == nil || !device.Enabled() {
		httpjson.Error(w, http.StatusServiceUnavailable, "totalmix is disabled")
		return
	}
	value, err := httpjson.Number(r, "value")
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
	device := For(r)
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

func Status() map[string]interface{} {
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
