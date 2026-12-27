package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/julienschmidt/httprouter"
)

// Choosing REW's microphone, its calibration file and where REW plays. The
// free REW allows this; what is on its Measure window, such as the level, is
// kept for REW Pro and can only be read.

// calFileName matches the names miniDSP gives its files: the microphone's
// serial number, with _90deg for a microphone that points at the ceiling, and
// the (1) a browser adds.
var calFileName = regexp.MustCompile(`(?i)^\d{7}(_90deg)?( ?\(\d+\))?\.txt$`)

// calFolders is where a download ends up. Tests replace it.
var calFolders = func() []string {
	home, err := os.UserHomeDir()
	if err != nil {
		return nil
	}
	return []string{filepath.Join(home, "Downloads"), filepath.Join(home, "Documents"), filepath.Join(home, "Desktop")}
}

// micCalFiles maps a file's name to its path. The page is only told the name:
// a path holds the user's name. A file counts when it says it is one.
func micCalFiles() map[string]string {
	found := map[string]string{}
	for _, folder := range calFolders() {
		entries, err := os.ReadDir(folder)
		if err != nil {
			continue
		}
		for _, e := range entries {
			if e.IsDir() || !calFileName.MatchString(e.Name()) || found[e.Name()] != "" {
				continue
			}
			path := filepath.Join(folder, e.Name())
			if isMicCal(path) {
				found[e.Name()] = path
			}
		}
	}
	return found
}

func isMicCal(path string) bool {
	f, err := os.Open(path)
	if err != nil {
		return false
	}
	defer f.Close()
	line, _ := bufio.NewReaderSize(f, 256).ReadSlice('\n')
	return strings.Contains(string(line), "Sens Factor")
}

type rewAudio struct {
	Input   string `json:"input,omitempty"`
	Output  string `json:"output,omitempty"`
	Channel string `json:"channel,omitempty"`
	Cal     string `json:"cal,omitempty"`
}

type rewDevice struct {
	Device string `json:"device"`
}

type rewChannel struct {
	Channel string `json:"channel"`
}

func rewAudioNow(ctx context.Context) (rewAudio, error) {
	var in, out rewDevice
	var ch rewChannel
	if err := rewCall(ctx, http.MethodGet, "/audio/java/input-device", nil, &in); err != nil {
		return rewAudio{}, err
	}
	if err := rewCall(ctx, http.MethodGet, "/audio/java/output-device", nil, &out); err != nil {
		return rewAudio{}, err
	}
	if err := rewCall(ctx, http.MethodGet, "/audio/java/output-channel", nil, &ch); err != nil {
		return rewAudio{}, err
	}
	return rewAudio{Input: in.Device, Output: out.Device, Channel: ch.Channel}, nil
}

var errREWDriver = errors.New("REW is set to ASIO, which cannot use a USB microphone and the interface together. Choose Java in REW's Preferences, Soundcard")

func rewUsesJava(ctx context.Context) error {
	var d struct {
		Driver string `json:"driver"`
	}
	if err := rewCall(ctx, http.MethodGet, "/audio/driver", nil, &d); err != nil {
		return err
	}
	if d.Driver != "Java" {
		return errREWDriver
	}
	return nil
}

// rewSettle is how long REW may take to go back on a device it said it chose.
var rewSettle = 1500 * time.Millisecond

// setREWAudio applies what is given and checks REW took it.
func setREWAudio(ctx context.Context, want rewAudio) error {
	if err := rewUsesJava(ctx); err != nil {
		return err
	}
	// REW 5.40 beta 157 answers yes to "Default Device" and returns to the
	// earlier one about a second later. The primary driver is the same output,
	// under a name that stays.
	if want.Output == "Default Device" {
		want.Output = "Primary Sound Driver"
	}
	cal := ""
	if want.Cal != "" {
		if cal = micCalFiles()[want.Cal]; cal == "" {
			return fmt.Errorf("the calibration file %q is not there any more", want.Cal)
		}
	}
	if want.Input != "" {
		if err := rewCall(ctx, http.MethodPost, "/audio/java/input-device", rewDevice{want.Input}, nil); err != nil {
			return err
		}
	}
	if want.Output != "" {
		if err := rewCall(ctx, http.MethodPost, "/audio/java/output-device", rewDevice{want.Output}, nil); err != nil {
			return err
		}
	}
	// A device is selected after the answer, brings its own channels, and only
	// counts once it has stayed.
	var held time.Time
	for {
		now, err := rewAudioNow(ctx)
		if err != nil {
			return err
		}
		if (want.Input == "" || now.Input == want.Input) && (want.Output == "" || now.Output == want.Output) {
			if held.IsZero() {
				held = time.Now()
			}
			if time.Since(held) >= rewSettle {
				break
			}
		} else {
			held = time.Time{}
		}
		select {
		case <-ctx.Done():
			return errors.New("REW did not stay on the chosen device. Choose it in REW's Preferences, Soundcard")
		case <-time.After(100 * time.Millisecond):
		}
	}
	if want.Channel != "" {
		if err := rewCall(ctx, http.MethodPost, "/audio/java/output-channel", rewChannel{want.Channel}, nil); err != nil {
			return err
		}
	}
	if cal != "" {
		if err := rewCall(ctx, http.MethodPut, "/audio/input-cal",
			map[string]interface{}{"calDataAllInputs": map[string]string{"calFilePath": cal}}, nil); err != nil {
			return err
		}
		if _, got := rewInput(ctx); !strings.EqualFold(filepath.Clean(got), filepath.Clean(cal)) {
			return errors.New("REW did not take the calibration file. Load it in REW's Preferences, Cal files")
		}
	}
	return nil
}

// APIREWAudio lists the devices REW offers and the calibration files found.
func APIREWAudio(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()
	if err := rewUsesJava(ctx); err != nil {
		writeREWError(w, err)
		return
	}
	now, err := rewAudioNow(ctx)
	if err != nil {
		writeREWError(w, err)
		return
	}
	var inputs, outputs []string
	if err := rewCall(ctx, http.MethodGet, "/audio/java/input-devices", nil, &inputs); err != nil {
		writeREWError(w, err)
		return
	}
	if err := rewCall(ctx, http.MethodGet, "/audio/java/output-devices", nil, &outputs); err != nil {
		writeREWError(w, err)
		return
	}
	var level struct {
		Value float64 `json:"value"`
		Unit  string  `json:"unit"`
	}
	if err := rewCall(ctx, http.MethodGet, "/measure/level", nil, &level); err != nil {
		writeREWError(w, err)
		return
	}
	cals := []string{}
	for name := range micCalFiles() {
		cals = append(cals, name)
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{
		"now": now, "inputs": inputs, "outputs": outputs, "calibrations": cals,
		"level": level.Value, "level_unit": level.Unit,
	})
}

// APIREWAudioSet changes REW's devices and returns what they were.
func APIREWAudioSet(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	if !requireAPIKey(w, r) {
		return
	}
	var want rewAudio
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10)).Decode(&want); err != nil {
		writeAPIError(w, http.StatusBadRequest, "invalid JSON request")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()
	before, err := rewAudioNow(ctx)
	if err == nil {
		err = setREWAudio(ctx, want)
	}
	if err != nil {
		writeREWError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{"before": before})
}
