// Package api answers the REST calls for the ADI-2, the converters and the screen. What
// belongs to the mixer is in internal/desk.
package api

import (
	"encoding/json"
	"fmt"
	"github.com/julienschmidt/httprouter"
	"github.com/n00bmax/RMEdiy/internal/adi"
	"github.com/n00bmax/RMEdiy/internal/auth"
	"github.com/n00bmax/RMEdiy/internal/config"
	"github.com/n00bmax/RMEdiy/internal/httpjson"
	"github.com/n00bmax/RMEdiy/internal/madi"
	"github.com/n00bmax/RMEdiy/internal/metercolor"
	"github.com/n00bmax/RMEdiy/internal/midiport"
	"k8s.io/klog/v2"
	"net/http"
	"strconv"

	"github.com/n00bmax/RMEdiy/internal/desk"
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
	jData, err := json.Marshal(config.Public().ADI)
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

func ADIStatus(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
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
		// Lights is what each of the plugin's lights sees, as RRGGBB one after the other.
		Lights string `json:"lights"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192)).Decode(&req); err != nil {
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
	metercolor.Sync.NoteLights(req.Lights)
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
	if err := desk.SendRecorded(desk.RecorderFor(r), meta, raw); err != nil {
		httpjson.Error(w, http.StatusBadGateway, err.Error())
		return
	}
	httpjson.Write(w, http.StatusOK, map[string]interface{}{
		"ok": true, "address": req.Address, "index": req.Index,
		"value": value, "raw": raw, "unit": meta.Unit,
	})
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
