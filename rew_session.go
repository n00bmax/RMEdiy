package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/julienschmidt/httprouter"
	"github.com/n00bmax/RMEdiy/internal/auth"
	"github.com/n00bmax/RMEdiy/internal/httpjson"
	"github.com/n00bmax/RMEdiy/internal/store"
	"k8s.io/klog/v2"
)

// A room measurement needs the desk and REW set up in a way nobody wants to
// keep: one playback pair sent to one speaker and nowhere else. The server
// keeps what was there and puts it back, because the page that asked for it can
// be reloaded or closed at any moment.

type rewSession struct {
	// ID is known to the page that prepared it, and to no other.
	ID       string             `json:"id"`
	Device   string             `json:"device"`
	Enable   string             `json:"enable"`
	Playback int                `json:"playback"`
	Before   map[string]float32 `json:"before"`
	Audio    *rewAudio          `json:"audio,omitempty"`
	// Corrected is set once filters were written: the Room EQ then stays on.
	Corrected bool `json:"corrected"`

	deadline time.Time
}

// rewLease is how long a session outlives its page. A browser may slow the
// timers of a hidden page to one a minute, and measuring means looking at REW.
const rewLease = 150 * time.Second

var (
	rewSessionMu  sync.Mutex
	rewSessionNow *rewSession
	// rewLinkDelay is the time TotalMix gets to report the sends it moved along
	// with the one that was written.
	rewLinkDelay = 400 * time.Millisecond
	rewRoomEQ    = regexp.MustCompile(`^/output/(\d+)/roomeq/enable$`)
)

func rewSessionPath() string {
	return filepath.Join(filepath.Dir(store.StatePath), "rmediy-measure.json")
}

func (s *rewSession) save() error {
	data, err := json.Marshal(s)
	if err != nil {
		return err
	}
	temp := rewSessionPath() + ".tmp"
	if err := os.WriteFile(temp, data, 0o644); err != nil {
		return err
	}
	return os.Rename(temp, rewSessionPath())
}

// numbers reads addresses out of the mirror.
func (s *TotalMixService) numbers(wanted func(address string) bool) map[string]float32 {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := map[string]float32{}
	for address, control := range s.controls {
		if !wanted(address) {
			continue
		}
		switch v := control.Value.(type) {
		case float32:
			out[address] = v
		case int32:
			out[address] = float32(v)
		}
	}
	return out
}

// sessionCovers says which addresses a session may move: every send of the
// playback pair, because outputs linked in TotalMix move together, and its mute
// and the Room EQ switch.
func sessionCovers(playback int, enable string) func(string) bool {
	sends := regexp.MustCompile(fmt.Sprintf(`^/mix/pb/%d/\d+/(fader|balpan)$`, playback))
	mute := fmt.Sprintf("/playback/%d/mute", playback)
	return func(address string) bool {
		return address == enable || (playback >= 0 && (address == mute || sends.MatchString(address)))
	}
}

func shut(v float32) bool { return v <= -65 }

// putBack writes what differs from before, closing sends before opening any,
// and looks again: a linked output moves on its own.
func (s *rewSession) putBack(device *TotalMixService) error {
	if device == nil || !device.Online() {
		return errors.New("TotalMix does not answer")
	}
	covers := func(address string) bool { _, ok := s.Before[address]; return ok }
	for round := 0; ; round++ {
		now := device.numbers(covers)
		var differs []string
		for address, before := range s.Before {
			if address == s.Enable && s.Corrected {
				continue
			}
			value, ok := now[address]
			if !ok {
				return errors.New("TotalMix has not reported its routing yet")
			}
			if strings.HasSuffix(address, "/fader") && shut(value) && shut(before) {
				continue
			}
			if math.Abs(float64(value-before)) > 0.05 {
				differs = append(differs, address)
			}
		}
		if len(differs) == 0 && round > 0 {
			return nil
		}
		if round == 5 {
			return fmt.Errorf("TotalMix keeps changing %s", strings.Join(differs, ", "))
		}
		sort.Slice(differs, func(i, j int) bool { return s.Before[differs[i]] < s.Before[differs[j]] })
		for _, address := range differs {
			if err := device.SetControl(address, float64(s.Before[address])); err != nil {
				return err
			}
		}
		time.Sleep(rewLinkDelay)
	}
}

// endREWSession puts desk and REW back. The caller holds rewSessionMu. The desk
// has to succeed; REW may have been closed by now.
func endREWSession() error {
	s := rewSessionNow
	if s == nil {
		return nil
	}
	if err := s.putBack(totalMixByID(s.Device)); err != nil {
		return err
	}
	if s.Audio != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
		defer cancel()
		if err := setREWAudio(ctx, rewAudio{Output: s.Audio.Output, Channel: s.Audio.Channel}); err != nil {
			klog.InfoS("REW's output was not put back", "reason", err.Error())
		}
	}
	rewSessionNow = nil
	if err := os.Remove(rewSessionPath()); err != nil && !os.IsNotExist(err) {
		return err
	}
	return nil
}

// StartREWSessions ends a session whose page is gone, including one that was
// running when RMEdiy stopped.
func StartREWSessions() {
	rewSessionMu.Lock()
	if data, err := os.ReadFile(rewSessionPath()); err == nil {
		var s rewSession
		if json.Unmarshal(data, &s) == nil {
			s.deadline = time.Now().Add(rewLease)
			rewSessionNow = &s
		}
	}
	rewSessionMu.Unlock()
	go func() {
		said := ""
		for range time.Tick(5 * time.Second) {
			rewSessionMu.Lock()
			if s := rewSessionNow; s != nil && time.Now().After(s.deadline) {
				if err := endREWSession(); err == nil {
					klog.Info("put the desk back after a room measurement whose page is gone")
					said = ""
				} else if err.Error() != said {
					said = err.Error()
					klog.InfoS("cannot put the desk back yet", "reason", said)
				}
			}
			rewSessionMu.Unlock()
		}
	}()
}

type rewSessionRequest struct {
	ID       string   `json:"id"`       // chosen by the page
	Replaces string   `json:"replaces"` // the page's own earlier session
	Take     bool     `json:"take"`     // end another page's
	Enable   string   `json:"enable"`
	Playback int      `json:"playback"` // -1: the user routes REW
	Send     float64  `json:"send"`
	Audio    rewAudio `json:"audio"`
}

// playbackQuiet says whether nothing was heard on a playback pair for five seconds.
// known is false when that cannot be told: TotalMix sends no level of a channel that
// was silent all along, which says something only while it sends levels at all.
func (s *TotalMixService) playbackQuiet(left int) (quiet, known bool) {
	s.mu.RLock()
	levels, remote := s.levelsLocked(), s.rmsLiveLocked()
	known = s.online && (remote || s.cfg.MetersEnabled() && s.levelMessages.Load() > 0)
	s.mu.RUnlock()
	if !known {
		return false, false
	}
	for side := left; side <= left+1; side++ {
		key := fmt.Sprintf("pb/%d", side)
		if v, ok := levels[key]; ok && v > rewQuiet || levelPast.loudest(key, 5) > rewQuiet {
			return false, true
		}
	}
	return true, true
}

const rewQuiet = -90

// quietPlaybacks lists the left sides of the pairs nothing plays on.
func (s *TotalMixService) quietPlaybacks() []int {
	free := []int{}
	for _, ch := range s.Channels() {
		if ch.Type == "playback" && ch.Index%2 == 0 {
			if quiet, known := s.playbackQuiet(ch.Index); quiet && known {
				free = append(free, ch.Index)
			}
		}
	}
	return free
}

// missingSends counts the outputs that this playback has no report for: those other
// sources can be sent to, and those that have a volume. An open send nobody knows of would
// play the sweep too.
func (s *TotalMixService) missingSends(playback int) int {
	s.mu.RLock()
	defer s.mu.RUnlock()
	all, own := map[string]bool{}, 0
	mine := fmt.Sprintf("/mix/pb/%d/", playback)
	for address := range s.controls {
		at, ok := strings.CutSuffix(address, "/fader")
		if !ok || !strings.HasPrefix(at, "/mix/") {
			continue
		}
		all[at[strings.LastIndexByte(at, '/')+1:]] = true
		if strings.HasPrefix(address, mine) {
			own++
		}
	}
	for address := range s.controls {
		at, ok := strings.CutSuffix(address, "/volume")
		if !ok || !strings.HasPrefix(at, "/output/") {
			continue
		}
		at = strings.TrimPrefix(at, "/output/")
		n, err := strconv.Atoi(at)
		if err != nil || all[at] || n%2 == 1 && all[strconv.Itoa(n-1)] {
			continue // the right side of a pair has no send of its own
		}
		all[at] = true
	}
	return len(all) - own
}

// checkREWSession refuses a request that cannot be carried out, before anything that is
// running is touched.
func checkREWSession(device *TotalMixService, req rewSessionRequest) error {
	if rewRoomEQ.FindStringSubmatch(req.Enable) == nil || req.Playback < -1 || req.Send > 0 || req.Send < -65 || len(req.ID) > 64 {
		return errors.New("that is not a speaker and a playback pair")
	}
	if _, ok := device.controlValue(req.Enable); !ok {
		return errors.New("TotalMix has not reported a Room EQ for that output")
	}
	if req.Playback < 0 {
		return nil
	}
	if n := device.missingSends(req.Playback); n > 0 {
		return fmt.Errorf("TotalMix has not reported all sends of that playback yet (%d are missing), so the sweep could reach other speakers", n)
	}
	return nil
}

// startREWSession sets REW up, then the desk, opening the speaker last so that
// nothing plays before the other sends are closed.
func startREWSession(ctx context.Context, device *TotalMixService, req rewSessionRequest) (*rewSession, error) {
	if err := checkREWSession(device, req); err != nil {
		return nil, err
	}
	output, err := strconv.Atoi(rewRoomEQ.FindStringSubmatch(req.Enable)[1])
	if err != nil {
		return nil, err
	}
	s := &rewSession{ID: req.ID, Device: device.cfg.ID, Enable: req.Enable, Playback: req.Playback,
		Before: device.numbers(sessionCovers(req.Playback, req.Enable)), deadline: time.Now().Add(rewLease)}
	speaker := fmt.Sprintf("/mix/pb/%d/%d/", req.Playback, output)
	if _, ok := s.Before[speaker+"fader"]; !ok && req.Playback >= 0 {
		return nil, errors.New("TotalMix has not reported that playback's sends")
	}
	audio, err := rewAudioNow(ctx)
	if err != nil {
		return nil, err
	}
	if req.Audio.Output != "" {
		s.Audio = &audio
	}
	// On disk before anything changes.
	if err := s.save(); err != nil {
		return nil, err
	}
	rewSessionNow = s
	if err := setREWAudio(ctx, req.Audio); err != nil {
		return nil, errors.Join(err, endREWSession())
	}
	type write struct {
		address string
		value   float64
	}
	writes := []write{{req.Enable, 0}}
	if req.Playback >= 0 {
		for address, value := range s.Before {
			if strings.HasSuffix(address, "/fader") && address != speaker+"fader" && !shut(value) {
				writes = append(writes, write{address, float64(totalMixOffDB)})
			}
		}
		writes = append(writes, write{fmt.Sprintf("/playback/%d/mute", req.Playback), 0},
			write{speaker + "balpan", 0}, write{speaker + "fader", req.Send})
	}
	for _, w := range writes {
		if before, ok := s.Before[w.address]; !ok || float64(before) == w.value {
			continue
		}
		if err := device.SetControl(w.address, w.value); err != nil {
			return nil, errors.Join(err, endREWSession())
		}
	}
	return s, nil
}

// alsoPlaying names the outputs TotalMix opened along with the speaker.
func (s *rewSession) alsoPlaying(device *TotalMixService) []string {
	names := []string{}
	if s.Playback < 0 {
		return names
	}
	own := rewRoomEQ.FindStringSubmatch(s.Enable)[1]
	open := device.numbers(sessionCovers(s.Playback, ""))
	for _, ch := range device.Channels() {
		at := fmt.Sprintf("/mix/pb/%d/%d/fader", s.Playback, ch.Index)
		if v, ok := open[at]; ok && ch.Type == "output" && strconv.Itoa(ch.Index) != own && !shut(v) {
			names = append(names, ch.Name)
		}
	}
	return names
}

// APIREWSessionStart prepares a measurement of one speaker.
func APIREWSessionStart(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	if !auth.RequireAPIKey(w, r) {
		return
	}
	device := totalMixFor(r)
	if device == nil || !device.Online() {
		httpjson.Error(w, http.StatusServiceUnavailable, "TotalMix does not answer")
		return
	}
	var req rewSessionRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10)).Decode(&req); err != nil {
		httpjson.Error(w, http.StatusBadRequest, "invalid JSON request")
		return
	}
	// Not the request's context: a page that leaves must not stop this halfway.
	ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
	defer cancel()
	rewSessionMu.Lock()
	defer rewSessionMu.Unlock()
	if req.ID == "" {
		token, err := auth.RandomToken()
		if err != nil {
			httpjson.Error(w, http.StatusInternalServerError, err.Error())
			return
		}
		req.ID = token
	}
	if err := checkREWSession(device, req); err != nil {
		httpjson.Error(w, http.StatusConflict, err.Error())
		return
	}
	if _, err := rewAudioNow(ctx); err != nil {
		writeREWError(w, err)
		return
	}
	own := rewSessionNow != nil && rewSessionNow.ID == req.Replaces
	if rewSessionNow != nil && !own && !req.Take {
		httpjson.Write(w, http.StatusConflict, map[string]interface{}{"taken": true, "error": "another page is measuring"})
		return
	}
	// A page's own pair is exempt, for the last sweep may have been a moment ago.
	if quiet, known := device.playbackQuiet(req.Playback); req.Playback >= 0 && !(own && rewSessionNow.Playback == req.Playback) && !(quiet && known) {
		httpjson.Error(w, http.StatusConflict, "something plays on that playback pair, or its level is not known")
		return
	}
	if err := endREWSession(); err != nil {
		httpjson.Error(w, http.StatusConflict, "the earlier routing could not be put back: "+err.Error())
		return
	}
	s, err := startREWSession(ctx, device, req)
	if err != nil {
		writeREWError(w, err)
		return
	}
	time.Sleep(rewLinkDelay)
	httpjson.Write(w, http.StatusOK, map[string]interface{}{
		"id": s.ID, "also": s.alsoPlaying(device), "eq_was_on": s.Before[s.Enable] != 0,
	})
}

// APIREWSessionKeep is the page saying it is still there.
func APIREWSessionKeep(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	if !auth.RequireAPIKey(w, r) {
		return
	}
	var req struct {
		ID        string `json:"id"`
		Corrected bool   `json:"corrected"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<10)).Decode(&req); err != nil {
		httpjson.Error(w, http.StatusBadRequest, "invalid JSON request")
		return
	}
	rewSessionMu.Lock()
	defer rewSessionMu.Unlock()
	s := rewSessionNow
	if s != nil && s.ID != req.ID {
		s = nil // somebody else's
	}
	if s != nil {
		s.deadline = time.Now().Add(rewLease)
		if s.Corrected != req.Corrected {
			s.Corrected = req.Corrected
			if err := s.save(); err != nil {
				httpjson.Error(w, http.StatusInternalServerError, err.Error())
				return
			}
		}
	}
	httpjson.Write(w, http.StatusOK, map[string]interface{}{"active": s != nil})
}

// APIREWSessionEnd puts everything back. It takes the id of the session, or take=1 from
// somebody who means to end another page's.
func APIREWSessionEnd(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	if !auth.RequireAPIKey(w, r) {
		return
	}
	rewSessionMu.Lock()
	defer rewSessionMu.Unlock()
	q := r.URL.Query()
	if s := rewSessionNow; s != nil && s.ID != q.Get("id") && q.Get("take") != "1" {
		httpjson.Write(w, http.StatusConflict, map[string]interface{}{"taken": true, "error": "another page is measuring"})
		return
	}
	if err := endREWSession(); err != nil {
		// The loop keeps trying.
		if rewSessionNow != nil {
			rewSessionNow.deadline = time.Time{}
		}
		httpjson.Error(w, http.StatusBadGateway, err.Error())
		return
	}
	httpjson.Write(w, http.StatusOK, map[string]interface{}{"ok": true})
}
