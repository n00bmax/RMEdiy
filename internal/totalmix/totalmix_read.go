package totalmix

import (
	"errors"
	"fmt"
	"github.com/n00bmax/RMEdiy/internal/config"
	"strconv"
	"strings"
	"time"
)

// What the features built on the mixer ask of it.

// Change is one value written to the desk.
type Change struct {
	Device, Address string
	From, To        float64
}

// A Recorder notes what is changed through a mixer, for undo.
type Recorder interface{ Note(c Change, now time.Time) }

// errDeskAway is why nothing is written: what the mirror holds may be old, and a
// datagram to a program that is not there is lost without an error.
var ErrAway = errors.New("TotalMix does not answer, so nothing was changed")

// answering is an error unless TotalMix is there now.
func (s *Service) Answering() error {
	if !s.Online() {
		return ErrAway
	}
	return nil
}

// recorded is the same mixer, noting what is changed through it.
func (s *Service) Recorded(rec Recorder) *Service {
	if s == nil || rec == nil {
		return s
	}
	return &Service{totalMixCore: s.totalMixCore, rec: rec}
}

// valueOf is what the mirror holds. A send TotalMix has not reported is closed.
func (s *Service) ValueOf(address string) (float64, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	if control := s.controls[address]; control != nil {
		v, ok := mirroredNumber(control)
		return float64(v), ok
	}
	if strings.HasPrefix(address, "/mix/") {
		if strings.HasSuffix(address, "/fader") {
			return float64(OffDB), true
		}
		return 0, true
	}
	return 0, false
}

// mutesIdle says whether TotalMix's Global Mute is off. A mute is then only noted.
func (s *Service) MutesIdle() bool {
	v, ok := s.ControlValue("/globalmute")
	return ok && v < 0.5
}

// mutesWaiting says whether Global Mute is off with mutes set. Turning it on would then
// silence channels nobody asked about, so that is left to the user.
func (s *Service) MutesWaiting() bool {
	if !s.MutesIdle() {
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

// pairLeader is the left output of the stereo pair an output is in, or itself.
// The right side of a pair has settings of its own, such as its Room EQ.
func (s *Service) PairLeader(output int) int {
	if output%2 == 0 {
		return output
	}
	if v, ok := s.ValueOf(fmt.Sprintf("/output/%d/stereo", output-1)); ok && v > 0.5 {
		return output - 1
	}
	return output
}

// groupsOn is the fader groups that are on, as bits of a groupflags word: 12 to
// 15 for the four groups and 16 for the free one, which has no switch.
func (s *Service) GroupsOn() int {
	on := 1 << 16
	for g := 1; g <= 4; g++ {
		if v, _ := s.ValueOf(fmt.Sprintf("/fadergroup/%d", g)); v > 0.5 {
			on |= 1 << (11 + g)
		}
	}
	return on
}

func (s *Service) OutputName(output int) string {
	for _, ch := range s.Channels() {
		if ch.Type == "output" && ch.Index == output && ch.Name != "" {
			return ch.Name
		}
	}
	return fmt.Sprintf("output %d", output+1)
}

// reported is whether TotalMix has sent its settings since RMEdiy started.
func (s *Service) Reported() bool {
	_, ok := s.ControlValue("/controlroom/mainout")
	return ok && s.refreshAnswered.Load()
}

// mcpChannels leaves out the right half of a stereo pair, which has a number
// but no strip and no fader.
func (s *Service) McpChannels() []*Channel {
	out := []*Channel{}
	for _, ch := range s.Channels() {
		if ch.Type != "input" && ch.Type != "playback" && ch.Type != "output" {
			continue
		}
		if ch.Index%2 == 1 {
			if v, ok := s.ControlValue(fmt.Sprintf("/%s/%d/stereo", ch.Type, ch.Index-1)); ok && v > 0.5 {
				continue
			}
		}
		out = append(out, ch)
	}
	return out
}

// numbers reads addresses out of the mirror.
func (s *Service) Numbers(wanted func(address string) bool) map[string]float32 {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := map[string]float32{}
	for address, control := range s.controls {
		if !wanted(address) {
			continue
		}
		if v, ok := mirroredNumber(control); ok {
			out[address] = v
		}
	}
	return out
}

// playbackQuiet says whether nothing was heard on a playback pair for five seconds.
// known is false when that cannot be told: TotalMix sends no level of a channel that
// was silent all along, which says something only while it sends levels at all.
func (s *Service) PlaybackQuiet(left int, limit float64) (quiet, known bool) {
	s.mu.RLock()
	levels, remote := s.levelsLocked(), s.rmsLiveLocked()
	known = s.online && (remote || s.cfg.MetersEnabled() && s.levelMessages.Load() > 0)
	s.mu.RUnlock()
	if !known {
		return false, false
	}
	for side := left; side <= left+1; side++ {
		key := fmt.Sprintf("pb/%d", side)
		if v, ok := levels[key]; ok && float64(v) > limit || levelPast.loudest(key, 5) > limit {
			return false, true
		}
	}
	return true, true
}

// missingSends counts the outputs that this playback has no report for: those other
// sources can be sent to, and those that have a volume. An open send nobody knows of would
// play the sweep too.
func (s *Service) MissingSends(playback int) int {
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

// loopedBack says whether an input carries an output instead of its socket, and
// whether TotalMix has said so.
func (s *Service) LoopedBack(input int) (looped, known bool) {
	if s == nil {
		return false, false
	}
	at := func(n int, what string) (bool, bool) {
		v, ok := s.ControlValue(fmt.Sprintf("/output/%d/%s", n, what))
		return v > 0.5, ok
	}
	if v, ok := at(input, "loopback"); ok {
		return v, true
	}
	// The right side of a pair has no switch of its own.
	if input%2 == 1 {
		if pair, ok := at(input-1, "stereo"); ok && pair {
			return at(input-1, "loopback")
		}
	}
	return false, false
}

// deviceName is the interface TotalMix says it is showing.
func (s *Service) DeviceName() string {
	if s == nil {
		return ""
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.device
}

// ID is the name this mixer has in the settings.
func (s *Service) ID() string { return s.cfg.ID }

// Uncertain means a snapshot was loaded, which changes the desk without a word, so the
// mirror may no longer describe it.
func (s *Service) Uncertain() bool { return s.snapshotLoaded.Load() }

// Recorder is what notes the changes made through this mixer, or nil.
func (s *Service) Recorder() Recorder { return s.rec }

// Config is what the settings say about this mixer.
func (s *Service) Config() config.TotalMixConfig { return s.cfg }

// LevelMessages counts the levels TotalMix has sent.
func (s *Service) LevelMessages() uint64 { return s.levelMessages.Load() }

// History is the last changes to the desk, the newest first.
func (s *Service) History() []DeskChange { return s.history.list() }
