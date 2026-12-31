package main

import (
	"encoding/json"
	"errors"
	"github.com/n00bmax/RMEdiy/internal/hub"
	"net/http"
	"path/filepath"
	"slices"
	"sync"

	"github.com/julienschmidt/httprouter"
	"github.com/n00bmax/RMEdiy/internal/auth"
	"github.com/n00bmax/RMEdiy/internal/httpjson"
	"github.com/n00bmax/RMEdiy/internal/store"
	"k8s.io/klog/v2"
)

// Mute all: every output that is not muted yet, and later exactly those again.
//
// TotalMix's own Global Mute is something else. It is a master switch for the mutes
// that are set, and does nothing while there are none.

type mutedOutputs struct {
	Device string   `json:"device"`
	Keys   []string `json:"keys"`   // the outputs this muted, such as out/6
	Master bool     `json:"master"` // TotalMix's Global Mute was off, and was turned on
}

var muteAll struct {
	sync.Mutex
	list   []mutedOutputs
	loaded bool
}

func muteAllPath() string { return filepath.Join(filepath.Dir(store.StatePath), "rmediy-muted.json") }

// mutedFor gives what is kept for a device. The lock is held.
func mutedFor(device string) mutedOutputs {
	if !muteAll.loaded {
		muteAll.loaded = true
		list, err := store.ReadList[mutedOutputs](muteAllPath())
		if err != nil {
			klog.Warningf("mute all: %v", err)
		}
		muteAll.list = list
	}
	for _, m := range muteAll.list {
		if m.Device == device {
			return m
		}
	}
	return mutedOutputs{Device: device}
}

func keepMuted(m mutedOutputs) error {
	muteAll.list = slices.DeleteFunc(muteAll.list, func(o mutedOutputs) bool { return o.Device == m.Device })
	if len(m.Keys) > 0 {
		muteAll.list = append(muteAll.list, m)
	}
	return store.WriteList(muteAllPath(), muteAll.list)
}

var errMutesIdle = errors.New("TotalMix's Global Mute is off, so no mute has an effect. Turn it on first, with TM mute in the mixer or in TotalMix")

// mutesIdle says whether TotalMix's Global Mute is off. A mute is then only noted.
func (s *TotalMixService) mutesIdle() bool {
	v, ok := s.controlValue("/globalmute")
	return ok && v < 0.5
}

// mutesWaiting says whether Global Mute is off with mutes set. Turning it on would then
// silence channels nobody asked about, so that is left to the user.
func (s *TotalMixService) mutesWaiting() bool {
	if !s.mutesIdle() {
		return false
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	for _, ch := range s.channels {
		if ch.Mute {
			return true
		}
	}
	return false
}

// mutedAll lists the outputs that Mute all has muted, for the status.
func (s *TotalMixService) mutedAll() []string {
	muteAll.Lock()
	defer muteAll.Unlock()
	return append([]string{}, mutedFor(s.cfg.ID).Keys...)
}

// outputKeys lists the outputs that have a mute.
func (s *TotalMixService) outputKeys() []string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	var keys []string
	for _, ch := range s.channels {
		if ch.Bus == busOutput && s.controls[memberAddress(ch.Key, "mute", 0)] != nil {
			keys = append(keys, ch.Key)
		}
	}
	slices.Sort(keys)
	return keys
}

// setMuteAll mutes every output, or brings back the ones it muted. An output that was
// muted before stays so.
func (s *TotalMixService) setMuteAll(on bool) (int, error) {
	muteAll.Lock()
	defer muteAll.Unlock()
	if err := s.answering(); err != nil {
		return 0, err
	}
	kept := mutedFor(s.cfg.ID)
	const master = "/globalmute"
	if !on {
		writes := s.groupMutes(ChannelGroup{Members: kept.Keys}, false)
		if kept.Master {
			writes = append(writes, sceneWrite{master, 0})
		}
		n, err := s.writeAll(writes)
		if err != nil {
			return n, err
		}
		return n, keepMuted(mutedOutputs{Device: s.cfg.ID})
	}
	var fresh []string
	for _, key := range s.outputKeys() {
		if len(s.groupMutes(ChannelGroup{Members: []string{key}}, true)) > 0 {
			fresh = append(fresh, key)
		}
	}
	// Pressed twice, it still knows the first ones.
	for _, key := range fresh {
		if !slices.Contains(kept.Keys, key) {
			kept.Keys = append(kept.Keys, key)
		}
	}
	writes := s.groupMutes(ChannelGroup{Members: fresh}, true)
	// A mute does nothing while the master is off.
	if s.mutesIdle() {
		writes = append(writes, sceneWrite{master, 1})
		kept.Master = true
	}
	// Kept first: after a failure half way, the ones that were muted can be brought back.
	if err := keepMuted(kept); err != nil {
		return 0, err
	}
	return s.writeAll(writes)
}

// forgetMuteAll is for a snapshot, which sets every mute itself. It is called for
// messages from TotalMix, so it does not wait for the file.
func (s *TotalMixService) forgetMuteAll() {
	go func() {
		muteAll.Lock()
		defer muteAll.Unlock()
		if len(mutedFor(s.cfg.ID).Keys) == 0 {
			return
		}
		if err := keepMuted(mutedOutputs{Device: s.cfg.ID}); err != nil {
			klog.Warningf("mute all: %v", err)
		}
		hub.Invalidate(hub.Status)
	}()
}

// APIMuteAll mutes every output, or brings back those it muted: {"on": true}.
func APIMuteAll(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	if !auth.RequireAPIKey(w, r) {
		return
	}
	device := sceneDevice(w, r)
	if device == nil {
		return
	}
	var req struct {
		On *bool `json:"on"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<10)).Decode(&req); err != nil || req.On == nil {
		httpjson.Error(w, http.StatusBadRequest, `give on, as true or false`)
		return
	}
	recallMu.Lock()
	defer recallMu.Unlock()
	n, err := device.setMuteAll(*req.On)
	hub.Invalidate(hub.Status)
	if err != nil {
		httpjson.Write(w, http.StatusBadGateway, map[string]interface{}{"applied": n, "error": err.Error()})
		return
	}
	httpjson.Write(w, http.StatusOK, map[string]interface{}{"ok": true, "applied": n})
}
