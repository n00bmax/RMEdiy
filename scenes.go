package main

import (
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/julienschmidt/httprouter"
)

// Scenes are snapshots RMEdiy keeps itself. TotalMix's own eight leave out
// Room EQ, and over OSC they can be loaded but not stored.
//
// What a scene may hold is a list of what is allowed, not of what is left
// out: phantom power, reference levels, loopback and names must never change
// because somebody recalled a mix.

const (
	sceneOutputs = "outputs"
	sceneMix     = "mix"
	maxScenes    = 64
	// The automatic scene a recall leaves behind, so it can be undone.
	undoSceneID = "undo"
)

var scenePatterns = map[string]*regexp.Regexp{
	sceneOutputs: regexp.MustCompile(`^/output/\d+/(volume|balpan|mute|phase|delay|crossfeed|fxreturn|` +
		`(eq|roomeq|lowcut|dynamics|autolevel)/[a-z0-9]+)$`),
	sceneMix: regexp.MustCompile(`^/mix/(in|pb)/\d+/\d+/(fader|balpan)$`),
}

type Scene struct {
	ID     string             `json:"id"`
	Name   string             `json:"name"`
	Device string             `json:"device"`
	Parts  []string           `json:"parts"`
	Saved  time.Time          `json:"saved"`
	Values map[string]float32 `json:"values"`
}

// sceneMu covers the file. recallMu keeps two recalls from interleaving.
var sceneMu, recallMu sync.Mutex

func scenePath() string {
	return filepath.Join(filepath.Dir(statePath), "rmediy-scenes.json")
}

// loadScenes reports a file it cannot read rather than returning nothing:
// treating it as empty would let the next save overwrite somebody's scenes.
func loadScenes() ([]Scene, error) {
	data, err := os.ReadFile(scenePath())
	if os.IsNotExist(err) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var scenes []Scene
	if err := json.Unmarshal(data, &scenes); err != nil {
		return nil, fmt.Errorf("%s is not readable: %w", scenePath(), err)
	}
	return scenes, nil
}

func saveScenes(scenes []Scene) error {
	data, err := json.Marshal(scenes)
	if err != nil {
		return err
	}
	temp := scenePath() + ".tmp"
	if err := os.WriteFile(temp, data, 0o644); err != nil {
		return err
	}
	return os.Rename(temp, scenePath())
}

func putScene(scene Scene) error {
	sceneMu.Lock()
	defer sceneMu.Unlock()
	scenes, err := loadScenes()
	if err != nil {
		return err
	}
	for i := range scenes {
		if scenes[i].ID == scene.ID && scenes[i].Device == scene.Device {
			scenes[i] = scene
			return saveScenes(scenes)
		}
	}
	if len(scenes) >= maxScenes {
		return fmt.Errorf("there are already %d scenes, which is the limit", maxScenes)
	}
	return saveScenes(append(scenes, scene))
}

func findScene(device, id string) (Scene, bool, error) {
	sceneMu.Lock()
	defer sceneMu.Unlock()
	scenes, err := loadScenes()
	for _, scene := range scenes {
		if scene.ID == id && scene.Device == device {
			return scene, true, err
		}
	}
	return Scene{}, false, err
}

func sceneAllows(parts []string, address string) bool {
	for _, part := range parts {
		if pattern := scenePatterns[part]; pattern != nil && pattern.MatchString(address) {
			return true
		}
	}
	return false
}

// captureScene reads the current values of the parts out of the mirror.
func (s *TotalMixService) captureScene(parts []string) map[string]float32 {
	s.mu.RLock()
	defer s.mu.RUnlock()
	values := map[string]float32{}
	for address, control := range s.controls {
		if !sceneAllows(parts, address) {
			continue
		}
		if v, ok := mirroredNumber(control); ok {
			values[address] = v
		}
	}
	return values
}

type sceneWrite struct {
	Address string
	Value   float32
}

// sceneWrites is what a recall has to send. Normally only what differs from
// the mirror; everything once a TotalMix snapshot has been loaded, because
// that changes the desk without telling us and the mirror can no longer say
// what differs.
func (s *TotalMixService) sceneWrites(scene Scene) []sceneWrite {
	all := s.snapshotLoaded.Load()
	now := s.captureScene(scene.Parts)
	writes := []sceneWrite{}
	for address, value := range scene.Values {
		// Checked again here because the file can be edited by hand.
		if !sceneAllows(scene.Parts, address) {
			continue
		}
		have, known := now[address]
		if !known || (!all && math.Abs(float64(have-value)) < 0.005) {
			continue
		}
		writes = append(writes, sceneWrite{address, value})
	}
	// Levels go last, so nothing is turned up before its EQ is in place.
	last := func(a string) bool { return strings.HasSuffix(a, "/volume") || strings.HasSuffix(a, "/mute") }
	sort.Slice(writes, func(i, j int) bool {
		if a, b := last(writes[i].Address), last(writes[j].Address); a != b {
			return b
		}
		return writes[i].Address < writes[j].Address
	})
	return writes
}

// sceneSummary is a scene without its values, which run to thousands.
func sceneSummary(s *TotalMixService, scene Scene) map[string]interface{} {
	return map[string]interface{}{
		"id": scene.ID, "name": scene.Name, "parts": scene.Parts, "saved": scene.Saved,
		"values": len(scene.Values), "changes": len(s.sceneWrites(scene)),
	}
}

func sceneDevice(w http.ResponseWriter, r *http.Request) *TotalMixService {
	device := totalMixFor(r)
	if device == nil || !device.Enabled() {
		writeAPIError(w, http.StatusServiceUnavailable, "totalmix is disabled")
		return nil
	}
	return device
}

// APIScenes lists the scenes of one device.
func APIScenes(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	device := sceneDevice(w, r)
	if device == nil {
		return
	}
	sceneMu.Lock()
	scenes, err := loadScenes()
	sceneMu.Unlock()
	if err != nil {
		writeAPIError(w, http.StatusInternalServerError, err.Error())
		return
	}
	out := []map[string]interface{}{}
	for _, scene := range scenes {
		if scene.Device == device.cfg.ID {
			out = append(out, sceneSummary(device, scene))
		}
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{"scenes": out})
}

// APISceneSave stores the desk's current state under a name.
func APISceneSave(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	if !requireAPIKey(w, r) {
		return
	}
	device := sceneDevice(w, r)
	if device == nil {
		return
	}
	var req struct {
		Name  string   `json:"name"`
		Parts []string `json:"parts"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8<<10)).Decode(&req); err != nil {
		writeAPIError(w, http.StatusBadRequest, "invalid JSON request")
		return
	}
	scene, status, err := device.saveScene(req.Name, req.Parts)
	if err != nil {
		writeAPIError(w, status, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, sceneSummary(device, scene))
}

// saveScene keeps the desk as it is now under a name.
func (device *TotalMixService) saveScene(name string, parts []string) (Scene, int, error) {
	name = strings.TrimSpace(name)
	if name == "" || len(name) > 80 {
		return Scene{}, http.StatusBadRequest, fmt.Errorf("a scene needs a name of up to 80 characters")
	}
	if len(parts) == 0 {
		parts = []string{sceneOutputs}
	}
	for _, part := range parts {
		if scenePatterns[part] == nil {
			return Scene{}, http.StatusBadRequest, fmt.Errorf("unknown part %q: use outputs or mix", part)
		}
	}
	scene := Scene{
		ID: fmt.Sprintf("s%d", time.Now().UnixNano()), Name: name, Device: device.cfg.ID,
		Parts: parts, Saved: time.Now(), Values: device.captureScene(parts),
	}
	if len(scene.Values) == 0 {
		return Scene{}, http.StatusConflict,
			fmt.Errorf("TotalMix has not sent its settings yet; toggle In Use in its OSC settings")
	}
	if err := putScene(scene); err != nil {
		return Scene{}, http.StatusInternalServerError, err
	}
	return scene, http.StatusOK, nil
}

// deleteScene reports whether there was one to delete.
func deleteScene(device, id string) (bool, error) {
	sceneMu.Lock()
	defer sceneMu.Unlock()
	scenes, err := loadScenes()
	if err != nil {
		return false, err
	}
	for i, scene := range scenes {
		if scene.ID == id && scene.Device == device {
			return true, saveScenes(append(scenes[:i], scenes[i+1:]...))
		}
	}
	return false, nil
}

// APISceneRecall writes a scene back, keeping the state it replaces.
func APISceneRecall(w http.ResponseWriter, r *http.Request, p httprouter.Params) {
	if !requireAPIKey(w, r) {
		return
	}
	device := sceneDevice(w, r)
	if device == nil {
		return
	}
	applied, code, err := device.recallScene(p.ByName("id"))
	if err != nil {
		writeJSON(w, code, map[string]interface{}{"applied": applied, "error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{"ok": true, "applied": applied})
}

// recallScene writes a scene to the desk and says how many values it changed.
// On an error the code is the HTTP status that fits it.
func (device *TotalMixService) recallScene(id string) (int, int, error) {
	recallMu.Lock()
	defer recallMu.Unlock()
	scene, ok, err := findScene(device.cfg.ID, id)
	if err != nil {
		return 0, http.StatusInternalServerError, err
	}
	if !ok {
		return 0, http.StatusNotFound, fmt.Errorf("no such scene")
	}
	writes := device.sceneWrites(scene)
	if len(writes) > 0 {
		undo := Scene{
			ID: undoSceneID, Name: "Before " + strings.TrimPrefix(scene.Name, "Before "), Device: device.cfg.ID,
			Parts: scene.Parts, Saved: time.Now(), Values: device.captureScene(scene.Parts),
		}
		if err := putScene(undo); err != nil {
			return 0, http.StatusInternalServerError, fmt.Errorf("nothing was changed, the undo could not be saved: %w", err)
		}
	}
	for i, one := range writes {
		if err := device.SetControl(one.Address, one.Value); err != nil {
			return i, http.StatusBadGateway, fmt.Errorf("stopped after %d of %d, at %s: %w", i, len(writes), one.Address, err)
		}
		// OSC over UDP has no flow control, so do not send it all at once.
		if i%16 == 15 {
			time.Sleep(5 * time.Millisecond)
		}
	}
	return len(writes), http.StatusOK, nil
}

// SceneChange is one setting a recall would write.
type SceneChange struct {
	Address string  `json:"address"`
	Now     float32 `json:"now"`
	Scene   float32 `json:"scene"`
}

// APISceneChanges lists what recalling a scene would change. It writes nothing.
func APISceneChanges(w http.ResponseWriter, r *http.Request, p httprouter.Params) {
	device := sceneDevice(w, r)
	if device == nil {
		return
	}
	scene, ok, err := findScene(device.cfg.ID, p.ByName("id"))
	if err != nil {
		writeAPIError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if !ok {
		writeAPIError(w, http.StatusNotFound, "no such scene")
		return
	}
	now := device.captureScene(scene.Parts)
	changes := []SceneChange{}
	for _, one := range device.sceneWrites(scene) {
		changes = append(changes, SceneChange{one.Address, now[one.Address], one.Value})
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{
		"name": scene.Name, "changes": changes,
		// After a snapshot the mirror no longer says what the desk is set to.
		"uncertain": device.snapshotLoaded.Load(),
	})
}

// APISceneDelete forgets a scene. It changes nothing on the desk.
func APISceneDelete(w http.ResponseWriter, r *http.Request, p httprouter.Params) {
	if !requireAPIKey(w, r) {
		return
	}
	device := sceneDevice(w, r)
	if device == nil {
		return
	}
	found, err := deleteScene(device.cfg.ID, p.ByName("id"))
	if err != nil {
		writeAPIError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if found {
		writeJSON(w, http.StatusOK, map[string]interface{}{"ok": true})
		return
	}
	writeAPIError(w, http.StatusNotFound, "no such scene")
}
