// Package desk is everything done to a TotalMix desk: writes and their order, undo,
// scenes, groups, speaker sets, and the REST calls for them.
package desk

import (
	"context"
	"encoding/json"
	"math"
	"net/http"
	"time"

	"github.com/julienschmidt/httprouter"
	"github.com/n00bmax/RMEdiy/internal/auth"
	"github.com/n00bmax/RMEdiy/internal/httpjson"
	"github.com/n00bmax/RMEdiy/internal/totalmix"
)

// totalMixFor resolves the ?device= selector on a request, and notes for undo
// what a request from the console changes.
func For(r *http.Request) *totalmix.Service {
	return totalmix.ByID(r.URL.Query().Get("device")).Recorded(RecorderFor(r))
}

func sceneDevice(w http.ResponseWriter, r *http.Request) *totalmix.Service {
	device := For(r)
	if device == nil || !device.Enabled() {
		httpjson.Error(w, http.StatusServiceUnavailable, "totalmix is disabled")
		return nil
	}
	return device
}

// APIHistory lists the last changes to one desk.
func APIHistory(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	device := sceneDevice(w, r)
	if device == nil {
		return
	}
	httpjson.Write(w, http.StatusOK, map[string]interface{}{"changes": device.History()})
}

// APITotalMixTrim moves all open sends of one channel.
func APITotalMixTrim(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	if !auth.RequireAPIKey(w, r) {
		return
	}
	device := sceneDevice(w, r)
	if device == nil {
		return
	}
	var req struct {
		Channel string   `json:"channel"`
		By      *float64 `json:"by"`
		Drag    string   `json:"drag"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<10)).Decode(&req); err != nil || req.By == nil || math.Abs(*req.By) > 71 || len(req.Drag) > 64 {
		httpjson.Error(w, http.StatusBadRequest, "give channel, such as pb/0, and by, a number of dB up to 71")
		return
	}
	if !totalmix.TrimKey.MatchString(req.Channel) {
		httpjson.Error(w, http.StatusBadRequest, "trim needs an input or playback channel, such as pb/0")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
	defer cancel()
	RecallMu.Lock()
	defer RecallMu.Unlock()
	sends, err := device.Trim(ctx, req.Channel, float32(*req.By), req.Drag)
	if err != nil {
		httpjson.Error(w, http.StatusConflict, err.Error())
		return
	}
	httpjson.Write(w, http.StatusOK, map[string]interface{}{"ok": true, "sends": sends})
}
