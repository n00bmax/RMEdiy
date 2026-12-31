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
	"github.com/n00bmax/RMEdiy/internal/totalmix"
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
	outputs, err := protectedOn(device.ID())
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
	outputs, err := setProtected(device.ID(), device.PairLeader(*req.Output), req.On)
	if err != nil {
		httpjson.Error(w, http.StatusInternalServerError, err.Error())
		return
	}
	httpjson.Write(w, http.StatusOK, map[string]interface{}{"outputs": outputs})
}

// --- fader groups -------------------------------------------------------------

// faderGroupsAt is the groups a level belongs to, of those in on.
func faderGroupsAt(s *totalmix.Service, address string, on int) int {
	at := strings.LastIndex(address, "/")
	if leaf := address[at+1:]; leaf != "volume" && leaf != "fader" {
		return 0
	}
	flags, _ := s.ValueOf(address[:at] + "/groupflags")
	return int(flags) & on
}

// outputGroups is, for each output, the groups its own level and the sends into
// it belong to, of those that are on.
func outputGroups(s *totalmix.Service) map[int]int {
	on := s.GroupsOn()
	out := map[int]int{}
	for address, v := range s.Numbers(func(a string) bool { return strings.HasSuffix(a, "/groupflags") }) {
		if _, output := sceneKind(address); int(v)&on != 0 && output >= 0 {
			out[s.PairLeader(output)] |= int(v) & on
		}
	}
	return out
}

// protectionBroken names the protected outputs that TotalMix would move along
// with what is written, because they are in the same fader group.
func protectionBroken(s *totalmix.Service, scene Scene, writes []sceneWrite) error {
	if scene.ID == undoSceneID {
		return nil
	}
	protected, err := protectedOn(s.ID())
	if err != nil || len(protected) == 0 {
		return err
	}
	on, moved := s.GroupsOn(), 0
	for _, one := range writes {
		moved |= faderGroupsAt(s, one.Address, on)
	}
	groups := outputGroups(s)
	names := []string{}
	for _, output := range protected {
		if groups[output]&moved != 0 {
			names = append(names, s.OutputName(output))
		}
	}
	if len(names) == 0 {
		return nil
	}
	return fmt.Errorf("nothing was changed: a fader group in TotalMix would move %s, which is protected. Turn the group off, or leave out the levels",
		strings.Join(names, ", "))
}
