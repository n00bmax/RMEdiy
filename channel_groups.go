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
	"time"

	"github.com/julienschmidt/httprouter"
	"github.com/n00bmax/RMEdiy/internal/auth"
	"github.com/n00bmax/RMEdiy/internal/httpjson"
	"github.com/n00bmax/RMEdiy/internal/osc"
	"github.com/n00bmax/RMEdiy/internal/store"
)

// Groups RMEdiy keeps itself. TotalMix has four of each kind and they have no
// names. One of these mutes its members, or moves their levels together.
//
// It writes to the members and leaves TotalMix's own groups alone. A level goes
// out as the value it should end at, never as a step, so members that TotalMix
// also moves together are not moved twice.

const (
	maxGroups       = 32
	maxGroupMembers = 256
	maxGroupStep    = 6 // dB in one press
)

var groupMember = regexp.MustCompile(`^(in|pb|out)/\d{1,4}$`)

type ChannelGroup struct {
	ID      string   `json:"id"`
	Name    string   `json:"name"`
	Device  string   `json:"device"`
	Members []string `json:"members"` // channel keys, such as out/6
}

var groupMu sync.Mutex

func groupPath() string { return filepath.Join(filepath.Dir(store.StatePath), "rmediy-groups.json") }

func loadGroups() ([]ChannelGroup, error) { return store.ReadList[ChannelGroup](groupPath()) }

func (g ChannelGroup) check() error {
	if g.Name == "" || len(g.Name) > 40 {
		return fmt.Errorf("a group needs a name of up to 40 characters")
	}
	if len(g.Members) > maxGroupMembers {
		return fmt.Errorf("a group takes up to %d channels", maxGroupMembers)
	}
	for _, key := range g.Members {
		if !groupMember.MatchString(key) {
			return fmt.Errorf("%q is not a channel", key)
		}
	}
	return nil
}

// putGroup saves a new group, or replaces the one with its id.
func putGroup(g ChannelGroup) error {
	groupMu.Lock()
	defer groupMu.Unlock()
	groups, err := loadGroups()
	if err != nil {
		return err
	}
	at := slices.IndexFunc(groups, func(o ChannelGroup) bool { return o.ID == g.ID && o.Device == g.Device })
	if at >= 0 {
		groups[at] = g
	} else if len(groups) >= maxGroups {
		return fmt.Errorf("there are already %d groups, which is the limit", maxGroups)
	} else {
		groups = append(groups, g)
	}
	return store.WriteList(groupPath(), groups)
}

// groupsOf lists one device's groups.
func groupsOf(device string) ([]ChannelGroup, error) {
	groupMu.Lock()
	defer groupMu.Unlock()
	all, err := loadGroups()
	out := []ChannelGroup{}
	for _, g := range all {
		if g.Device == device {
			out = append(out, g)
		}
	}
	return out, err
}

// memberAddress is where a member's mute or level is written. A source's level is
// its send into a submix, as on its strip.
func memberAddress(key, what string, submix int) string {
	bus, index, _ := strings.Cut(key, "/")
	if what == "mute" {
		return "/" + map[string]string{"in": "input", "pb": "playback", "out": "output"}[bus] + "/" + index + "/mute"
	}
	if bus == "out" {
		return "/output/" + index + "/volume"
	}
	return fmt.Sprintf("/mix/%s/%s/%d/fader", bus, index, submix)
}

// groupLevels is what moving a group by db writes. The members keep their
// distances: when one would pass the top, all move only as far as it can. One
// that reaches the bottom stops just above it, and a closed fader stays closed.
func (s *TotalMixService) groupLevels(g ChannelGroup, db float32, submix int) []sceneWrite {
	s.mu.RLock()
	defer s.mu.RUnlock()
	writes := []sceneWrite{}
	for _, key := range g.Members {
		address := memberAddress(key, "level", submix)
		now, ok := mirroredNumber(s.controls[address])
		if !ok || now <= totalMixMinDB {
			continue
		}
		top := float32(totalMixMaxDB)
		if strings.HasPrefix(key, "out/") {
			top = limitOutput(top)
		}
		db = min(db, max(0, top-now))
		writes = append(writes, sceneWrite{address, now})
	}
	for i := range writes {
		writes[i].Value = max(writes[i].Value+db, totalMixMinDB+0.5)
	}
	return writes
}

func (s *TotalMixService) groupMutes(g ChannelGroup, on bool) []sceneWrite {
	s.mu.RLock()
	defer s.mu.RUnlock()
	writes := []sceneWrite{}
	for _, key := range g.Members {
		address := memberAddress(key, "mute", 0)
		if now, ok := mirroredNumber(s.controls[address]); ok && (now > 0.5) != on {
			writes = append(writes, sceneWrite{address, float32(osc.BoolInt(on))})
		}
	}
	return writes
}

// APIGroups lists the groups of one device.
func APIGroups(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	device := sceneDevice(w, r)
	if device == nil {
		return
	}
	groups, err := groupsOf(device.cfg.ID)
	if err != nil {
		httpjson.Error(w, http.StatusInternalServerError, err.Error())
		return
	}
	httpjson.Write(w, http.StatusOK, map[string]interface{}{"groups": groups})
}

// APIGroupSave makes a group, or changes the one named by its id.
func APIGroupSave(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	if !auth.RequireAPIKey(w, r) {
		return
	}
	device := sceneDevice(w, r)
	if device == nil {
		return
	}
	var g ChannelGroup
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10)).Decode(&g); err != nil {
		httpjson.Error(w, http.StatusBadRequest, "invalid JSON request")
		return
	}
	g.Name, g.Device = strings.TrimSpace(g.Name), device.cfg.ID
	slices.Sort(g.Members)
	g.Members = slices.Compact(g.Members)
	if g.Members == nil {
		g.Members = []string{}
	}
	if g.ID == "" {
		g.ID = fmt.Sprintf("g%d", time.Now().UnixNano())
	}
	if err := g.check(); err != nil {
		httpjson.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	if err := putGroup(g); err != nil {
		httpjson.Error(w, http.StatusInternalServerError, err.Error())
		return
	}
	httpjson.Write(w, http.StatusOK, g)
}

// APIGroupDelete forgets a group. Its channels stay as they are.
func APIGroupDelete(w http.ResponseWriter, r *http.Request, p httprouter.Params) {
	if !auth.RequireAPIKey(w, r) {
		return
	}
	device := sceneDevice(w, r)
	if device == nil {
		return
	}
	groupMu.Lock()
	defer groupMu.Unlock()
	groups, err := loadGroups()
	if err == nil {
		before := len(groups)
		groups = slices.DeleteFunc(groups, func(g ChannelGroup) bool { return g.ID == p.ByName("id") && g.Device == device.cfg.ID })
		if len(groups) == before {
			httpjson.Error(w, http.StatusNotFound, "no such group")
			return
		}
		err = store.WriteList(groupPath(), groups)
	}
	if err != nil {
		httpjson.Error(w, http.StatusInternalServerError, err.Error())
		return
	}
	httpjson.Write(w, http.StatusOK, map[string]interface{}{"ok": true})
}

// APIGroupAct mutes a group's channels or moves their levels:
// {"mute": true} or {"db": -1, "submix": 6}.
func APIGroupAct(w http.ResponseWriter, r *http.Request, p httprouter.Params) {
	if !auth.RequireAPIKey(w, r) {
		return
	}
	device := sceneDevice(w, r)
	if device == nil {
		return
	}
	var req struct {
		Mute   *bool   `json:"mute"`
		DB     float32 `json:"db"`
		Submix *int    `json:"submix"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<10)).Decode(&req); err != nil {
		httpjson.Error(w, http.StatusBadRequest, "invalid JSON request")
		return
	}
	if req.Mute == nil && (req.DB == 0 || req.DB > maxGroupStep || req.DB < -maxGroupStep) {
		httpjson.Error(w, http.StatusBadRequest, fmt.Sprintf("give mute, or db from -%d to %d", maxGroupStep, maxGroupStep))
		return
	}
	groups, err := groupsOf(device.cfg.ID)
	if err != nil {
		httpjson.Error(w, http.StatusInternalServerError, err.Error())
		return
	}
	at := slices.IndexFunc(groups, func(g ChannelGroup) bool { return g.ID == p.ByName("id") })
	if at < 0 {
		httpjson.Error(w, http.StatusNotFound, "no such group")
		return
	}
	// One at a time, or two quick presses would both start from the same levels.
	recallMu.Lock()
	defer recallMu.Unlock()
	var writes []sceneWrite
	if req.Mute != nil {
		writes = device.groupMutes(groups[at], *req.Mute)
	} else {
		submix := -1 // without one, only outputs have a level to move
		if req.Submix != nil {
			submix = *req.Submix
		}
		writes = device.groupLevels(groups[at], req.DB, submix)
	}
	if n, err := device.writeAll(writes); err != nil {
		httpjson.Write(w, http.StatusBadGateway, map[string]interface{}{"applied": n, "error": err.Error()})
		return
	}
	httpjson.Write(w, http.StatusOK, map[string]interface{}{"ok": true, "applied": len(writes)})
}
