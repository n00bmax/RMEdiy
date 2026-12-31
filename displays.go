package main

import (
	"fmt"
	"image/png"
	"net/http"
	"strconv"

	"github.com/julienschmidt/httprouter"
	"github.com/n00bmax/RMEdiy/internal/auth"
	"github.com/n00bmax/RMEdiy/internal/config"
	"github.com/n00bmax/RMEdiy/internal/httpjson"
	"github.com/n00bmax/RMEdiy/internal/screen"
	"k8s.io/klog/v2"
)

// APIDisplays lists the monitors so the console can offer them by name.
func APIDisplays(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	cfg := config.Current()
	displays := screen.ListDisplays()
	region, err := screen.Region(cfg.Sync.RGB)
	payload := map[string]interface{}{
		"displays": displays,
		"selected": cfg.Sync.RGB.Display,
		"region":   cfg.Sync.RGB.Region,
		// Without this the console cannot tell "no monitors attached" from
		// "this binary cannot see monitors", and both look like an empty list.
		"capture_available": screen.Built,
	}
	if !screen.Built {
		payload["capture_note"] = "this build has no screen capture; " +
			"use the signalrgb or manual colour source, or a build made with " +
			"-tags screencapture"
	}
	if err != nil {
		payload["error"] = err.Error()
	} else {
		payload["capturing"] = map[string]int{
			"x": region.Min.X, "y": region.Min.Y,
			"width": region.Dx(), "height": region.Dy(),
		}
	}
	httpjson.Write(w, http.StatusOK, payload)
}

// APIDisplayPreview returns a downscaled PNG of one display, so the console
// can draw the capture region over a picture of the actual screen instead of
// asking for four numbers in the dark.
//
// It is deliberately small: the picker only needs enough to recognise which
// monitor is which and where a window sits.
//
// It shows what is on the screen, so it asks for more than the right to look at
// levels.
func APIDisplayPreview(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	if !auth.RequireWrite(w, r) {
		return
	}
	index := config.Current().Sync.RGB.Display
	if raw := r.URL.Query().Get("display"); raw != "" {
		value, err := strconv.Atoi(raw)
		if err != nil {
			httpjson.Error(w, http.StatusBadRequest, "display must be a number")
			return
		}
		index = value
	}
	count := screen.Count()
	if index < 0 || index >= count {
		httpjson.Error(w, http.StatusNotFound,
			fmt.Sprintf("display %d does not exist; there are %d", index, count))
		return
	}

	shot, err := screen.Capture(index)
	if err != nil {
		httpjson.Error(w, http.StatusInternalServerError, err.Error())
		return
	}

	const maxWidth = 480
	preview := screen.Downscale(shot, maxWidth)

	w.Header().Set("Content-Type", "image/png")
	// The desktop changes constantly, so a cached preview is a stale one.
	w.Header().Set("Cache-Control", "no-store")
	if err := png.Encode(w, preview); err != nil {
		klog.V(2).ErrorS(err, "display preview encode failed")
	}
}
