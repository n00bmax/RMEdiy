package main

import (
	"fmt"
	"image"
	"image/color"
	"image/png"
	"net/http"
	"strconv"

	"github.com/julienschmidt/httprouter"
	"github.com/n00bmax/RMEdiy/internal/httpjson"
	"k8s.io/klog/v2"
)

// Display selection for the meter colour sync.
//
// The capture used to take four arguments and ignore all of them, always
// grabbing display 0 whole. On a multi-monitor desk that is the wrong screen
// as often as not, and averaging a 4K display to pick one of six colours is
// wasted work besides.
//
// So the display is configurable, and a region within it can be given - which
// also makes it possible to match whatever area SignalRGB's Screen Ambience is
// sampling, so the ADI-2's meters and the PC lights agree without either
// pushing colour to the other.

// Display describes one monitor.
type Display struct {
	Index   int  `json:"index"`
	X       int  `json:"x"`
	Y       int  `json:"y"`
	Width   int  `json:"width"`
	Height  int  `json:"height"`
	Primary bool `json:"primary"`
}

func (d Display) String() string {
	return fmt.Sprintf("display %d: %dx%d at %d,%d", d.Index, d.Width, d.Height, d.X, d.Y)
}

// ListDisplays enumerates the monitors the capture layer can see.
func ListDisplays() []Display {
	count := numActiveDisplays()
	displays := make([]Display, 0, count)
	for i := 0; i < count; i++ {
		b := displayBounds(i)
		displays = append(displays, Display{
			Index: i, X: b.Min.X, Y: b.Min.Y,
			Width: b.Dx(), Height: b.Dy(),
			// The primary display is the one whose origin is 0,0.
			Primary: b.Min.X == 0 && b.Min.Y == 0,
		})
	}
	return displays
}

// captureRegion works out what to grab from the configured display and region.
// The region is relative to the chosen display, so moving a monitor does not
// invalidate it. A zero width or height means the whole display.
func captureRegion(cfg RGBConfig) (image.Rectangle, error) {
	count := numActiveDisplays()
	if count == 0 {
		return image.Rectangle{}, fmt.Errorf("no displays are available to capture")
	}
	index := cfg.Display
	if index < 0 || index >= count {
		if index != 0 {
			// Do not silently sample the wrong screen.
			return image.Rectangle{}, fmt.Errorf(
				"sync.rgb.display is %d but only %d display(s) exist", index, count)
		}
		index = 0
	}

	bounds := displayBounds(index)
	if cfg.Region.Width <= 0 || cfg.Region.Height <= 0 {
		return bounds, nil
	}

	region := image.Rect(
		bounds.Min.X+cfg.Region.X,
		bounds.Min.Y+cfg.Region.Y,
		bounds.Min.X+cfg.Region.X+cfg.Region.Width,
		bounds.Min.Y+cfg.Region.Y+cfg.Region.Height,
	)
	// Clip to the display rather than failing: a region left over from a
	// larger monitor should still sample something sensible.
	region = region.Intersect(bounds)
	if region.Empty() {
		return image.Rectangle{}, fmt.Errorf(
			"sync.rgb.region falls outside %s", Display{Index: index,
				X: bounds.Min.X, Y: bounds.Min.Y, Width: bounds.Dx(), Height: bounds.Dy()})
	}
	return region, nil
}

// APIDisplays lists the monitors so the console can offer them by name.
func APIDisplays(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	cfg := currentConfig()
	displays := ListDisplays()
	region, err := captureRegion(cfg.Sync.RGB)
	payload := map[string]interface{}{
		"displays": displays,
		"selected": cfg.Sync.RGB.Display,
		"region":   cfg.Sync.RGB.Region,
		// Without this the console cannot tell "no monitors attached" from
		// "this binary cannot see monitors", and both look like an empty list.
		"capture_available": screenCaptureBuilt,
	}
	if !screenCaptureBuilt {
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
	if !requireWrite(w, r) {
		return
	}
	index := currentConfig().Sync.RGB.Display
	if raw := r.URL.Query().Get("display"); raw != "" {
		value, err := strconv.Atoi(raw)
		if err != nil {
			httpjson.Error(w, http.StatusBadRequest, "display must be a number")
			return
		}
		index = value
	}
	count := numActiveDisplays()
	if index < 0 || index >= count {
		httpjson.Error(w, http.StatusNotFound,
			fmt.Sprintf("display %d does not exist; there are %d", index, count))
		return
	}

	shot, err := captureDisplay(index)
	if err != nil {
		httpjson.Error(w, http.StatusInternalServerError, err.Error())
		return
	}

	const maxWidth = 480
	preview := downscale(shot, maxWidth)

	w.Header().Set("Content-Type", "image/png")
	// The desktop changes constantly, so a cached preview is a stale one.
	w.Header().Set("Cache-Control", "no-store")
	if err := png.Encode(w, preview); err != nil {
		klog.V(2).ErrorS(err, "display preview encode failed")
	}
}

// downscale box-filters an image to at most maxWidth across. Nearest-neighbour
// would alias window edges into noise at these ratios.
func downscale(src *image.RGBA, maxWidth int) image.Image {
	bounds := src.Bounds()
	if bounds.Dx() <= maxWidth {
		return src
	}
	factor := bounds.Dx() / maxWidth
	if factor < 1 {
		factor = 1
	}
	outW, outH := bounds.Dx()/factor, bounds.Dy()/factor
	out := image.NewRGBA(image.Rect(0, 0, outW, outH))
	for y := 0; y < outH; y++ {
		for x := 0; x < outW; x++ {
			var sr, sg, sb, n uint32
			for dy := 0; dy < factor; dy++ {
				for dx := 0; dx < factor; dx++ {
					c := src.RGBAAt(bounds.Min.X+x*factor+dx, bounds.Min.Y+y*factor+dy)
					sr += uint32(c.R)
					sg += uint32(c.G)
					sb += uint32(c.B)
					n++
				}
			}
			if n == 0 {
				continue
			}
			out.SetRGBA(x, y, color.RGBA{uint8(sr / n), uint8(sg / n), uint8(sb / n), 255})
		}
	}
	return out
}
