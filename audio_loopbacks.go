package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"

	"github.com/julienschmidt/httprouter"
	"k8s.io/klog/v2"
)

// An output without Loopback has no audio in Windows. Often another channel
// carries the same mix and can be measured, so the user can say which one stands
// in for it. Only the audio measurement uses this. Levels, RMS and peaks are
// always the output's own.

const maxAudioLoopbacks = 256

// AudioLoopback says where an output is measured.
type AudioLoopback struct {
	Output string `json:"output"` // out/0
	Source string `json:"source"` // out/30, or an input a cable leads back to
}

type loopbackMap map[string]string

var (
	loopbackMu  sync.Mutex
	loopbacks   loopbackMap // replaced as a whole, never changed in place
	loopbackKey = regexp.MustCompile(`^(out|in)/\d{1,4}$`)
)

func loopbackPath() string {
	return filepath.Join(filepath.Dir(statePath), "rmediy-loopbacks.json")
}

func newLoopbackMap(list []AudioLoopback) loopbackMap {
	out := loopbackMap{}
	for _, l := range list {
		out[l.Output] = l.Source
	}
	return out
}

func loadLoopbacks() {
	list, err := readJSONList[AudioLoopback](loopbackPath())
	if err != nil {
		klog.Warningf("assigned loopbacks: %v", err)
		return
	}
	loopbackMu.Lock()
	loopbacks = newLoopbackMap(list)
	loopbackMu.Unlock()
}

func currentLoopbacks() loopbackMap {
	loopbackMu.Lock()
	defer loopbackMu.Unlock()
	return loopbacks
}

// cell names the channels that are really measured for a cell.
func (l loopbackMap) cell(cell string) string {
	keys := strings.Split(cell, ",")
	for i, key := range keys {
		if source, ok := l[key]; ok {
			keys[i] = source
		}
	}
	return strings.Join(keys, ",")
}

// sources turns what the pages show into what has to be measured for it.
func (l loopbackMap) sources(r shownRequest) shownRequest {
	each := func(cells []string) []string {
		var out []string
		for _, cell := range cells {
			if cell = l.cell(cell); !slices.Contains(out, cell) {
				out = append(out, cell)
			}
		}
		return out
	}
	return shownRequest{RMS: r.RMS, Bands: each(r.Bands), Fine: each(r.Fine), Loud: each(r.Loud), Phase: each(r.Phase), Sides: each(r.Sides)}
}

// name gives what was measured to the cells it was measured for.
func (l loopbackMap) name(f audioFrame, r shownRequest) audioFrame {
	return audioFrame{Seconds: f.Seconds, Bands: named(l, f.Bands, r.Bands), Fine: named(l, f.Fine, r.Fine), Loud: named(l, f.Loud, r.Loud),
		Phase: named(l, f.Phase, r.Phase), Sides: named(l, f.Sides, r.Sides)}
}

func named[T any](l loopbackMap, got map[string]T, cells []string) map[string]T {
	out := map[string]T{}
	for _, cell := range cells {
		if v, ok := got[l.cell(cell)]; ok {
			out[cell] = v
		}
	}
	return out
}

// keys adds the outputs that are measured somewhere else, and leaves out those
// whose place cannot be measured.
func (l loopbackMap) keys(measured []string) []string {
	out := slices.DeleteFunc(slices.Clone(measured), func(key string) bool { return l[key] != "" })
	for output, source := range l {
		if slices.Contains(measured, source) {
			out = append(out, output)
		}
	}
	slices.Sort(out)
	return out
}

func APIAudioLoopbacks(w http.ResponseWriter, _ *http.Request, _ httprouter.Params) {
	loopbackMu.Lock()
	defer loopbackMu.Unlock()
	list, err := readJSONList[AudioLoopback](loopbackPath())
	if err != nil {
		writeAPIError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if list == nil {
		list = []AudioLoopback{}
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{"loopbacks": list})
}

// APIAudioLoopbacksSave replaces the list: {"loopbacks": [{"output": "out/0", "source": "out/30"}]}.
func APIAudioLoopbacksSave(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	if !requireAPIKey(w, r) {
		return
	}
	var req struct {
		Loopbacks []AudioLoopback `json:"loopbacks"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&req); err != nil || req.Loopbacks == nil {
		writeAPIError(w, http.StatusBadRequest, "send the whole list as loopbacks")
		return
	}
	if len(req.Loopbacks) > maxAudioLoopbacks {
		writeAPIError(w, http.StatusBadRequest, fmt.Sprintf("up to %d outputs", maxAudioLoopbacks))
		return
	}
	next := newLoopbackMap(req.Loopbacks)
	for _, l := range req.Loopbacks {
		switch {
		case !loopbackKey.MatchString(l.Output) || !strings.HasPrefix(l.Output, "out/"):
			writeAPIError(w, http.StatusBadRequest, fmt.Sprintf("%q is not an output, such as out/0", l.Output))
			return
		case !loopbackKey.MatchString(l.Source) || l.Source == l.Output:
			writeAPIError(w, http.StatusBadRequest, fmt.Sprintf("%s: %q is not another output or an input", l.Output, l.Source))
			return
		case next[l.Source] != "":
			writeAPIError(w, http.StatusBadRequest, fmt.Sprintf("%s: %s is itself measured somewhere else", l.Output, l.Source))
			return
		}
	}
	if len(next) != len(req.Loopbacks) {
		writeAPIError(w, http.StatusBadRequest, "an output is in the list twice")
		return
	}
	loopbackMu.Lock()
	// A file that cannot be read is somebody's work, not an empty list.
	_, err := readJSONList[AudioLoopback](loopbackPath())
	if err == nil {
		err = writeJSONList(loopbackPath(), req.Loopbacks)
	}
	if err == nil {
		loopbacks = next
	}
	loopbackMu.Unlock()
	if err != nil {
		writeAPIError(w, http.StatusInternalServerError, err.Error())
		return
	}
	hub.Invalidate(topicStatus)
	writeJSON(w, http.StatusOK, map[string]interface{}{"loopbacks": req.Loopbacks})
}
