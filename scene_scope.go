package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"path/filepath"
	"slices"
	"strconv"
	"strings"

	"github.com/julienschmidt/httprouter"
	"github.com/n00bmax/RMEdiy/internal/auth"
	"github.com/n00bmax/RMEdiy/internal/httpjson"
	"github.com/n00bmax/RMEdiy/internal/store"
)

// What a scene recall leaves alone: kinds of setting and outputs, chosen for
// one recall or kept with the scene, and outputs that no recall may touch.

// sceneKinds are the kinds a recall can leave out.
var sceneKinds = []string{"level", "mute", "mix", "eq", "roomeq", "dynamics", "other"}

// SceneSkip is a choice of what not to recall. Outputs are channel numbers; of
// a stereo pair, the left one.
type SceneSkip struct {
	Kinds   []string `json:"kinds,omitempty"`
	Outputs []int    `json:"outputs,omitempty"`
}

func (k SceneSkip) check() error {
	for _, kind := range k.Kinds {
		if !slices.Contains(sceneKinds, kind) {
			return fmt.Errorf("unknown kind %q: use %s", kind, strings.Join(sceneKinds, ", "))
		}
	}
	if len(k.Outputs) > maxGroupMembers {
		return fmt.Errorf("too many outputs")
	}
	return nil
}

func (k SceneSkip) skips(kind string, output int) bool {
	return slices.Contains(k.Kinds, kind) || slices.Contains(k.Outputs, output)
}

// sceneKind says what kind of setting an address is, and the output it belongs
// to. A send belongs to the output it feeds.
func sceneKind(address string) (string, int) {
	parts := strings.Split(address, "/")
	if len(parts) < 4 {
		return "other", -1
	}
	if parts[1] == "mix" {
		if len(parts) < 5 {
			return "mix", -1
		}
		return "mix", atoiOr(parts[4], -1)
	}
	output := atoiOr(parts[2], -1)
	switch parts[3] {
	case "volume":
		return "level", output
	case "mute":
		return "mute", output
	case "eq", "lowcut":
		return "eq", output
	case "roomeq":
		return "roomeq", output
	case "dynamics", "autolevel":
		return "dynamics", output
	}
	return "other", output
}

func atoiOr(s string, or int) int {
	if n, err := strconv.Atoi(s); err == nil {
		return n
	}
	return or
}

// pairLeader is the left output of the stereo pair an output is in, or itself.
// The right side of a pair has settings of its own, such as its Room EQ.
func (s *TotalMixService) pairLeader(output int) int {
	if output%2 == 0 {
		return output
	}
	if v, ok := s.valueOf(fmt.Sprintf("/output/%d/stereo", output-1)); ok && v > 0.5 {
		return output - 1
	}
	return output
}

// --- outputs no recall may touch --------------------------------------------

type protectedOutputs struct {
	Device  string `json:"device"`
	Outputs []int  `json:"outputs"`
}

func protectedPath() string {
	return filepath.Join(filepath.Dir(store.StatePath), "rmediy-protected.json")
}

// protectedOn lists the protected outputs of one device. The file is read each
// time, as the scenes are; an unreadable one is an error and never "none".
func protectedOn(device string) ([]int, error) {
	sceneMu.Lock()
	defer sceneMu.Unlock()
	list, err := store.ReadList[protectedOutputs](protectedPath())
	if err != nil {
		return nil, err
	}
	for _, p := range list {
		if p.Device == device {
			return p.Outputs, nil
		}
	}
	return []int{}, nil
}

func setProtected(device string, output int, on bool) ([]int, error) {
	sceneMu.Lock()
	defer sceneMu.Unlock()
	list, err := store.ReadList[protectedOutputs](protectedPath())
	if err != nil {
		return nil, err
	}
	at := slices.IndexFunc(list, func(p protectedOutputs) bool { return p.Device == device })
	if at < 0 {
		list = append(list, protectedOutputs{Device: device})
		at = len(list) - 1
	}
	outputs := slices.DeleteFunc(slices.Clone(list[at].Outputs), func(o int) bool { return o == output })
	if on {
		outputs = append(outputs, output)
		slices.Sort(outputs)
	}
	list[at].Outputs = outputs
	return outputs, store.WriteList(protectedPath(), list)
}

// APIProtected lists the outputs no scene recall may touch.
func APIProtected(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	device := sceneDevice(w, r)
	if device == nil {
		return
	}
	outputs, err := protectedOn(device.cfg.ID)
	if err != nil {
		httpjson.Error(w, http.StatusInternalServerError, err.Error())
		return
	}
	httpjson.Write(w, http.StatusOK, map[string]interface{}{"outputs": outputs})
}

// APIProtect protects an output, or lifts that: {"output": 6, "on": true}.
func APIProtect(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	if !auth.RequireAPIKey(w, r) {
		return
	}
	device := sceneDevice(w, r)
	if device == nil {
		return
	}
	var req struct {
		Output *int `json:"output"`
		On     bool `json:"on"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<10)).Decode(&req); err != nil ||
		req.Output == nil || *req.Output < 0 || *req.Output > 9999 {
		httpjson.Error(w, http.StatusBadRequest, `give the output, such as {"output": 6, "on": true}`)
		return
	}
	outputs, err := setProtected(device.cfg.ID, device.pairLeader(*req.Output), req.On)
	if err != nil {
		httpjson.Error(w, http.StatusInternalServerError, err.Error())
		return
	}
	httpjson.Write(w, http.StatusOK, map[string]interface{}{"outputs": outputs})
}

// --- fader groups -------------------------------------------------------------

// groupsOn is the fader groups that are on, as bits of a groupflags word: 12 to
// 15 for the four groups and 16 for the free one, which has no switch.
func (s *TotalMixService) groupsOn() int {
	on := 1 << 16
	for g := 1; g <= 4; g++ {
		if v, _ := s.valueOf(fmt.Sprintf("/fadergroup/%d", g)); v > 0.5 {
			on |= 1 << (11 + g)
		}
	}
	return on
}

// faderGroupsAt is the groups a level belongs to, of those in on.
func (s *TotalMixService) faderGroupsAt(address string, on int) int {
	at := strings.LastIndex(address, "/")
	if leaf := address[at+1:]; leaf != "volume" && leaf != "fader" {
		return 0
	}
	flags, _ := s.valueOf(address[:at] + "/groupflags")
	return int(flags) & on
}

// outputGroups is, for each output, the groups its own level and the sends into
// it belong to, of those that are on.
func (s *TotalMixService) outputGroups() map[int]int {
	on := s.groupsOn()
	s.mu.RLock()
	found := map[int]int{}
	for address, control := range s.controls {
		if !strings.HasSuffix(address, "/groupflags") {
			continue
		}
		v, _ := mirroredNumber(control)
		if _, output := sceneKind(address); int(v)&on != 0 && output >= 0 {
			found[output] |= int(v) & on
		}
	}
	s.mu.RUnlock()
	out := map[int]int{}
	for output, groups := range found {
		out[s.pairLeader(output)] |= groups
	}
	return out
}

// protectionBroken names the protected outputs that TotalMix would move along
// with what is written, because they are in the same fader group.
func (s *TotalMixService) protectionBroken(scene Scene, writes []sceneWrite) error {
	if scene.ID == undoSceneID {
		return nil
	}
	protected, err := protectedOn(s.cfg.ID)
	if err != nil || len(protected) == 0 {
		return err
	}
	on, moved := s.groupsOn(), 0
	for _, one := range writes {
		moved |= s.faderGroupsAt(one.Address, on)
	}
	groups := s.outputGroups()
	names := []string{}
	for _, output := range protected {
		if groups[output]&moved != 0 {
			names = append(names, s.outputName(output))
		}
	}
	if len(names) == 0 {
		return nil
	}
	return fmt.Errorf("nothing was changed: a fader group in TotalMix would move %s, which is protected. Turn the group off, or leave out the levels",
		strings.Join(names, ", "))
}

func (s *TotalMixService) outputName(output int) string {
	for _, ch := range s.Channels() {
		if ch.Type == "output" && ch.Index == output && ch.Name != "" {
			return ch.Name
		}
	}
	return fmt.Sprintf("output %d", output+1)
}
