package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"math"
	"net/http"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/julienschmidt/httprouter"
	"github.com/n00bmax/RMEdiy/internal/auth"
	"github.com/n00bmax/RMEdiy/internal/httpjson"
	"github.com/n00bmax/RMEdiy/internal/store"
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
	// Skip is what recalling this scene leaves alone.
	Skip SceneSkip `json:"skip"`
	// Submix is the output whose mix was on screen, as the console says it.
	Submix *int `json:"submix,omitempty"`
}

// sceneMu covers the file. recallMu keeps two recalls from interleaving.
var sceneMu, recallMu sync.Mutex

func scenePath() string {
	return filepath.Join(filepath.Dir(store.StatePath), "rmediy-scenes.json")
}

func loadScenes() ([]Scene, error) { return store.ReadList[Scene](scenePath()) }

func saveScenes(scenes []Scene) error { return store.WriteList(scenePath(), scenes) }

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

// sceneWrites is what a recall has to send: what differs, without what the
// scene or the protected outputs leave alone. The automatic scene ignores the
// protection, which it already carries from the recall it takes back: an output
// protected since then would otherwise stay as the recall left it.
func (s *TotalMixService) sceneWrites(scene Scene) ([]sceneWrite, error) {
	skip := scene.Skip
	if scene.ID != undoSceneID {
		protected, err := protectedOn(s.cfg.ID)
		if err != nil {
			return nil, err
		}
		skip.Outputs = append(slices.Clone(skip.Outputs), protected...)
	}
	return slices.DeleteFunc(s.sceneDiff(scene), func(one sceneWrite) bool {
		kind, output := sceneKind(one.Address)
		return skip.skips(kind, s.pairLeader(output))
	}), nil
}

// sceneDiff is everything in which the desk differs from a scene. It is the
// whole scene once a TotalMix snapshot has been loaded, because that changes
// the desk without telling us and the mirror can no longer say what differs.
func (s *TotalMixService) sceneDiff(scene Scene) []sceneWrite {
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
	sort.Slice(writes, func(i, j int) bool { return writes[i].Address < writes[j].Address })
	return writes
}

// sceneSummary is a scene without its values, which run to thousands.
func sceneSummary(s *TotalMixService, scene Scene) map[string]interface{} {
	out := map[string]interface{}{
		"id": scene.ID, "name": scene.Name, "parts": scene.Parts, "saved": scene.Saved,
		"values": len(scene.Values), "skip": scene.Skip, "submix": scene.Submix,
	}
	if writes, err := s.sceneWrites(scene); err == nil {
		out["changes"] = len(writes)
	}
	return out
}

func sceneDevice(w http.ResponseWriter, r *http.Request) *TotalMixService {
	device := totalMixFor(r)
	if device == nil || !device.Enabled() {
		httpjson.Error(w, http.StatusServiceUnavailable, "totalmix is disabled")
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
		httpjson.Error(w, http.StatusInternalServerError, err.Error())
		return
	}
	out := []map[string]interface{}{}
	for _, scene := range scenes {
		if scene.Device == device.cfg.ID {
			out = append(out, sceneSummary(device, scene))
		}
	}
	httpjson.Write(w, http.StatusOK, map[string]interface{}{"scenes": out})
}

// APIScene is one scene with its values, for keeping it in a file.
func APIScene(w http.ResponseWriter, r *http.Request, p httprouter.Params) {
	device := sceneDevice(w, r)
	if device == nil {
		return
	}
	scene, ok, err := findScene(device.cfg.ID, p.ByName("id"))
	if err != nil {
		httpjson.Error(w, http.StatusInternalServerError, err.Error())
		return
	}
	if !ok {
		httpjson.Error(w, http.StatusNotFound, "no such scene")
		return
	}
	httpjson.Write(w, http.StatusOK, scene)
}

// APISceneSave stores the desk's current state under a name, or a scene from a
// file when the request brings its values.
func APISceneSave(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	if !auth.RequireAPIKey(w, r) {
		return
	}
	device := sceneDevice(w, r)
	if device == nil {
		return
	}
	var req struct {
		Name   string             `json:"name"`
		Parts  []string           `json:"parts"`
		Values map[string]float32 `json:"values"`
		Skip   SceneSkip          `json:"skip"`
		Submix *int               `json:"submix"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<20)).Decode(&req); err != nil {
		httpjson.Error(w, http.StatusBadRequest, "invalid JSON request")
		return
	}
	scene, status, err := device.saveScene(Scene{Name: req.Name, Parts: req.Parts, Values: req.Values, Skip: req.Skip, Submix: req.Submix})
	if err != nil {
		httpjson.Error(w, status, err.Error())
		return
	}
	httpjson.Write(w, http.StatusOK, sceneSummary(device, scene))
}

// saveScene keeps the desk as it is now under a name. A scene that brings its
// own values keeps those, as far as a scene may hold them.
func (device *TotalMixService) saveScene(scene Scene) (Scene, int, error) {
	name, parts := strings.TrimSpace(scene.Name), scene.Parts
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
	if err := scene.Skip.check(); err != nil {
		return Scene{}, http.StatusBadRequest, err
	}
	scene.ID, scene.Name, scene.Device = fmt.Sprintf("s%d", time.Now().UnixNano()), name, device.cfg.ID
	scene.Parts, scene.Saved = parts, time.Now()
	if scene.Values != nil {
		maps.DeleteFunc(scene.Values, func(address string, _ float32) bool { return !sceneAllows(parts, address) })
		if len(scene.Values) == 0 {
			return Scene{}, http.StatusBadRequest, fmt.Errorf("there is nothing in this file that a scene can hold")
		}
	} else {
		if err := device.answering(); err != nil {
			return Scene{}, http.StatusServiceUnavailable, fmt.Errorf("TotalMix does not answer, so its settings now are not known")
		}
		scene.Values = device.captureScene(parts)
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

// APISceneRecall writes a scene back, keeping the state it replaces. The request
// may say what to leave alone this time; keep stores that with the scene.
func APISceneRecall(w http.ResponseWriter, r *http.Request, p httprouter.Params) {
	if !auth.RequireAPIKey(w, r) {
		return
	}
	device := sceneDevice(w, r)
	if device == nil {
		return
	}
	var req struct {
		Skip *SceneSkip `json:"skip"`
		Keep bool       `json:"keep"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10)).Decode(&req); err != nil && !errors.Is(err, io.EOF) {
		httpjson.Error(w, http.StatusBadRequest, "invalid JSON request")
		return
	}
	if req.Skip != nil {
		if err := req.Skip.check(); err != nil {
			httpjson.Error(w, http.StatusBadRequest, err.Error())
			return
		}
	}
	applied, code, err := device.recallScene(p.ByName("id"), req.Skip, req.Keep)
	if err != nil {
		httpjson.Write(w, code, map[string]interface{}{"applied": applied, "error": err.Error()})
		return
	}
	httpjson.Write(w, http.StatusOK, map[string]interface{}{"ok": true, "applied": applied})
}

// recallScene writes a scene to the desk and says how many values it changed.
// Without skip, the scene's own choice counts; keep makes skip that choice.
// On an error the code is the HTTP status that fits it.
func (device *TotalMixService) recallScene(id string, skip *SceneSkip, keep bool) (int, int, error) {
	recallMu.Lock()
	defer recallMu.Unlock()
	if err := device.answering(); err != nil {
		return 0, http.StatusServiceUnavailable, err
	}
	scene, ok, err := findScene(device.cfg.ID, id)
	if err != nil {
		return 0, http.StatusInternalServerError, err
	}
	if !ok {
		return 0, http.StatusNotFound, fmt.Errorf("no such scene")
	}
	if skip != nil {
		scene.Skip = *skip
		if keep && scene.ID != undoSceneID {
			if err := putScene(scene); err != nil {
				return 0, http.StatusInternalServerError, err
			}
		}
	}
	writes, err := device.sceneWrites(scene)
	if err != nil {
		return 0, http.StatusInternalServerError, fmt.Errorf("nothing was changed: %w", err)
	}
	if err := device.protectionBroken(scene, writes); err != nil {
		return 0, http.StatusConflict, err
	}
	if len(writes) > 0 {
		undo := Scene{
			ID: undoSceneID, Name: "Before " + strings.TrimPrefix(scene.Name, "Before "), Device: device.cfg.ID,
			Parts: scene.Parts, Saved: time.Now(), Values: map[string]float32{},
		}
		// Only what this recall replaces, so going back leaves the rest alone too.
		now := device.captureScene(scene.Parts)
		for _, one := range writes {
			undo.Values[one.Address] = now[one.Address]
		}
		if err := putScene(undo); err != nil {
			return 0, http.StatusInternalServerError, fmt.Errorf("nothing was changed, the undo could not be saved: %w", err)
		}
	}
	extra := 0
	if device.snapshotLoaded.Load() {
		writes, extra = closedFirst(writes)
	}
	if n, err := device.writeAll(writes); err != nil {
		return max(0, n-extra), http.StatusBadGateway, err
	}
	return len(writes) - extra, http.StatusOK, nil
}

// writeAll sends a list of settings in an order that is safe (desk_writes.go), and says
// how many went out. It sends none while TotalMix does not answer.
func (device *TotalMixService) writeAll(writes []sceneWrite) (int, error) {
	if len(writes) == 0 {
		return 0, nil
	}
	if err := device.answering(); err != nil {
		return 0, err
	}
	for i, one := range device.quietOrder(writes) {
		if err := device.SetControl(one.Address, one.Value); err != nil {
			return i, fmt.Errorf("stopped after %d of %d, at %s: %w", i, len(writes), one.Address, err)
		}
		// OSC over UDP has no flow control, so do not send it all at once.
		if i%16 == 15 {
			time.Sleep(5 * time.Millisecond)
		}
	}
	return len(writes), nil
}

// SceneChange is one setting a recall would write.
type SceneChange struct {
	Address string  `json:"address"`
	Now     float32 `json:"now"`
	Scene   float32 `json:"scene"`
	Kind    string  `json:"kind"`
	Output  int     `json:"output"`
	// Groups is the fader groups that are on and that this level moves.
	Groups int `json:"groups,omitempty"`
}

// APISceneChanges lists everything in which the desk differs from a scene, and
// what a recall would leave alone. It writes nothing.
func APISceneChanges(w http.ResponseWriter, r *http.Request, p httprouter.Params) {
	device := sceneDevice(w, r)
	if device == nil {
		return
	}
	scene, ok, err := findScene(device.cfg.ID, p.ByName("id"))
	if err != nil {
		httpjson.Error(w, http.StatusInternalServerError, err.Error())
		return
	}
	if !ok {
		httpjson.Error(w, http.StatusNotFound, "no such scene")
		return
	}
	protected := []int{}
	if scene.ID != undoSceneID {
		if protected, err = protectedOn(device.cfg.ID); err != nil {
			httpjson.Error(w, http.StatusInternalServerError, err.Error())
			return
		}
	}
	on := device.groupsOn()
	now := device.captureScene(scene.Parts)
	changes := []SceneChange{}
	for _, one := range device.sceneDiff(scene) {
		kind, output := sceneKind(one.Address)
		changes = append(changes, SceneChange{one.Address, now[one.Address], one.Value, kind, device.pairLeader(output), device.faderGroupsAt(one.Address, on)})
	}
	httpjson.Write(w, http.StatusOK, map[string]interface{}{
		"name": scene.Name, "changes": changes, "skip": scene.Skip, "protected": protected,
		"output_groups": device.outputGroups(),
		// After a snapshot the mirror no longer says what the desk is set to.
		"uncertain": device.snapshotLoaded.Load(),
	})
}

// APISceneDelete forgets a scene. It changes nothing on the desk.
func APISceneDelete(w http.ResponseWriter, r *http.Request, p httprouter.Params) {
	if !auth.RequireAPIKey(w, r) {
		return
	}
	device := sceneDevice(w, r)
	if device == nil {
		return
	}
	found, err := deleteScene(device.cfg.ID, p.ByName("id"))
	if err != nil {
		httpjson.Error(w, http.StatusInternalServerError, err.Error())
		return
	}
	if found {
		httpjson.Write(w, http.StatusOK, map[string]interface{}{"ok": true})
		return
	}
	httpjson.Error(w, http.StatusNotFound, "no such scene")
}
