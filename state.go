package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"time"

	"k8s.io/klog/v2"
)

// Persisted device state.
//
// A mixer whose host is asleep still has a layout: the channels exist, they
// have names, and the last known fader positions are the best information
// available. Keeping that only in memory meant the console came up empty
// after every restart and showed nothing at all while the Windows machine
// slept - which, on this rig, is most of the time.
//
// So the channel list, names and last known values are written to disk and
// reloaded at startup. State restored this way is marked stale until the
// device confirms it, so nothing is ever presented as live when it is not.

const stateFileName = "rmediy-state.json"

// PersistedChannel is the part of a channel worth surviving a restart.
type PersistedChannel struct {
	Key   string  `json:"key"`
	Name  string  `json:"name"`
	Type  string  `json:"type"`
	Bus   string  `json:"bus"`
	Index int     `json:"index"`
	Level float32 `json:"level"`
	Pan   float32 `json:"pan"`
	Mute  bool    `json:"mute"`
	Solo  bool    `json:"solo"`
	Color int     `json:"color,omitempty"`
	// Custom marks a name the user set here rather than one the device
	// reported, so a later device name does not silently overwrite it.
	Custom bool `json:"custom,omitempty"`
}

// PersistedDevice is one TotalMix host's cached state.
type PersistedDevice struct {
	ID              string             `json:"id"`
	Name            string             `json:"name"`
	Device          string             `json:"device,omitempty"`
	Mode            string             `json:"mode,omitempty"`
	MainDestination int                `json:"main_destination,omitempty"`
	Channels        []PersistedChannel `json:"channels"`
	// Sends are the routing matrix. Like names, they only arrive in the
	// "send all data on start" dump, which fires when the remote controller
	// is enabled - not when RMEdiy starts. Without caching them the submix
	// selector is empty after every restart until the user toggles In Use.
	Sends []TotalMixSend `json:"sends,omitempty"`
	// Controls is the mirror of every address TotalMix has sent. It is cached
	// for the same reason as Sends and names: mutes, solos, group flags,
	// snapshots and the control-room extras arrive only in the enable dump,
	// so after a restart the mirror held three status addresses and nothing
	// else, and every page built from it was empty until somebody toggled
	// In Use. Measured on a UFX+: 3 addresses after a restart against the
	// full set before one.
	Controls []TotalMixControl `json:"controls,omitempty"`
	SavedAt  time.Time         `json:"saved_at"`
}

type persistedState struct {
	Version int                        `json:"version"`
	Devices map[string]PersistedDevice `json:"devices"`
	// MADI holds the last scan. Those devices are found by querying the MIDI
	// bus, which is a deliberate act - losing them on every restart meant the
	// rail forgot hardware that is plainly still plugged in.
	MADI *MADIScan `json:"madi,omitempty"`
}

var (
	stateMu sync.Mutex
	// Not under stateMu: that is held while the file is written, and the OSC
	// listener sets this on most messages. Waiting there stalled the meters.
	stateDirty atomic.Bool
	statePath  = resolveStatePath()
)

/* One state file per machine, wherever the binary was started from.
 *
 * statePath used to be the bare filename, so it resolved against the
 * process's working directory - and there are two of those. The installed
 * copy runs from %LOCALAPPDATA%\Programs\RMEdiy and dev-up.sh runs a build
 * from the source tree, so the machine ended up with two caches. The
 * installed one held 196 channels, 3360 sends and 19,446 mirrored control
 * addresses; the source-tree one held 93 channels and 17 addresses, and
 * whichever you got depended on how the server happened to be started.
 *
 * That is what "the channel names keep vanishing" and "we have to toggle
 * In Use again" were. The enable dump had not been lost at all - it was
 * sitting in the other file. It is the same trap as the two builds
 * fighting over port 3333, one directory along.
 *
 * So the cache lives in the user's config directory, which is the same
 * path for both: %AppData% on Windows, ~/.config on Linux, Application
 * Support on macOS. A file beside the executable or in the working
 * directory is still read when the canonical one is absent, so nothing is
 * lost on upgrade - see adoptLegacyState.
 */
func resolveStatePath() string {
	if v := os.Getenv("RMEDIY_STATE_FILE"); v != "" {
		return v
	}
	dir, err := os.UserConfigDir()
	if err != nil || dir == "" {
		// No home directory to speak of. The working directory is a worse
		// answer than it looks, but it is the one that used to be used and
		// it keeps a container with no HOME working.
		return stateFileName
	}
	home := filepath.Join(dir, "RMEdiy")
	if err := os.MkdirAll(home, 0o755); err != nil {
		klog.Warningf("cannot create %s, falling back to the working directory: %v", home, err)
		return stateFileName
	}
	return filepath.Join(home, stateFileName)
}

/* adoptLegacyState finds a cache written before the path moved.
 *
 * It looks in the working directory and beside the executable, and takes
 * the one with the most mirrored addresses rather than the newest. Newest
 * is the wrong test here: a restart writes a nearly empty cache
 * immediately, so the file that has just been truncated is always the
 * freshest one, and picking it would throw away the dump this is meant to
 * rescue.
 */
func adoptLegacyState() (persistedState, bool) {
	candidates := []string{stateFileName}
	if exe, err := os.Executable(); err == nil {
		candidates = append(candidates, filepath.Join(filepath.Dir(exe), stateFileName))
	}
	best := persistedState{}
	bestPath := ""
	bestScore := -1
	for _, path := range candidates {
		abs, err := filepath.Abs(path)
		if err != nil || abs == statePath {
			continue
		}
		data, err := os.ReadFile(abs)
		if err != nil {
			continue
		}
		var got persistedState
		if err := json.Unmarshal(data, &got); err != nil {
			continue
		}
		score := 0
		for _, dev := range got.Devices {
			score += len(dev.Controls) + len(dev.Channels) + len(dev.Sends)
		}
		if score > bestScore {
			best, bestPath, bestScore = got, abs, score
		}
	}
	if bestScore <= 0 {
		return persistedState{}, false
	}
	klog.Infof("adopting the cache at %s (%d remembered values); it will be written to %s from now on",
		bestPath, bestScore, statePath)
	return best, true
}

// loadState reads the cache. A missing or unreadable file is not an error:
// the cache is an optimisation, never a dependency.
func loadState() persistedState {
	state := persistedState{Version: 1, Devices: map[string]PersistedDevice{}}
	data, err := os.ReadFile(statePath)
	if err != nil {
		if !os.IsNotExist(err) {
			klog.V(2).Infof("could not read %s: %v", statePath, err)
		}
		if got, ok := adoptLegacyState(); ok {
			if got.Devices == nil {
				got.Devices = map[string]PersistedDevice{}
			}
			return got
		}
		return state
	}
	if err := json.Unmarshal(data, &state); err != nil {
		klog.Warningf("ignoring unreadable %s: %v", statePath, err)
		return persistedState{Version: 1, Devices: map[string]PersistedDevice{}}
	}
	if state.Devices == nil {
		state.Devices = map[string]PersistedDevice{}
	}
	return state
}

// saveState writes the cache atomically, so a crash mid-write cannot leave a
// truncated file that fails to parse on the next start.
func saveState(state persistedState) error {
	state.Version = 1
	data, err := json.Marshal(state)
	if err != nil {
		return err
	}
	temp := statePath + ".tmp"
	if err := os.WriteFile(temp, data, 0o644); err != nil {
		return err
	}
	return os.Rename(temp, filepath.Clean(statePath))
}

// Restore loads this device's cached channels into the service.
func (s *TotalMixService) Restore() {
	stateMu.Lock()
	cached, ok := loadState().Devices[s.cfg.ID]
	stateMu.Unlock()
	// Not just channels: a file can hold sends or a control mirror with no
	// channels in it, and returning here would silently skip both.
	if !ok || (len(cached.Channels) == 0 && len(cached.Sends) == 0 && len(cached.Controls) == 0) {
		return
	}

	s.mu.Lock()
	for _, channel := range cached.Channels {
		channel := channel
		id, err := channelIDFor(channel.Bus, channel.Index)
		if err != nil {
			continue
		}
		if existing, exists := s.channels[id]; exists {
			// A channel can still be created before this runs - a meter
			// message manufactures one on sight. Where that happened, the
			// live channel carries a generated name like "Output 1" and the
			// cached one carries the real name, so the real name wins. Only
			// a generated name is replaced; anything the device has since
			// told us is left alone.
			if isGeneratedName(existing.Bus, existing.Index, existing.Name) &&
				!isGeneratedName(channel.Bus, channel.Index, channel.Name) {
				existing.Name = channel.Name
				existing.Custom = channel.Custom
			}
			continue
		}
		s.channels[id] = &TotalMixChannel{
			ID:     id,
			Key:    channel.Key,
			Name:   channel.Name,
			Type:   channel.Type,
			Bus:    channel.Bus,
			Index:  channel.Index,
			Level:  channel.Level,
			Pan:    channel.Pan,
			Mute:   channel.Mute,
			Solo:   channel.Solo,
			Color:  channel.Color,
			Custom: channel.Custom,
		}
	}
	// The mirror map is created lazily when the first address arrives, so on
	// a cold start it is nil here and writing to it would panic.
	if s.controls == nil && len(cached.Controls) > 0 {
		s.controls = make(map[string]*TotalMixControl, len(cached.Controls))
	}
	// Only where the live mirror has nothing for that address: anything the
	// device has said since we started is newer than the file.
	for i := range cached.Controls {
		control := cached.Controls[i]
		if control.Address == "" {
			continue
		}
		if _, live := s.controls[control.Address]; live {
			continue
		}
		s.controls[control.Address] = &control
	}
	// An output's level and pan come from the mirror, not the cached
	// channel. /output/N/volume and /output/N/balpan were not mapped onto
	// channels until recently, so a file written before that carries every
	// output at its default -65 while the mirror beside it holds what the
	// device said - and TotalMix only re-sends them on a change or its
	// enable dump, so the default would otherwise stand until then.
	for _, ch := range s.channels {
		if ch.Bus != busOutput {
			continue
		}
		prefix := fmt.Sprintf("/output/%d/", s.addressIndex(ch.Index))
		if v, ok := mirroredNumber(s.controls[prefix+"volume"]); ok {
			ch.Level = clampDB(v)
		}
		if v, ok := mirroredNumber(s.controls[prefix+"balpan"]); ok {
			ch.Pan = clampUnit(v)
		}
	}
	if len(s.sends) == 0 && len(cached.Sends) > 0 {
		s.sends = make(map[string]*TotalMixSend, len(cached.Sends))
		for i := range cached.Sends {
			send := cached.Sends[i]
			s.sends[fmt.Sprintf("%s/%d/%d", send.Bus, send.Source, send.Destination)] = &send
		}
	}
	// The main destination, recovered rather than trusted.
	//
	// Two traps meet here. The zero-value one: destination 0 is a real
	// output pair - on a UFX+ it is the main monitors - so "is mainDest
	// still 0" cannot mean "has it been chosen". And the stale one: a file
	// written by an older build holds whatever that build picked, and
	// TotalMix only re-sends /mix/... on change or on its enable dump, so
	// a wrong value would sit there across every restart with no traffic
	// to correct it.
	//
	// So the lowest destination among the sends we just restored is used,
	// which is the same rule the live path applies, rather than the scalar
	// the file carries.
	if !s.mainDestSet {
		s.mainDest = cached.MainDestination
		for _, send := range s.sends {
			if send.Destination < s.mainDest {
				s.mainDest = send.Destination
			}
		}
		if s.cfg.MainDestination > 0 {
			s.mainDest = s.cfg.MainDestination
		}
		s.mainDestSet = true
	}
	if s.device == "" {
		s.device = cached.Device
	}
	s.restored = true
	count := len(s.channels)
	sendCount := len(s.sends)
	s.mu.Unlock()

	klog.Infof("TotalMix %q: restored %d channels and %d sends from %s (stale until the device replies)",
		s.cfg.Name, count, sendCount, statePath)
}

// mirroredNumber reads a mirrored value as a number. A restored value has
// been through JSON, so it is a float64, which firstOSCFloat does not take.
func mirroredNumber(c *TotalMixControl) (float32, bool) {
	if c == nil {
		return 0, false
	}
	switch v := c.Value.(type) {
	case float64:
		return float32(v), true
	case float32:
		return v, true
	case int32:
		return float32(v), true
	case int:
		return float32(v), true
	}
	return 0, false
}

// snapshot builds this device's persistable state.
func (s *TotalMixService) snapshot() PersistedDevice {
	s.mu.RLock()
	defer s.mu.RUnlock()
	device := PersistedDevice{
		ID:              s.cfg.ID,
		Name:            s.cfg.Name,
		Device:          s.device,
		Mode:            s.cfg.Mode,
		MainDestination: s.mainDest,
		SavedAt:         time.Now(),
	}
	for _, send := range s.sends {
		device.Sends = append(device.Sends, *send)
	}
	for _, control := range s.controls {
		device.Controls = append(device.Controls, *control)
	}
	for _, ch := range s.channels {
		device.Channels = append(device.Channels, PersistedChannel{
			Key: ch.Key, Name: ch.Name, Type: ch.Type, Bus: ch.Bus, Index: ch.Index,
			Level: ch.Level, Pan: ch.Pan, Mute: ch.Mute, Solo: ch.Solo,
			Color: ch.Color, Custom: ch.Custom,
		})
	}
	return device
}

// MarkStateDirty asks for a save on the next tick. Writes are batched because
// state changes arrive at meter rate.
func MarkStateDirty() { stateDirty.Store(true) }

// persistLoop writes the cache at most once every few seconds.
func persistLoop(stop <-chan struct{}) {
	ticker := time.NewTicker(10 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-stop:
			PersistNow()
			return
		case <-ticker.C:
			if stateDirty.Swap(false) {
				PersistNow()
			}
		}
	}
}

// PersistNow writes every device's state immediately.
func PersistNow() {
	stateMu.Lock()
	defer stateMu.Unlock()
	state := loadState()
	for _, service := range TotalMixServices() {
		state.Devices[service.cfg.ID] = service.snapshot()
	}
	if scan := LastMADIScan(); len(scan.Devices) > 0 {
		state.MADI = &scan
	}
	if err := saveState(state); err != nil {
		klog.ErrorS(err, "could not save device state", "path", statePath)
	}
}

// RestoreMADI puts the last scan back after a restart.
func RestoreMADI() {
	stateMu.Lock()
	cached := loadState().MADI
	stateMu.Unlock()
	if cached == nil || len(cached.Devices) == 0 {
		return
	}
	lastMADIScanMu.Lock()
	if len(lastMADIScan.Devices) == 0 {
		lastMADIScan = *cached
		lastMADIScan.Detail = fmt.Sprintf("%s (from the last scan, not re-queried)", cached.Detail)
	}
	lastMADIScanMu.Unlock()
	klog.Infof("restored %d MADI device(s) from %s", len(cached.Devices), statePath)
}

// SetChannelName gives a channel a name that survives restarts. The device
// never overwrites a name set here.
func (s *TotalMixService) SetChannelName(id int, name string) error {
	if s == nil {
		return fmt.Errorf("totalmix is disabled")
	}
	ch := s.ensureByID(id)
	if ch == nil {
		return fmt.Errorf("TotalMix channel id %d is out of range", id)
	}
	s.mu.Lock()
	if name == "" {
		// Clearing a custom name falls back to the generated one.
		_, label := channelKind(ch.Bus)
		ch.Name = fmt.Sprintf("%s %d", label, ch.Index+1)
		ch.Custom = false
	} else {
		ch.Name = name
		ch.Custom = true
	}
	s.mu.Unlock()

	MarkStateDirty()
	hub.Invalidate(topicChannels)
	return nil
}

// isGeneratedName reports whether a name is the placeholder ensureCreated()
// hands out, rather than one the device supplied.
func isGeneratedName(bus string, index int, name string) bool {
	if name == "" {
		return true
	}
	_, label := channelKind(bus)
	return name == fmt.Sprintf("%s %d", label, index+1)
}
