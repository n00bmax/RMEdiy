package room

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"path"
	"strings"
	"time"

	"github.com/julienschmidt/httprouter"
	"github.com/n00bmax/RMEdiy/internal/httpjson"
)

// What REW says about itself, for the Room correction page. REW Pro is only
// needed to change the measurement settings; reading them is free.

// rewStatusPaths names each answer as the page knows it. A path REW refuses is
// left out, and the page then says "not reported".
var rewStatusPaths = map[string]string{
	"audio":       "/audio/status",
	"sample_rate": "/audio/samplerate",
	"level":       "/measure/level",
	"sweep":       "/measure/sweep/configuration",
	"repetitions": "/measure/sweep/repetitions",
	"timing":      "/measure/timing/reference",
	"mode":        "/measure/measurement-mode",
	"start_delay": "/measure/start-delay",
	"protection":  "/measure/protection-options",
	"warning":     "/application/last-warning",
	"error":       "/application/last-error",
}

// APIREWStatus returns REW's audio setup, its measurement settings and the last
// thing it complained about.
func APIREWStatus(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	ctx, cancel := context.WithTimeout(r.Context(), 8*time.Second)
	defer cancel()
	var driver struct {
		Driver string `json:"driver"`
	}
	if err := rewCall(ctx, http.MethodGet, "/audio/driver", nil, &driver); err != nil {
		writeREWError(w, err)
		return
	}
	out := map[string]interface{}{"driver": driver.Driver}
	for name, path := range rewStatusPaths {
		var got json.RawMessage
		if rewCall(ctx, http.MethodGet, path, nil, &got) == nil && len(got) > 0 {
			out[name] = got
		}
	}
	if driver.Driver == "Java" {
		if now, err := rewAudioNow(ctx); err == nil {
			out["devices"] = now
		}
	}
	httpjson.Write(w, http.StatusOK, out)
}

// calName is a calibration file's name without its folder, which holds the
// user's name.
func calName(file string) string {
	return path.Base("/" + strings.ReplaceAll(file, `\`, "/"))
}

// rewSmoothing is what the page may ask for, as REW spells it.
var rewSmoothing = map[string]string{
	"none": "None", "1/48": "1/48", "1/24": "1/24", "1/12": "1/12", "1/6": "1/6", "1/3": "1/3",
}

// rewCurvePath is where one curve of a measurement is read.
func rewCurvePath(kind, smoothing string) (string, error) {
	at, ok := map[string]string{
		"measured": "/frequency-response", "predicted": "/eq/frequency-response", "target": "/target-response",
	}[kind]
	if !ok {
		return "", fmt.Errorf("no such curve")
	}
	if kind == "target" {
		return at + "?unit=SPL&ppo=48", nil
	}
	if smoothing == "" {
		smoothing = "1/12"
	}
	name, ok := rewSmoothing[smoothing]
	if !ok {
		return "", fmt.Errorf("REW has no such smoothing")
	}
	return at + "?unit=SPL&smoothing=" + name + "&ppo=48", nil
}

// setRoomCurve chooses what the response is corrected towards. Without a choice
// the target stays as it is set in REW.
func (c rewCorrection) setRoomCurve(ctx context.Context, at string) error {
	if c.Target == "" {
		return nil
	}
	want := map[string]interface{}{"addRoomCurve": c.Target == "rise"}
	if c.Target == "rise" {
		want["lowFreqRiseStartHz"] = c.RiseBelow
		want["lowFreqRiseSlopedBPerOctave"] = c.Rise
		want["highFreqFallSlopedBPerOctave"] = 0
	}
	if err := rewCall(ctx, http.MethodPut, at+"/room-curve-settings", want, nil); err != nil {
		return err
	}
	var got struct {
		Add   bool    `json:"addRoomCurve"`
		Start int     `json:"lowFreqRiseStartHz"`
		Slope float64 `json:"lowFreqRiseSlopedBPerOctave"`
	}
	if err := rewCall(ctx, http.MethodGet, at+"/room-curve-settings", nil, &got); err != nil {
		return err
	}
	if got.Add != (c.Target == "rise") || got.Add && (got.Start != c.RiseBelow || got.Slope != c.Rise) {
		return fmt.Errorf("REW did not take the target curve. Set it in REW's EQ window and choose \"as set in REW\"")
	}
	return nil
}
