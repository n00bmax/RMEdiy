package metercolor

import (
	"encoding/hex"
	"fmt"
	"github.com/n00bmax/RMEdiy/internal/hub"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/n00bmax/RMEdiy/internal/adi"
	"github.com/n00bmax/RMEdiy/internal/config"
	"k8s.io/klog/v2"
)

// Meter colour sync as a service.
//
// Previously this lived entirely inside the terminal UI: the ticker was
// created there, so nothing happened in headless mode, and nothing could
// report what the sync was actually doing. It also built its ticker from a
// bare millisecond count, which Go reads as nanoseconds - a 500 ms refresh
// became a 500 ns one.
//
// The service owns the loop, can be started and stopped at runtime, and keeps
// the last detected colour and the meter colour it mapped to so the console
// can show both.

type RGBDetected struct {
	R   int    `json:"r"`
	G   int    `json:"g"`
	B   int    `json:"b"`
	Hex string `json:"hex"`
}

type RGBSyncState struct {
	Enabled     bool        `json:"enabled"`
	Source      string      `json:"source"`
	Available   bool        `json:"available"`
	RefreshRate int         `json:"refresh_rate"`
	Detected    RGBDetected `json:"detected"`
	MappedIndex int         `json:"mapped_index"`
	MappedName  string      `json:"mapped_name"`
	LastSync    *time.Time  `json:"last_sync,omitempty"`
	Error       string      `json:"error,omitempty"`
	// SetBy names what last changed the colour, so the console can show that
	// SignalRGB is driving rather than the screen sampler.
	SetBy string `json:"set_by,omitempty"`
	// Pushes counts colours accepted from outside, and Refused counts those
	// turned away because another source owns the colour. Without these,
	// "nothing happens" gives no way to tell a SignalRGB that is not sending
	// from one whose writes are being refused.
	Pushes      int64      `json:"pushes"`
	Refused     int64      `json:"refused"`
	LastPush    *time.Time `json:"last_push,omitempty"`
	LastRefusal string     `json:"last_refusal,omitempty"`
	// SourceLive answers "is SignalRGB actually talking to us". There is no
	// connection to inspect - SignalRGB pushes over HTTP and nothing is held
	// open - so liveness can only be inferred from having been pushed to
	// recently. That is sound here because the plugin heartbeats: when the
	// canvas colour has not changed it still re-sends every 5 s rather than
	// going quiet, so silence means the plugin is not running, not that the
	// lighting is static. Without this the console showed a push count and a
	// timestamp and left the reader to work out whether that was live.
	SourceLive bool `json:"source_live"`
	// Lights is what each light of our device on SignalRGB's canvas sees, as RRGGBB
	// one after the other, row by row. Empty once SignalRGB is silent.
	Lights string `json:"lights,omitempty"`
	// SilentFor is how many seconds since the last push, so the console can
	// say how stale rather than only that it is stale.
	SilentFor int `json:"silent_for_s,omitempty"`
}

// The plugin re-sends an unchanged colour every 5 s, so three missed
// heartbeats is a confident "not running" without flapping on one dropped
// request.
const (
	pushHeartbeat = 5 * time.Second
	pushTimeout   = 3 * pushHeartbeat
)

type RGBSyncService struct {
	mu      sync.RWMutex
	enabled bool
	state   RGBSyncState
	cancel  chan struct{}
	pulse   chan struct{}
}

var Sync = &RGBSyncService{}

// meterColorNames indexes the ADI-2's meter colour list, matching parameter
// 12.33. Index 3 is monochrome, which the matcher picks for very dark or very
// bright screens rather than by hue.
var Names = []string{"Green", "Cyan", "Amber", "Monochrome", "Red", "Orange"}

// meterColorMonochrome indexes "Monochrome" in that list.
const meterColorMonochrome = 3

func Name(index int) string {
	if index >= 0 && index < len(Names) {
		return Names[index]
	}
	return fmt.Sprintf("Colour %d", index)
}

// State returns a snapshot for the API.
func (s *RGBSyncService) State() RGBSyncState {
	s.mu.RLock()
	defer s.mu.RUnlock()
	state := s.state
	state.Enabled = s.enabled
	state.Available = adi.Available.Load()
	state.RefreshRate = s.refreshRate()
	state.Source = config.Current().Sync.RGB.ColourSource()
	if state.LastPush != nil {
		silent := time.Since(*state.LastPush)
		state.SilentFor = int(silent.Seconds())
		state.SourceLive = silent < pushTimeout
	}
	if !state.SourceLive {
		state.Lights = ""
	}
	return state
}

func (s *RGBSyncService) refreshRate() int {
	rate := config.Current().Sync.RGB.RefreshRate
	if rate < 50 {
		// Anything faster floods the MIDI port and pins a core on screen
		// capture without the meters looking any smoother.
		rate = 500
	}
	return rate
}

func (s *RGBSyncService) Enabled() bool {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.enabled
}

// SetSource switches where the colour comes from. "screen" runs the sampler,
// "signalrgb" waits for SignalRGB's device plugin to push one, and "manual"
// leaves the colour alone.
//
// Only one of these may drive the device at a time: with both the sampler and
// SignalRGB writing, the meter colour flickers between whatever each of them
// picked, and neither looks broken enough to diagnose.
func (s *RGBSyncService) SetSource(source string) error {
	switch source {
	case config.RGBSourceScreen, config.RGBSourceSignalRGB, config.RGBSourceManual, config.RGBSourcePulse:
	default:
		return fmt.Errorf(
			"unknown colour source %q: want screen, signalrgb, pulse or manual", source)
	}
	// Read before the change and re-read after it, deliberately: `previous` is
	// the source being left and the save below must persist the new one, so a
	// single snapshot for both would be wrong.
	previous := config.Current().Sync.RGB.ColourSource()
	config.SetRGBSource(source)
	// The sampler only belongs to the screen source.
	if source != config.RGBSourceScreen {
		if err := s.Set(false); err != nil {
			return err
		}
	}
	if previous == config.RGBSourcePulse && source != config.RGBSourcePulse {
		s.stopPulse()
	}
	if source == config.RGBSourcePulse {
		if err := s.startPulse(); err != nil {
			return err
		}
	}
	// Persist it, or the file and the running server disagree: the console
	// shows one source, config.yaml holds another, and a restart silently
	// reverts whatever was chosen.
	if err := config.Save("config.yaml", config.Current()); err != nil {
		klog.ErrorS(err, "could not persist the meter colour source")
	}
	klog.Infof("meter colour source: %s", source)
	hub.Invalidate(hub.Status)
	return nil
}

// defaultPulseColors cycles every meter colour but monochrome, which on the
// device reads as "no colour" rather than as part of a sequence.
var defaultPulseColors = []int{0, 1, 2, 4, 5}

func pulseColors() []int {
	chosen := config.Current().Sync.RGB.PulseColors
	valid := make([]int, 0, len(chosen))
	for _, index := range chosen {
		if index >= 0 && index < len(Names) {
			valid = append(valid, index)
		}
	}
	if len(valid) == 0 {
		return defaultPulseColors
	}
	return valid
}

func pulseInterval() time.Duration {
	ms := config.Current().Sync.RGB.PulseInterval
	if ms < 100 {
		// Faster than this is just MIDI traffic: the front panel cannot
		// redraw meaningfully and the SysEx writes start to queue.
		ms = 1000
	}
	return time.Duration(ms) * time.Millisecond
}

// startPulse walks the configured colours on a timer.
func (s *RGBSyncService) startPulse() error {
	if !adi.Available.Load() {
		return fmt.Errorf("no ADI-2 is connected, so there is nothing to pulse")
	}
	s.mu.Lock()
	if s.pulse != nil {
		s.mu.Unlock()
		return nil
	}
	cancel := make(chan struct{})
	s.pulse = cancel
	s.mu.Unlock()

	interval := pulseInterval()
	go func() {
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		step := 0
		for {
			select {
			case <-cancel:
				return
			case <-ticker.C:
				colors := pulseColors()
				index := colors[step%len(colors)]
				step++
				now := time.Now()
				s.mu.Lock()
				s.state.MappedIndex = index
				s.state.MappedName = Name(index)
				s.state.LastSync = &now
				s.state.SetBy = config.RGBSourcePulse
				s.mu.Unlock()
				s.write(index)
				hub.Invalidate(hub.Status)
			}
		}
	}()
	klog.Infof("meter colour pulse every %v across %v", interval, pulseColors())
	return nil
}

func (s *RGBSyncService) stopPulse() {
	s.mu.Lock()
	if s.pulse != nil {
		close(s.pulse)
		s.pulse = nil
	}
	s.mu.Unlock()
	klog.Info("meter colour pulse stopped")
}

// NoteLights keeps the colours of the single lights for the page. An older plugin sends
// none, and anything that is not colours counts as none.
func (s *RGBSyncService) NoteLights(lights string) {
	if _, err := hex.DecodeString(lights); err != nil || len(lights)%6 != 0 || len(lights) > 64*6 {
		lights = ""
	}
	s.mu.Lock()
	s.state.Lights = lights
	s.mu.Unlock()
}

// Push records a colour set by something other than the sampler - today, the
// SignalRGB device plugin - and applies it to the ADI-2.
func (s *RGBSyncService) Push(r, g, b int, by string) (int, error) {
	if !adi.Available.Load() {
		return 0, fmt.Errorf("no ADI-2 is connected, so there is nothing to colour")
	}
	index := rgbToClosestColorIndex(r, g, b)
	now := time.Now()
	s.mu.Lock()
	changed := s.state.MappedIndex != index || s.state.SetBy != by
	s.state.Detected = RGBDetected{R: r, G: g, B: b,
		Hex: fmt.Sprintf("#%02x%02x%02x", uint8(r), uint8(g), uint8(b))}
	s.state.MappedIndex = index
	s.state.MappedName = Name(index)
	s.state.LastSync = &now
	s.state.SetBy = by
	s.state.Error = ""
	s.state.Pushes++
	s.state.LastPush = &now
	s.mu.Unlock()

	// SignalRGB renders at frame rate, so writing every push would flood the
	// MIDI port. Only a change reaches the device.
	if changed || rawMeterColor() != index {
		if err := s.write(index); err != nil {
			return index, err
		}
	}
	hub.Invalidate(hub.Status)
	return index, nil
}

// write sends the colour and keeps the reason when that fails, so the console
// does not go on showing a colour the unit never got.
func (s *RGBSyncService) write(index int) error {
	err := ChangeRequest(index)
	s.mu.Lock()
	defer s.mu.Unlock()
	s.state.Error = ""
	if err != nil {
		s.state.Error = err.Error()
	}
	return err
}

// Resume starts what was running when the program ended. The other sources
// need nothing: a push arrives by itself, and manual has nothing to do.
func (s *RGBSyncService) Resume() {
	rgb := config.Current().Sync.RGB
	if !adi.Available.Load() {
		return
	}
	var err error
	switch {
	case rgb.ColourSource() == config.RGBSourcePulse:
		err = s.startPulse()
	case rgb.ColourSource() == config.RGBSourceScreen && rgb.Enabled:
		err = s.Set(true)
	}
	if err != nil {
		klog.ErrorS(err, "could not resume the meter colour source")
	}
}

// Switch is Set as a person asks for it, so it is remembered.
func (s *RGBSyncService) Switch(enabled bool) error {
	if err := s.Set(enabled); err != nil {
		return err
	}
	config.SetRGBEnabled(enabled)
	if err := config.Save("config.yaml", config.Current()); err != nil {
		klog.ErrorS(err, "could not persist the meter colour sync")
	}
	return nil
}

// NoteRefusal records a push that was turned away, so the console can say so.
func (s *RGBSyncService) NoteRefusal(reason string) {
	s.mu.Lock()
	s.state.Refused++
	s.state.LastRefusal = reason
	s.mu.Unlock()
	hub.Invalidate(hub.Status)
}

// rawMeterColor reads the meter colour the device last reported, or -1.
func rawMeterColor() int {
	if values, ok := adi.StatusAddress(12); ok {
		if v, ok := values[33]; ok {
			return v
		}
	}
	return -1
}

// Set starts or stops the sync loop.
func (s *RGBSyncService) Set(enabled bool) error {
	if enabled && !adi.Available.Load() {
		return fmt.Errorf("no ADI-2 is connected, so there is nothing to sync")
	}
	// One read, so the message cannot name a different source from the one
	// that was rejected.
	if source := config.Current().Sync.RGB.ColourSource(); enabled && source != config.RGBSourceScreen {
		return fmt.Errorf("the colour source is %q, so the screen sampler is not used", source)
	}
	s.mu.Lock()
	if enabled == s.enabled {
		s.mu.Unlock()
		return nil
	}
	s.enabled = enabled
	if !enabled {
		if s.cancel != nil {
			close(s.cancel)
			s.cancel = nil
		}
		s.mu.Unlock()
		klog.Info("meter colour sync stopped")
		hub.Invalidate(hub.Status)
		return nil
	}
	cancel := make(chan struct{})
	s.cancel = cancel
	rate := s.refreshRate()
	s.mu.Unlock()

	go s.loop(cancel, time.Duration(rate)*time.Millisecond)
	klog.Infof("meter colour sync started at %dms", rate)
	hub.Invalidate(hub.Status)
	return nil
}

func (s *RGBSyncService) loop(cancel chan struct{}, interval time.Duration) {
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	var lastIndex = -1
	for {
		select {
		case <-cancel:
			return
		case <-ticker.C:
			index, detected, err := s.sample()
			if err != nil {
				s.mu.Lock()
				s.state.Error = err.Error()
				s.mu.Unlock()
				continue
			}
			now := time.Now()
			s.mu.Lock()
			s.state.Detected = detected
			s.state.MappedIndex = index
			s.state.MappedName = Name(index)
			s.state.LastSync = &now
			s.state.Error = ""
			s.mu.Unlock()

			// Only touch the device when the mapped colour actually changes;
			// the screen average moves constantly but the six-colour result
			// rarely does.
			if index != lastIndex {
				lastIndex = index
				s.mu.Lock()
				s.state.SetBy = "screen"
				s.mu.Unlock()
				if s.write(index) != nil {
					lastIndex = -1 // try again on the next sample
				}
			}
			hub.Invalidate(hub.Status)
		}
	}
}

// sample grabs the screen and maps it to a meter colour.
func (s *RGBSyncService) sample() (int, RGBDetected, error) {
	img, err := captureScreenArea()
	if err != nil {
		return 0, RGBDetected{}, err
	}
	r, g, b := calculateDominantColor(img)
	return rgbToClosestColorIndex(r, g, b), RGBDetected{
		R: r, G: g, B: b,
		Hex: fmt.Sprintf("#%02x%02x%02x", uint8(r), uint8(g), uint8(b)),
	}, nil
}

// Sample runs one detection without changing the device, for the console's
// "what would this pick" readout.
func (s *RGBSyncService) Sample() (RGBSyncState, error) {
	index, detected, err := s.sample()
	if err != nil {
		return s.State(), err
	}
	s.mu.Lock()
	s.state.Detected = detected
	s.state.MappedIndex = index
	s.state.MappedName = Name(index)
	s.state.Error = ""
	s.mu.Unlock()
	return s.State(), nil
}

// parseHexColour accepts "#rrggbb" or "rrggbb".
func ParseHex(hex string) (int, int, int, error) {
	hex = strings.TrimPrefix(strings.TrimSpace(hex), "#")
	if len(hex) != 6 {
		return 0, 0, 0, fmt.Errorf("colour %q is not six hex digits", hex)
	}
	value, err := strconv.ParseUint(hex, 16, 32)
	if err != nil {
		return 0, 0, 0, fmt.Errorf("colour %q is not hexadecimal", hex)
	}
	return int(value >> 16 & 0xFF), int(value >> 8 & 0xFF), int(value & 0xFF), nil
}
