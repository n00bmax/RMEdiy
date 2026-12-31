package main

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"time"

	"github.com/julienschmidt/httprouter"
	"github.com/n00bmax/RMEdiy/internal/auth"
	"github.com/n00bmax/RMEdiy/internal/httpjson"
)

// Trim moves all open sends of one input or playback channel together. TotalMix does
// it, over its Network Remote (internal/tmremote/trim.go). What it reports back goes
// into the mirror like any other write, so undo and the history know about it.

var trimKey = regexp.MustCompile(`^(in|pb)/(\d{1,3})$`)

// Trim moves the sends of a channel such as pb/62 by a number of dB, and gives their
// levels afterwards, by output. See tmremote.Link for drag.
func (s *TotalMixService) Trim(ctx context.Context, key string, by float32, drag string) (map[int]float32, error) {
	at := trimKey.FindStringSubmatch(key)
	if at == nil {
		return nil, fmt.Errorf("trim needs an input or playback channel, such as pb/0")
	}
	if err := s.answering(); err != nil {
		return nil, err
	}
	row, source := slices.Index([]string{"in", "pb"}, at[1]), 0
	source, _ = strconv.Atoi(at[2])
	now, err := s.remote.Trim(ctx, row, source, by, drag)
	if err != nil {
		return nil, err
	}
	return s.keepTrimmed(at[1], source, now), nil
}

// keepTrimmed puts what TotalMix reported into the mirror. Outputs OSC does not show
// are left out.
func (s *TotalMixService) keepTrimmed(bus string, source int, now map[int]float32) map[int]float32 {
	shown := map[int]float32{}
	for output, db := range now {
		address := fmt.Sprintf("/mix/%s/%d/%d/fader", bus, source, output)
		s.mu.RLock()
		_, known := s.controls[address]
		s.mu.RUnlock()
		if known { // the right side of a pair has no address of its own
			s.reflectWrite(address, []interface{}{db})
			shown[output] = db
		}
	}
	return shown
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
	if !trimKey.MatchString(req.Channel) {
		httpjson.Error(w, http.StatusBadRequest, "trim needs an input or playback channel, such as pb/0")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
	defer cancel()
	recallMu.Lock()
	defer recallMu.Unlock()
	sends, err := device.Trim(ctx, req.Channel, float32(*req.By), req.Drag)
	if err != nil {
		httpjson.Error(w, http.StatusConflict, err.Error())
		return
	}
	httpjson.Write(w, http.StatusOK, map[string]interface{}{"ok": true, "sends": sends})
}
