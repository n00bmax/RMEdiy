package main

import (
	"errors"
	"fmt"
	"math"
	"net"
	"reflect"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"k8s.io/klog/v2"
)

// TotalMix fader range in dB. Global OSC sends and accepts absolute dB values
// within these bounds; the classic layout uses a 0..1 taper instead.
const (
	totalMixMinDB = float32(-65)
	totalMixMaxDB = float32(6)
)

// Bus identifiers. These match the short names TotalMix uses in Global OSC
// meter addresses (/level/in/3), and map onto the longer names it uses for
// channel addresses (/input/3/mute).
const (
	busInput    = "in"
	busPlayback = "pb"
	busOutput   = "out"
)

// Channel id ranges kept stable for the REST API and the Home Assistant
// integration: inputs start at 0, software playback at 500, hardware outputs
// at 1000, and classic-mode submix pseudo channels at 2000.
const (
	idBasePlayback = 500
	idBaseOutput   = 1000
	idBaseSubmix   = 2000
)

type TotalMixChannel struct {
	ID    int     `json:"id"`
	Key   string  `json:"key"`
	Name  string  `json:"name"`
	Type  string  `json:"type"`
	Bus   string  `json:"bus"`
	Index int     `json:"index"`
	Level float32 `json:"level"`
	Pan   float32 `json:"pan"`
	Mute  bool    `json:"mute"`
	Solo  bool    `json:"solo"`
	// Color is TotalMix's own strip colour index, so the console can match it.
	Color int `json:"color,omitempty"`
	// Custom marks a name set in RMEdiy rather than generated, so it is not
	// overwritten and it survives restarts.
	Custom bool `json:"custom,omitempty"`
}

// TotalMixSend is one cell of the routing matrix: how much of a source
// channel reaches a destination output pair.
//
// Verified against a Fireface UFX+ on TotalMix FX Global OSC:
//
//	/mix/in/38/52/fader      dB, -300 means off, up to +6
//	/mix/pb/0/52/balpan      -1 hard left, 0 centre, +1 hard right
//	/mix/in/36/52/solo       0 or 1
//	/mix/in/36/52/groupflags bit field
type TotalMixSend struct {
	Bus         string  `json:"bus"`
	Source      int     `json:"source"`
	Destination int     `json:"destination"`
	Level       float32 `json:"level"`
	Pan         float32 `json:"pan"`
	Solo        bool    `json:"solo"`
	GroupFlags  int     `json:"group_flags"`
}

// TotalMixControl is one OSC address the device has reported, with its last
// known value. Anything here can be written back through the control API.
type TotalMixControl struct {
	Address string        `json:"address"`
	Value   interface{}   `json:"value"`
	Type    string        `json:"type"`
	Args    []interface{} `json:"args,omitempty"`
	Updated time.Time     `json:"updated"`
	Matched string        `json:"matched"`
}

// totalMixOffDB is what TotalMix sends for a fader that is all the way down.
// It is well below the -65 dB the faders otherwise span.
const totalMixOffDB = float32(-300)

// TotalMixService is one TotalMix. A request from the console gets it with a
// recorder, which notes what it changes for undo; everything else is shared.
type TotalMixService struct {
	*totalMixCore
	rec *undoRecorder
}

type totalMixCore struct {
	cfg      TotalMixConfig
	conn     *net.UDPConn
	listener *net.UDPConn
	hold     holdFeed
	rms      rmsFeed

	mu       sync.RWMutex
	channels map[int]*TotalMixChannel
	meters   map[string]float32
	// The highest of each since peaksSince last asked.
	tops   map[string]float32
	master float32
	device string
	// status holds whatever /status/... fields TotalMix reports.
	status map[string]interface{}
	// sends is the routing matrix, keyed "bus/source/destination". This is
	// what Global OSC actually reports: a fader in TotalMix's GUI is the send
	// from a source channel to the submix currently in view, not a property of
	// the channel on its own.
	sends map[string]*TotalMixSend
	// mainDest is the destination treated as "the" output for the flat channel
	// list. Zero means use the lowest destination seen.
	mainDest    int
	mainDestSet bool

	// levelMessages counts inbound /level messages, so the meter rate can be
	// measured rather than guessed. The console paints at 60 fps and the hub
	// can flush at 20 Hz, but neither sets the pace - TotalMix does, and
	// nothing at this end can raise it.
	levelMessages atomic.Uint64

	// A rolling rate, so "how fast is the source" is answerable rather than
	// arguable. level_messages on its own is a cumulative counter: reading
	// it twice and subtracting is what every measurement in this repo has
	// had to do by hand, and the settings sheet told people to look for a
	// meter_hz that did not exist. The ring holds one sample a second.
	rateMu     sync.Mutex
	rateRing   [16]rateSample
	rateNext   int
	rateFilled bool
	// messages counts every inbound OSC message, level or not. Without it
	// a stall in the level stream cannot be told apart from a stall in the
	// whole feed: TotalMix goes quiet on /level for about two seconds at a
	// time, and the question of whether it is busy sending something else
	// during that window has no answer from the level counter alone.
	messages atomic.Uint64

	history deskHistory

	// controlsDropped counts addresses refused because the mirror is full.
	// Anything above zero means either a genuinely enormous device or
	// someone putting junk on the OSC port, and both need to be visible.
	controlsDropped atomic.Uint64
	// snapshotLoaded is set once a TotalMix snapshot has been loaded. That
	// changes the desk with no feedback, so the mirror may be wrong after it.
	snapshotLoaded atomic.Bool
	// refreshPending folds refresh requests made close together into one.
	refreshPending atomic.Bool
	// refreshAnswered is set once TotalMix has replied to /sendall, which only
	// versions with the FX 2.1 command set do.
	refreshAnswered atomic.Bool

	// controls mirrors every address TotalMix has reported, with its latest
	// value. RME have not published a full Global OSC table, so rather than
	// hard coding a subset, RMEdiy remembers everything the device says and
	// exposes all of it - that is what makes the mixer fully controllable over
	// the network instead of only the parts someone thought to implement.
	controls map[string]*TotalMixControl

	// Classic mode has to navigate before it can address a fader, so the
	// currently selected bus and bank are tracked to resolve incoming meter
	// slots back to real channels.
	selectedBus  string
	selectedBank int
	// observedMode is the dialect seen on the wire, which is not always the
	// one the config asked for.
	observedMode string

	lastFeedback time.Time
	online       bool
	// restored means the channel list came from the on-disk cache and has not
	// yet been confirmed by the device.
	restored bool
	stopCh   chan struct{}
	stopOnce sync.Once

	// recent is a ring of the last inbound OSC messages. RME have not
	// published a full Global OSC table, so being able to read what TotalMix
	// actually sends - without reaching for a separate OSC monitor - is the
	// difference between guessing an address and knowing it.
	recent     []OSCLogEntry
	recentNext int
	logged     map[string]int // entries in the ring, by address
}

// OSCLogEntry is one received OSC message, for the diagnostics endpoint.
type OSCLogEntry struct {
	At      time.Time     `json:"at"`
	Address string        `json:"address"`
	Args    []interface{} `json:"args"`
	Matched string        `json:"matched"`
}

// oscLogSize bounds the ring. It has to be large enough to hold a full
// "Send all data on start" dump from a big interface - a UFX+ alone reports
// around 190 meter channels - or the interesting messages are pushed out
// before they can be read.
const oscLogSize = 3000

var totalMix *TotalMixService

func NewTotalMixService(cfg TotalMixConfig) *TotalMixService {
	cfg.applyDefaults()
	s := &TotalMixService{totalMixCore: &totalMixCore{
		cfg:         cfg,
		channels:    make(map[int]*TotalMixChannel),
		meters:      make(map[string]float32),
		selectedBus: busInput,
		stopCh:      make(chan struct{}),
	}}
	s.seedChannels()
	return s
}

// seedChannels pre-creates the channels the config pins. Anything left at 0
// is discovered instead: channels appear the first time TotalMix mentions them,
// so the same build drives a Babyface, a UCX II or a UFX+ without a per-model
// table.
func (s *TotalMixService) seedChannels() {
	for i := 0; i < s.cfg.InputCount; i++ {
		s.ensure(busInput, i)
	}
	for i := 0; i < s.cfg.PlaybackCount; i++ {
		s.ensure(busPlayback, i)
	}
	for i := 0; i < s.cfg.OutputCount; i++ {
		s.ensure(busOutput, i)
	}
	// Submix pseudo channels only mean something in the paged classic layout,
	// where /setSubmix picks the destination before a fader is addressed. In
	// Global OSC a submix send has its own absolute address, served by
	// SetMixSend instead.
	if s.cfg.Mode == TotalMixModeClassic {
		for i := 0; i < s.cfg.SubmixCount; i++ {
			s.ensure("submix", i)
		}
	}
}

// ensure returns the channel for a bus and index, creating it on first sight,
// and reports whether it had to create it. Callers must hold no lock. A nil
// result means the index is out of bounds.
func (s *TotalMixService) ensure(bus string, index int) *TotalMixChannel {
	ch, _ := s.ensureCreated(bus, index)
	return ch
}

func (s *TotalMixService) ensureCreated(bus string, index int) (*TotalMixChannel, bool) {
	if index < 0 || index >= s.cfg.MaxChannels {
		return nil, false
	}
	id, err := channelIDFor(bus, index)
	if err != nil {
		return nil, false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if ch, ok := s.channels[id]; ok {
		return ch, false
	}
	kind, label := channelKind(bus)
	ch := &TotalMixChannel{
		ID:    id,
		Key:   fmt.Sprintf("%s/%d", bus, index),
		Name:  fmt.Sprintf("%s %d", label, index+1),
		Type:  kind,
		Bus:   bus,
		Index: index,
		Level: totalMixMinDB,
	}
	s.channels[id] = ch
	s.fillGapsBelow(bus, index)
	return ch, true
}

// fillGapsBelow creates the channels between the lowest this bus already has
// and the one just created.
//
// A channel exists in RMEdiy because TotalMix mentioned it, and TotalMix
// mentions a channel when something about it changes. So a desk sitting
// idle produces a list full of holes: on this rig the mixer showed outputs
// 1-8, then 15-24, then 27-31, because 9-14 and 25-26 carry nothing and had
// never been spoken about. It reads as a bug in RMEdiy - channels missing
// from the middle of a run - when it is the plain consequence of a feedback
// protocol with no query.
//
// Mentioning output 31 does prove outputs below it exist, though: TotalMix
// numbers a bus from 0 with no gaps, so index 31 means there are 32. That is
// not a guess about the hardware and it needs no table of device models,
// which is why the gap fill is here rather than a channel count per unit.
// The filled channels carry their generated name and nothing else, so a
// later dump overwrites them with whatever TotalMix really calls them.
//
// Caller holds s.mu.
func (s *TotalMixService) fillGapsBelow(bus string, index int) {
	for i := index - 1; i >= 0; i-- {
		id, err := channelIDFor(bus, i)
		if err != nil {
			return
		}
		if _, ok := s.channels[id]; ok {
			continue
		}
		kind, label := channelKind(bus)
		s.channels[id] = &TotalMixChannel{
			ID:    id,
			Key:   fmt.Sprintf("%s/%d", bus, i),
			Name:  fmt.Sprintf("%s %d", label, i+1),
			Type:  kind,
			Bus:   bus,
			Index: i,
			Level: totalMixMinDB,
		}
	}
}

// ensureByID is the same, for the ids the REST API and Home Assistant use.
func (s *TotalMixService) ensureByID(id int) *TotalMixChannel {
	bus, index := busForID(id)
	if bus == "" {
		return nil
	}
	return s.ensure(bus, index)
}

func channelKind(bus string) (string, string) {
	switch bus {
	case busPlayback:
		return "playback", "Playback"
	case busOutput:
		return "output", "Output"
	case "submix":
		return "submix", "Submix"
	default:
		return "input", "Input"
	}
}

// busForID is the inverse of channelIDFor.
func busForID(id int) (string, int) {
	switch {
	case id >= idBaseSubmix:
		return "submix", id - idBaseSubmix
	case id >= idBaseOutput:
		return busOutput, id - idBaseOutput
	case id >= idBasePlayback:
		return busPlayback, id - idBasePlayback
	case id >= 0:
		return busInput, id
	default:
		return "", 0
	}
}

// rateSample is one second's reading of the cumulative level counter.
type rateSample struct {
	at    time.Time
	count uint64
}

// sampleRate records the current counter. Called once a second.
func (s *TotalMixService) sampleRate() {
	s.rateMu.Lock()
	defer s.rateMu.Unlock()
	s.rateRing[s.rateNext] = rateSample{at: time.Now(), count: s.levelMessages.Load()}
	s.rateNext = (s.rateNext + 1) % len(s.rateRing)
	if s.rateNext == 0 {
		s.rateFilled = true
	}
}

// LevelRate reports inbound /level messages a second over the window the
// ring covers, and how long that window was. Zero when there is not yet a
// pair of samples to work from - a freshly started service reports 0 rather
// than a number derived from one reading.
func (s *TotalMixService) LevelRate() (perSecond float64, windowSeconds float64) {
	s.rateMu.Lock()
	defer s.rateMu.Unlock()
	n := len(s.rateRing)
	count := n
	if !s.rateFilled {
		count = s.rateNext
	}
	if count < 2 {
		return 0, 0
	}
	newest := s.rateRing[(s.rateNext-1+n)%n]
	oldest := s.rateRing[(s.rateNext-count+n)%n]
	secs := newest.at.Sub(oldest.at).Seconds()
	if secs <= 0 || newest.count < oldest.count {
		return 0, 0
	}
	return float64(newest.count-oldest.count) / secs, secs
}

func (s *TotalMixService) Start() error {
	if !s.cfg.Enabled {
		return nil
	}
	addr, err := net.ResolveUDPAddr("udp", fmt.Sprintf("%s:%d", s.cfg.Host, s.cfg.Port))
	if err != nil {
		return err
	}
	conn, err := net.DialUDP("udp", nil, addr)
	if err != nil {
		return err
	}
	s.conn = conn

	// Bind on all interfaces so TotalMix on another host can reach us; the
	// classic/global "Port outgoing" setting decides which port that is.
	// Restore before the listener starts, not after.
	//
	// Restore() skips any channel that already exists, and a meter message
	// creates one on sight with a generated name. With the listener running
	// first, the few milliseconds before Restore() were enough for TotalMix's
	// level stream to manufacture "Output 1", "Output 2" and so on, each of
	// which then blocked the saved name from ever loading. That is why the
	// names kept disappearing across restarts and had to be coaxed back by
	// toggling In Use - the dump was the only thing that could overwrite
	// them.
	s.Restore()

	listener, err := net.ListenUDP("udp", &net.UDPAddr{Port: s.cfg.ListenPort})
	if err != nil {
		klog.Warningf("TotalMix OSC listener disabled, state will not update: %v", err)
	} else {
		s.listener = listener
		// A refresh arrives as one burst; the default buffer drops part of it.
		if err := listener.SetReadBuffer(4 << 20); err != nil {
			klog.Warningf("could not enlarge the OSC receive buffer: %v", err)
		}
		go s.listen()
	}
	s.startHoldFeed()
	go s.watchdog()
	go persistLoop(s.stopCh)
	if s.cfg.MetersEnabled() {
		s.requestMeters()
	}
	klog.Infof("TotalMix %s OSC ready: send %s:%d listen :%d", s.cfg.Mode, s.cfg.Host, s.cfg.Port, s.cfg.ListenPort)
	return nil
}

func (s *TotalMixService) Stop() {
	if s == nil {
		return
	}
	s.stopOnce.Do(func() { close(s.stopCh) })
	if s.listener != nil {
		_ = s.listener.Close()
	}
	s.stopHoldFeed()
	if s.conn != nil {
		_ = s.conn.Close()
	}
}

func (s *TotalMixService) Enabled() bool {
	return s != nil && s.cfg.Enabled
}

// SetMeterSource changes which level the meter stream carries and asks
// TotalMix for it straight away.
// TotalMix sends peak levels whatever is asked for here; the call is kept for
// older clients.
func (s *TotalMixService) SetMeterSource(source string) error {
	source = strings.ToLower(strings.TrimSpace(source))
	switch source {
	case "peak", "rms", "fx":
	default:
		return fmt.Errorf("meter source must be peak, rms or fx")
	}
	if s.cfg.Mode != TotalMixModeGlobal {
		return fmt.Errorf("the meter source is a Global OSC command; this device is in classic mode")
	}
	s.mu.Lock()
	s.cfg.MeterSource = source
	s.mu.Unlock()
	s.requestMeters()
	return nil
}

// MeterSource reports the level the meter stream is currently asked for.
func (s *TotalMixService) MeterSource() string {
	if s == nil {
		return ""
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	if s.cfg.MeterSource == "" {
		return "peak"
	}
	return strings.ToLower(s.cfg.MeterSource)
}

// requestMeters tells TotalMix which level values the meter stream should
// carry. Global OSC only; the classic layout has no equivalent command and
// relies on the "Send Level Messages" checkbox alone.
func (s *TotalMixService) requestMeters() {
	if s.cfg.Mode != TotalMixModeGlobal {
		return
	}
	source := s.MeterSource()
	if source != "rms" && source != "fx" {
		source = "peak"
	}
	if err := s.Send("/set/level/"+source, int32(1)); err != nil {
		klog.V(2).ErrorS(err, "failed to select TotalMix meter source", "source", source)
	}
}

// watchdog marks the device offline when feedback dries up. With the mixer's
// host asleep, nothing answers, which is exactly what the console and Home
// Assistant need to show instead of stale faders.
func (s *TotalMixService) watchdog() {
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	timeout := time.Duration(s.cfg.OfflineAfter) * time.Second
	for {
		select {
		case <-s.stopCh:
			return
		case <-ticker.C:
			// The watchdog already ticks once a second, which is the rate
			// sampler's cadence too; a second ticker for it would be a
			// second thing to stop.
			s.sampleRate()
			s.mu.Lock()
			wasOnline := s.online
			s.online = !s.lastFeedback.IsZero() && time.Since(s.lastFeedback) < timeout
			changed := wasOnline != s.online
			online := s.online
			if changed && !online {
				// The last levels it sent are not levels any more.
				s.meters, s.tops = map[string]float32{}, nil
			}
			s.mu.Unlock()
			if changed {
				hub.Invalidate(topicMeters)
				if online {
					klog.Infof("TotalMix %s is responding", s.cfg.Name)
				} else {
					klog.Warningf("TotalMix %s stopped responding (host asleep?)", s.cfg.Name)
				}
				hub.Invalidate(topicStatus)
			}
		}
	}
}

func (s *TotalMixService) Status() map[string]interface{} {
	if s == nil {
		return map[string]interface{}{"enabled": false}
	}
	s.mu.RLock()
	online, device, master, last := s.online, s.device, s.master, s.lastFeedback
	observed := s.observedMode
	destination, destinationKnown := s.mainDest, s.mainDestSet
	restored := s.restored
	reported := make(map[string]interface{}, len(s.status))
	for k, v := range s.status {
		reported[k] = v
	}
	// Read under the same lock: recordControl writes this map on every
	// inbound OSC message, so measuring it afterwards is a data race.
	controlCount := len(s.controls)
	source := strings.ToLower(s.cfg.MeterSource)
	if source == "" {
		source = "peak"
	}
	s.mu.RUnlock()
	if id, ok := s.mainOutID(); ok {
		if ch, err := s.channel(id); err == nil {
			master = ch.Level
		}
	}
	status := map[string]interface{}{
		"enabled":          s.cfg.Enabled,
		"name":             s.cfg.Name,
		"mode":             s.cfg.Mode,
		"observed_mode":    observed,
		"mode_mismatch":    observed != "" && observed != s.cfg.Mode,
		"restored":         restored,
		"parse_errors":     oscParseFailures.Load(),
		"level_messages":   s.levelMessages.Load(),
		"messages":         s.messages.Load(),
		"controls":         controlCount,
		"controls_dropped": s.controlsDropped.Load(),
		"host":             s.cfg.Host,
		"port":             s.cfg.Port,
		"listen_port":      s.cfg.ListenPort,
		"connected":        s.conn != nil,
		"listening":        s.listener != nil,
		"meters":           s.cfg.MetersEnabled(),
		// The console's Level source control reads this back. Without it the
		// select would show its markup default while the wire carried
		// something else, which is the peak-versus-RMS confusion all over.
		"meter_source": source,
		"hold_feed":    s.holdStatus(),
		"rms_feed":     s.rmsStatus(),
		"muted_all":    s.mutedAll(),
		"slot_names":   s.slotNames(),
		"remote_check": s.remoteCheck(),
		"full_refresh": s.refreshAnswered.Load(),
		"online":       online,
		"device":       device,
		"master":       master,
	} // Absent until TotalMix has sent a routing, because 0 is a real output.
	if destinationKnown {
		status["main_destination"] = destination
	}

	if !last.IsZero() {
		status["last_feedback"] = last
	}
	if len(reported) > 0 {
		status["reported"] = reported
	}
	return status
}

func (s *TotalMixService) Online() bool {
	if s == nil {
		return false
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.online
}

func (s *TotalMixService) Channels() []*TotalMixChannel {
	if s == nil {
		return []*TotalMixChannel{}
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	channels := make([]*TotalMixChannel, 0, len(s.channels))
	for _, ch := range s.channels {
		snapshot := *ch
		channels = append(channels, &snapshot)
	}
	// Stable order: inputs, then playback, then outputs, then submixes.
	sort.Slice(channels, func(i, j int) bool { return channels[i].ID < channels[j].ID })
	return channels
}

// Secondary desks have no channel or meter stream on the primary socket.
// Copy just the assigned output and its readings under the same lock.
type monitorPair struct {
	Online bool             `json:"online"`
	Output *TotalMixChannel `json:"output,omitempty"`
	Stereo *bool            `json:"stereo,omitempty"` // absent until TotalMix has said
	Dim    *float32         `json:"dim,omitempty"`
	Left   *float32         `json:"left,omitempty"`
	Right  *float32         `json:"right,omitempty"`
}

func (s *TotalMixService) monitorPair() monitorPair {
	s.mu.RLock()
	defer s.mu.RUnlock()
	p := monitorPair{Online: s.online}
	main := s.controls["/controlroom/mainout"]
	if !s.online || main == nil {
		return p
	}
	index, ok := firstOSCFloat([]interface{}{main.Value})
	if !ok || index < 0 {
		return p
	}
	ch := s.channels[idBaseOutput+int(index)]
	if ch == nil || ch.Type != "output" {
		return p
	}
	output := *ch
	p.Output = &output
	if dim := s.controls["/controlroom/dim"]; dim != nil {
		if d, ok := firstOSCFloat([]interface{}{dim.Value}); ok {
			p.Dim = &d
		}
	}
	levels := s.levelsLocked()
	if v, ok := levels[ch.Key]; ok {
		p.Left = &v
	}
	// A mono output has no right half: the next one is another speaker.
	stereo, known := mirroredNumber(s.controls[fmt.Sprintf("/output/%d/stereo", ch.Index)])
	if known {
		pair := stereo > 0.5
		p.Stereo = &pair
	}
	if v, ok := levels[fmt.Sprintf("out/%d", ch.Index+1)]; ok && (!known || stereo > 0.5) {
		p.Right = &v
	}
	return p
}

func (s *TotalMixService) Meters() map[string]float32 {
	if s == nil {
		return map[string]float32{}
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.levelsLocked()
}

// Control -----------------------------------------------------------------

func (s *TotalMixService) SetChannelLevel(id int, db float32) error {
	ch, err := s.channel(id)
	if err != nil {
		return err
	}
	db = clampDB(db)
	if ch.Bus == busOutput {
		db = limitOutput(db)
	}
	// TotalMix reports a closed fader as -300 dB, so send that rather than
	// -65 when the caller asks for silence.
	globalDB := db
	if globalDB <= totalMixMinDB {
		globalDB = totalMixOffDB
	}
	if err := s.sendChannel(ch, "fader", globalDB, totalMixDBToOSC(db)); err != nil {
		return err
	}
	s.updateChannel(id, func(c *TotalMixChannel) { c.Level = db })
	return nil
}

func (s *TotalMixService) SetChannelPan(id int, pan float32) error {
	ch, err := s.channel(id)
	if err != nil {
		return err
	}
	pan = clampUnit(pan)
	// Global OSC pans -1..+1 on /mix/.../balpan, verified against a UFX+; the
	// classic layout uses the usual 0..1 control range.
	if err := s.sendChannel(ch, "pan", pan, totalMixPanToOSC(pan)); err != nil {
		return err
	}
	s.updateChannel(id, func(c *TotalMixChannel) { c.Pan = pan })
	return nil
}

func (s *TotalMixService) MuteChannel(id int, mute bool) error {
	ch, err := s.channel(id)
	if err != nil {
		return err
	}
	if err := s.sendChannelSwitch(ch, "mute", mute); err != nil {
		return err
	}
	s.updateChannel(id, func(c *TotalMixChannel) { c.Mute = mute })
	return nil
}

func (s *TotalMixService) SoloChannel(id int, solo bool) error {
	ch, err := s.channel(id)
	if err != nil {
		return err
	}
	if ch.Bus == busOutput && s.cfg.Mode == TotalMixModeGlobal {
		return s.cueOutput(ch, solo)
	}
	if err := s.sendChannelSwitch(ch, "solo", solo); err != nil {
		return err
	}
	s.updateChannel(id, func(c *TotalMixChannel) { c.Solo = solo })
	return nil
}

// cueOutput is what solo means on an output. TotalMix has no solo address
// there: one address holds the number of the output being cued, or -1.
func (s *TotalMixService) cueOutput(ch TotalMixChannel, on bool) error {
	index := s.addressIndex(ch.Index)
	if !on {
		if now, known := s.controlValue(cueAddress); known && int(now) != index {
			return nil
		}
		index = -1
	}
	return s.SetControl(cueAddress, float64(index))
}

const cueAddress = "/controlroom/cuechan"

// applyCue mirrors the cued output onto the outputs' solo state.
func (s *TotalMixService) applyCue(index int) {
	for _, ch := range s.Channels() {
		if ch.Bus == busOutput {
			on := s.addressIndex(ch.Index) == index
			s.updateChannel(ch.ID, func(c *TotalMixChannel) { c.Solo = on })
		}
	}
}

func (s *TotalMixService) SetMasterLevel(db float32) error {
	if s == nil {
		return fmt.Errorf("totalmix is disabled")
	}
	db = limitOutput(clampDB(db))
	if s.cfg.Mode == TotalMixModeGlobal {
		id, ok := s.mainOutID()
		if !ok {
			return fmt.Errorf("no output is assigned as Main Out in TotalMix's control room")
		}
		return s.SetChannelLevel(id, db)
	}
	if err := s.Send("/1/mastervolume", totalMixDBToOSC(db)); err != nil {
		return err
	}
	s.mu.Lock()
	s.master = db
	s.mu.Unlock()
	return nil
}

// mainOutID is the channel assigned as Main Out. In Global OSC the control
// room has no fader of its own: /controlroom/mainout is the number of an
// output, and the level is that output's volume.
func (s *TotalMixService) mainOutID() (int, bool) {
	index, ok := s.controlValue("/controlroom/mainout")
	if !ok || index < 0 {
		return 0, false
	}
	for _, ch := range s.Channels() {
		if ch.Type == "output" && ch.Index == int(index) {
			return ch.ID, true
		}
	}
	return 0, false
}

// controlValue is one mirrored value as a number.
func (s *TotalMixService) controlValue(address string) (float32, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	control, ok := s.controls[address]
	if !ok {
		return 0, false
	}
	return firstOSCFloat([]interface{}{control.Value})
}

// SetMixSend sets one submix send: how much of a source channel is routed to
// a destination hardware output pair. Global OSC addresses these directly;
// classic mode has to select the submix first.
func (s *TotalMixService) SetMixSend(bus string, source, destination int, db float32) error {
	if s == nil || !s.cfg.Enabled {
		return fmt.Errorf("totalmix is disabled")
	}
	bus = strings.ToLower(bus)
	if bus != busInput && bus != busPlayback {
		return fmt.Errorf("mix source bus must be %q or %q", busInput, busPlayback)
	}
	db = clampDB(db)
	if s.cfg.Mode == TotalMixModeGlobal {
		if db <= totalMixMinDB {
			db = totalMixOffDB
		}
		return s.Send(fmt.Sprintf("/mix/%s/%d/%d/fader", bus, s.addressIndex(source), s.addressIndex(destination)), db)
	}
	if err := s.Send("/setSubmix", int32(destination)); err != nil {
		return err
	}
	id := source
	if bus == busPlayback {
		id = idBasePlayback + source
	}
	return s.SetChannelLevel(id, db)
}

// SetHardwareLevel is the flat helper the REST API and Home Assistant use.
func (s *TotalMixService) SetHardwareLevel(kind string, index int, db float32) error {
	id, err := channelIDFor(kind, index)
	if err != nil {
		return err
	}
	return s.SetChannelLevel(id, db)
}

func channelIDFor(kind string, index int) (int, error) {
	switch strings.ToLower(kind) {
	case "input", "in":
		return index, nil
	case "playback", "pb":
		return idBasePlayback + index, nil
	case "output", "out":
		return idBaseOutput + index, nil
	case "submix":
		return idBaseSubmix + index, nil
	default:
		return 0, fmt.Errorf("hardware kind must be input, playback, or output")
	}
}

func (s *TotalMixService) channel(id int) (TotalMixChannel, error) {
	if s == nil || !s.cfg.Enabled {
		return TotalMixChannel{}, fmt.Errorf("totalmix is disabled")
	}
	ch := s.ensureByID(id)
	if ch == nil {
		return TotalMixChannel{}, fmt.Errorf("TotalMix channel id %d is out of range", id)
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	return *ch, nil
}

// addressIndex converts a zero based internal index into whatever base the
// configured TotalMix build uses in its OSC addresses.
func (s *TotalMixService) addressIndex(index int) int {
	return index + s.cfg.ChannelBase
}

// busSegment maps a short bus name onto the path segment Global OSC uses for
// channel addresses.
func busSegment(bus string) string {
	switch bus {
	case busPlayback:
		return "playback"
	case busOutput:
		return "output"
	default:
		return "input"
	}
}

// sendChannel writes a continuous control. globalValue is an absolute value
// (dB, percent); classicValue is the same setting mapped to 0..1.
func (s *TotalMixService) sendChannel(ch TotalMixChannel, control string, globalValue, classicValue float32) error {
	if s.cfg.Mode == TotalMixModeGlobal {
		if address, ok := s.mixAddress(ch, control); ok {
			return s.Send(address, globalValue)
		}
		return s.Send(fmt.Sprintf("/%s/%d/%s", busSegment(ch.Bus), s.addressIndex(ch.Index), stripControl(ch, control)), globalValue)
	}
	slot, err := s.selectClassicSlot(ch)
	if err != nil {
		return err
	}
	name := control
	if control == "fader" {
		name = "volume"
	}
	return s.Send(fmt.Sprintf("/1/%s%d", name, slot), classicValue)
}

func (s *TotalMixService) sendChannelSwitch(ch TotalMixChannel, control string, enabled bool) error {
	if s.cfg.Mode == TotalMixModeGlobal {
		if address, ok := s.mixAddress(ch, control); ok {
			return s.Send(address, boolToOSCInt(enabled))
		}
		return s.Send(fmt.Sprintf("/%s/%d/%s", busSegment(ch.Bus), s.addressIndex(ch.Index), control), boolToOSCInt(enabled))
	}
	slot, err := s.selectClassicSlot(ch)
	if err != nil {
		return err
	}
	return s.Send(fmt.Sprintf("/1/%s/1/%d", control, slot), float32(boolToOSCInt(enabled)))
}

// stripControl names a control the way Global OSC spells it on a channel
// strip. An output's fader is /output/N/volume and its pan is
// /output/N/balpan - read off a live UFX+ mirror, which has neither
// /output/N/fader nor /output/N/pan. Sending those was a write to an
// address TotalMix does not have: no error, and an output fader that moved
// on screen and nowhere else.
func stripControl(ch TotalMixChannel, control string) string {
	if ch.Bus != busOutput {
		return control
	}
	switch control {
	case "fader":
		return "volume"
	case "pan":
		return "balpan"
	}
	return control
}

// mixAddress maps a channel control onto the routing matrix address Global
// OSC actually uses, for the controls that live there.
//
// A fader, pan or solo on an input or playback channel is a property of its
// send to the submix in view, not of the channel alone - which is why a UFX+
// reports /mix/in/38/52/fader and never /input/38/fader. Mute has no matrix
// form, and hardware outputs are not matrix sources, so both fall back to the
// channel-strip addresses.
func (s *TotalMixService) mixAddress(ch TotalMixChannel, control string) (string, bool) {
	if ch.Bus != busInput && ch.Bus != busPlayback {
		return "", false
	}
	switch control {
	case "fader", "solo":
	case "pan":
		control = "balpan"
	default:
		return "", false
	}
	s.mu.RLock()
	destination, known := s.mainDest, s.mainDestSet
	s.mu.RUnlock()
	// Not "destination == 0": output 0 is a real destination, and the usual one.
	if !known && s.cfg.MainDestination == 0 {
		// Nothing has been reported yet, so there is no submix to aim at.
		return "", false
	}
	if s.cfg.MainDestination > 0 {
		destination = s.cfg.MainDestination
	}
	return fmt.Sprintf("/mix/%s/%d/%d/%s", ch.Bus, s.addressIndex(ch.Index), s.addressIndex(destination), control), true
}

// selectClassicSlot navigates the paged layout to the bank holding a channel
// and returns its one based fader slot within that bank.
func (s *TotalMixService) selectClassicSlot(ch TotalMixChannel) (int, error) {
	faders := s.cfg.FadersPerBank
	if faders <= 0 {
		faders = 8
	}
	if ch.Type == "submix" {
		if err := s.Send("/setSubmix", int32(ch.Index)); err != nil {
			return 0, err
		}
	}
	busControl := map[string]string{
		busInput:    "busInput",
		busPlayback: "busPlayback",
		busOutput:   "busOutput",
	}[ch.Bus]
	if err := s.Send("/1/"+busControl, float32(1)); err != nil {
		return 0, err
	}
	bankStart := (ch.Index / faders) * faders
	if err := s.Send("/setBankStart", int32(bankStart)); err != nil {
		return 0, err
	}
	s.mu.Lock()
	s.selectedBus = ch.Bus
	s.selectedBank = bankStart
	s.mu.Unlock()
	return ch.Index - bankStart + 1, nil
}

// noteSnapshot is called for messages in both directions, since a snapshot can
// be loaded from TotalMix or from here. previous is what the mirror held.
//
// TotalMix reports a slot as 0 off, 2 active or 3 active and changed since. A
// refresh repeats those values, so only a change to active counts as a load;
// otherwise every refresh would ask for another one.
func (s *TotalMixService) noteSnapshot(address string, args []interface{}, previous *TotalMixControl) {
	if !strings.HasPrefix(address, "/snapshot/load/") || previous == nil {
		return
	}
	now, ok := firstOSCFloat(args)
	before, had := firstOSCFloat(previous.Args)
	if ok && had && now == 2 && before != 2 {
		s.snapshotLoaded.Store(true)
		s.forgetMuteAll()
		s.RequestRefresh("a snapshot was loaded")
	}
}

// changesDesk reports whether a command changes values without TotalMix
// sending what they became.
func changesDesk(address string) bool {
	return address == "/undo" || address == "/redo" || address == "/controlroom/recall" ||
		strings.HasPrefix(address, "/snapshot/") || strings.HasPrefix(address, "/layout/load/") ||
		strings.HasSuffix(address, "/loadpreset")
}

// RequestRefresh asks TotalMix to send everything it has. RME added /sendall in
// TotalMix FX 2.1 beta; an older version ignores it. Requests close together
// become one, because the answer is about 17,000 messages.
func (s *TotalMixService) RequestRefresh(reason string) {
	if s.cfg.Mode != TotalMixModeGlobal || !s.refreshPending.CompareAndSwap(false, true) {
		return
	}
	time.AfterFunc(refreshDelay, func() {
		s.refreshPending.Store(false)
		before := s.messages.Load()
		if err := s.Send("/sendall", float32(1)); err != nil {
			klog.Warningf("TotalMix refresh (%s) failed: %v", reason, err)
			return
		}
		klog.Infof("TotalMix refresh requested: %s", reason)
		time.AfterFunc(refreshSettle, func() {
			// Only an answer makes the mirror trustworthy again.
			if s.messages.Load()-before > 1000 {
				s.snapshotLoaded.Store(false)
				if !s.refreshAnswered.Swap(true) {
					hub.Invalidate(topicStatus)
				}
			}
		})
	})
}

const (
	refreshDelay  = 700 * time.Millisecond
	refreshSettle = 4 * time.Second
)

// Send writes one OSC message to TotalMix. Sending an address with no
// arguments is refused on purpose: TotalMix treats a bare address as "set this
// to 1.0" rather than as a query, so an accidental poll would slam a fader to
// maximum or unmute a channel.
func (s *TotalMixService) Send(address string, args ...interface{}) error {
	if s == nil || !s.cfg.Enabled {
		return fmt.Errorf("totalmix is disabled")
	}
	if s.conn == nil {
		return fmt.Errorf("totalmix OSC connection is not open")
	}
	if len(args) == 0 {
		return fmt.Errorf("refusing to send %q with no arguments: TotalMix reads a bare address as a write of 1.0, not a query", address)
	}
	args = limitOSC(address, args)
	packet, err := marshalOSC(address, args...)
	if err != nil {
		return err
	}
	if _, err = s.conn.Write(packet); err != nil {
		return err
	}
	if changesDesk(address) {
		if strings.HasPrefix(address, "/snapshot/load/") {
			s.snapshotLoaded.Store(true)
			s.forgetMuteAll()
		}
		s.RequestRefresh(address)
		return nil
	}
	s.reflectWrite(address, args)
	return nil
}

// reflectWrite applies a write to the mirror as though TotalMix had echoed
// it, because TotalMix does not echo a write back to the client that made
// it.
//
// Without this every switch in the console worked once. The click went out,
// the mirror kept the old value, and the next controls frame - which carries
// the whole mirror and arrives whenever anything on the desk changes - put
// the button back. The next click then read the stale value and sent the
// same state again, so a toggle only ever went one way.
//
// It goes through applyOSC, the path real feedback takes, so the channel
// list, the send matrix and the mirror cannot disagree about one write.
// Only addresses TotalMix has already reported are reflected, plus any
// matrix send: a command such as /set/level/peak is not state, and
// mirroring it would invent an address the device never published, but a
// send is a cell of the matrix whether or not it had been reported yet -
// opening a source into a submix it never fed is exactly such a write. Classic mode is left alone, because
// its /1/volume3 means whichever channel the bank happens to show.
func (s *TotalMixService) reflectWrite(address string, args []interface{}) {
	if s.cfg.Mode != TotalMixModeGlobal {
		return
	}
	address, args = inDB(address, args)
	s.mu.RLock()
	_, known := s.controls[address]
	s.mu.RUnlock()
	if !known && !strings.HasPrefix(address, "/mix/") {
		return
	}
	before, had := s.valueOf(address)
	matched := s.applyOSC(address, args)
	s.rememberFrom("RMEdiy", address, args, matched)
	if now, ok := firstOSCFloat(args); s.rec != nil && ok && had {
		s.rec.note(undoEntry{Device: s.cfg.ID, Address: address, From: before, To: float64(now)}, time.Now())
	}
}

func (s *TotalMixService) updateChannel(id int, apply func(*TotalMixChannel)) {
	ch := s.ensureByID(id)
	if ch == nil {
		return
	}
	s.mu.Lock()
	before := *ch
	apply(ch)
	changed := before != *ch
	s.mu.Unlock()
	if changed {
		hub.Invalidate(topicChannels)
		if before.Type == "output" {
			hub.Invalidate(topicStatus) // it may be the main out
		}
		MarkStateDirty()
	}
}

// Feedback ------------------------------------------------------------------

func (s *TotalMixService) listen() {
	readUDP(s.listener, func(packet []byte) {
		messages, err := parseOSCPacket(packet)
		if err != nil {
			oscParseFailures.Add(1)
			// Keep the first few raw packets so a decode problem can be seen
			// rather than inferred.
			s.logOSC(fmt.Sprintf("<unparseable %d bytes>", len(packet)),
				[]interface{}{fmt.Sprintf("% X", packet[:min(len(packet), 64)])}, "parse error")
			return
		}
		s.mu.Lock()
		s.lastFeedback = time.Now()
		s.restored = false
		if !s.online {
			s.online = true
			s.mu.Unlock()
			klog.Infof("TotalMix %s is responding", s.cfg.Name)
			hub.Invalidate(topicStatus)
			s.RequestRefresh("the link came up")
		} else {
			s.mu.Unlock()
		}
		for _, msg := range messages {
			s.recordOSC(msg.Address, msg.Args)
		}
	})
}

// readUDP hands every packet to handle until the socket is closed.
//
// Any other error belongs to one packet and must not end the loop: Windows
// reports a packet that does not fit the buffer as an error, so a single large
// one from anywhere on the network used to stop the mixer's feedback for good.
func readUDP(conn *net.UDPConn, handle func([]byte)) {
	buffer := make([]byte, 65535)
	for {
		n, _, err := conn.ReadFromUDP(buffer)
		switch {
		case errors.Is(err, net.ErrClosed):
			return
		case err != nil:
			klog.V(2).ErrorS(err, "OSC read")
			time.Sleep(10 * time.Millisecond)
		default:
			handle(buffer[:n])
		}
	}
}

// recordOSC applies one received message and records it in the diagnostics
// ring, tagged with what RMEdiy made of it. An address that lands as
// "unmatched" is either noise or an address this build does not know yet.
func (s *TotalMixService) recordOSC(address string, args []interface{}) {
	s.messages.Add(1)
	address, args = inDB(address, args)
	matched := s.applyOSC(address, args)
	s.rememberControl(address, args, matched)
	// Meters would fill the ring in a second and push everything useful out,
	// and their values are already served by /api/totalmix/meters. One entry
	// per meter address is kept so the addresses themselves are still visible.
	if strings.HasPrefix(matched, "meter ") && s.hasLogged(address) {
		return
	}
	s.logOSC(address, args, matched)
}

// rememberControl keeps the latest value for every address the device reports.
// Meters are excluded: they change constantly and already have their own store.
func (s *TotalMixService) rememberControl(address string, args []interface{}, matched string) {
	s.rememberFrom("TotalMix", address, args, matched)
}

func (s *TotalMixService) rememberFrom(by, address string, args []interface{}, matched string) {
	if strings.HasPrefix(matched, "meter ") || address == "/" {
		return
	}
	var value interface{}
	kind := "none"
	if len(args) > 0 {
		value = args[0]
		switch args[0].(type) {
		case float32, float64:
			kind = "float"
		case int32, int, int64:
			kind = "int"
		case string:
			kind = "string"
		case bool:
			kind = "bool"
		}
	}
	s.mu.Lock()
	if s.controls == nil {
		s.controls = map[string]*TotalMixControl{}
	}
	limit := s.cfg.MaxControls
	if _, known := s.controls[address]; !known && limit > 0 && len(s.controls) >= limit {
		// Refuse the new address, keep the ones already mirrored. Updating
		// an address we know is always allowed, so a full mirror still
		// tracks the device it was built from.
		s.mu.Unlock()
		if s.controlsDropped.Add(1) == 1 {
			klog.Warningf("the mirrored OSC address space hit max_controls (%d); "+
				"further unknown addresses are being ignored. The listener accepts "+
				"traffic from any host, so check who is sending to the OSC port.", limit)
		}
		return
	}
	previous := s.controls[address]
	s.noteSnapshot(address, args, previous)
	if previous != nil {
		before, had := firstOSCFloat(previous.Args)
		if now, ok := firstOSCFloat(args); ok && had {
			s.history.note(address, before, now, by, time.Now())
		}
	}
	s.controls[address] = &TotalMixControl{
		Address: address, Value: value, Type: kind,
		Args: args, Updated: time.Now(), Matched: matched,
	}
	s.mu.Unlock()
	// A refresh repeats thousands of values the clients already have.
	if previous == nil || previous.Type != kind || !reflect.DeepEqual(previous.Args, args) {
		hub.InvalidateKey(topicControls, address)
	}
}

// Controls returns the mirrored address space, optionally filtered by prefix.
func (s *TotalMixService) Controls(prefix string) []TotalMixControl {
	if s == nil {
		return []TotalMixControl{}
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]TotalMixControl, 0, len(s.controls))
	for address, control := range s.controls {
		if prefix != "" && !strings.HasPrefix(address, prefix) {
			continue
		}
		out = append(out, *control)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Address < out[j].Address })
	return out
}

// controlsFor and sendsFor return just the named entries, for websocket patches.
func (s *TotalMixService) controlsFor(addresses map[string]struct{}) []TotalMixControl {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]TotalMixControl, 0, len(addresses))
	for address := range addresses {
		if control, ok := s.controls[address]; ok {
			out = append(out, *control)
		}
	}
	return out
}

func (s *TotalMixService) sendsFor(keys map[string]struct{}) []TotalMixSend {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]TotalMixSend, 0, len(keys))
	for key := range keys {
		if send, ok := s.sends[key]; ok {
			out = append(out, *send)
		}
	}
	return out
}

// SetControl writes any mirrored address. The argument type follows whatever
// the device last reported for that address, so a caller can pass a plain
// number and still get an int where the device expects one.
func (s *TotalMixService) SetControl(address string, value interface{}) error {
	if s == nil || !s.cfg.Enabled {
		return fmt.Errorf("totalmix is disabled")
	}
	if !strings.HasPrefix(address, "/") {
		return fmt.Errorf("OSC address must start with /")
	}
	s.mu.RLock()
	known := s.controls[address]
	s.mu.RUnlock()

	kind := ""
	if known != nil {
		kind = known.Type
	}
	arg, err := coerceOSCValue(value, kind)
	if err != nil {
		return err
	}
	return s.Send(address, arg)
}

// coerceOSCValue turns a JSON value into the OSC type the device expects.
func coerceOSCValue(value interface{}, kind string) (interface{}, error) {
	switch v := value.(type) {
	case bool:
		if kind == "float" {
			return float32(boolToOSCInt(v)), nil
		}
		return boolToOSCInt(v), nil
	case float64:
		switch kind {
		case "int":
			return int32(v), nil
		default:
			return float32(v), nil
		}
	case float32:
		return v, nil
	case int:
		if kind == "float" {
			return float32(v), nil
		}
		return int32(v), nil
	case string:
		// A template or a form sends "1"; a number the desk reads as text is
		// ignored without a word.
		if kind == "int" || kind == "float" {
			number, err := strconv.ParseFloat(strings.TrimSpace(v), 64)
			if err != nil {
				return nil, fmt.Errorf("this setting takes a number, not %q", v)
			}
			return coerceOSCValue(number, kind)
		}
		return v, nil
	case nil:
		return nil, fmt.Errorf("a value is required: TotalMix reads a bare address as a write of 1.0")
	default:
		return nil, fmt.Errorf("unsupported value type %T", value)
	}
}

// hasLogged reports whether this address is already in the ring.
func (s *TotalMixService) hasLogged(address string) bool {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.logged[address] > 0
}

func (s *TotalMixService) logOSC(address string, args []interface{}, matched string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	entry := OSCLogEntry{At: time.Now(), Address: address, Args: args, Matched: matched}
	if s.logged == nil {
		s.logged = map[string]int{}
	}
	s.logged[address]++
	if len(s.recent) < oscLogSize {
		s.recent = append(s.recent, entry)
		return
	}
	old := s.recent[s.recentNext].Address
	if s.logged[old]--; s.logged[old] <= 0 {
		delete(s.logged, old)
	}
	s.recent[s.recentNext] = entry
	s.recentNext = (s.recentNext + 1) % oscLogSize
}

// RecentOSC returns the logged messages, oldest first.
func (s *TotalMixService) RecentOSC() []OSCLogEntry {
	if s == nil {
		return []OSCLogEntry{}
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]OSCLogEntry, 0, len(s.recent))
	if len(s.recent) < oscLogSize {
		return append(out, s.recent...)
	}
	out = append(out, s.recent[s.recentNext:]...)
	return append(out, s.recent[:s.recentNext]...)
}

// applyOSC updates state from one message and names the rule that handled it.
func (s *TotalMixService) applyOSC(address string, args []interface{}) string {
	// TotalMix pings the remote roughly every two seconds with a bare "/" and
	// a zero. It carries no state, but it is proof the link is alive, and
	// listen() has already refreshed the watchdog by the time we get here.
	if address == "/" {
		return "heartbeat"
	}
	if len(args) == 0 {
		return "no arguments"
	}
	if field, ok := strings.CutPrefix(address, "/status/"); ok {
		// Global OSC reports the device name, sample rate, DSP load and
		// connection state under /status/. Keep whatever arrives rather than
		// enumerating fields RME have not documented.
		s.mu.Lock()
		if s.status == nil {
			s.status = map[string]interface{}{}
		}
		if _, known := s.status[field]; known || len(s.status) < 32 {
			s.status[field] = args[0]
		}
		if name, ok := args[0].(string); ok && field == "device" {
			s.device = name
		}
		s.mu.Unlock()
		hub.Invalidate(topicStatus)
		return "status " + field
	}
	// Channel metadata is handled before anything numeric, because a name is
	// text: firstOSCFloat cannot parse "Front L (AV" and used to bail out
	// with "unmatched", discarding every name the device sent.
	if matched, ok := s.applyChannelMeta(address, args); ok {
		return matched
	}
	value, ok := firstOSCFloat(args)
	if !ok {
		return "unmatched"
	}
	if address == cueAddress {
		s.applyCue(int(value))
		return "cue"
	}
	if matched, ok := s.applyMixSend(address, value); ok {
		return matched
	}
	if key, normalised, ok := s.meterKey(address); ok {
		s.levelMessages.Add(1)
		level := value
		if normalised {
			level = totalMixOSCToDB(value)
		}
		s.noteDialect(normalised)
		s.mu.Lock()
		s.meters[key] = level
		remote := s.remoteLevelsLocked()
		if !remote { // the history keeps what the meters show
			s.noteTopLocked(key, level)
		}
		s.mu.Unlock()
		// A meter is evidence the channel exists, so create it. Without this
		// a device that streams levels but has not yet sent its routing dump
		// reports meters for channels nobody knows about, and the mixer and
		// meter bridge - which both iterate channels - render nothing.
		s.ensureFromMeterKey(key)
		if !remote {
			hub.Invalidate(topicMeters)
		}
		return "meter " + key
	}
	if id, control, ok := s.feedbackTarget(address); ok {
		switch control {
		case "fader":
			level := value
			if s.cfg.Mode == TotalMixModeClassic {
				level = totalMixOSCToDB(value)
			}
			s.updateChannel(id, func(c *TotalMixChannel) { c.Level = clampDB(level) })
		case "faderVal":
			// Classic feedback carries a formatted dB string.
			s.updateChannel(id, func(c *TotalMixChannel) { c.Level = clampDB(value) })
		case "pan":
			pan := value
			if s.cfg.Mode == TotalMixModeClassic {
				pan = totalMixOSCToPan(value)
			}
			s.updateChannel(id, func(c *TotalMixChannel) { c.Pan = clampUnit(pan) })
		case "mute":
			s.updateChannel(id, func(c *TotalMixChannel) { c.Mute = value != 0 })
		case "solo":
			s.updateChannel(id, func(c *TotalMixChannel) { c.Solo = value != 0 })
		}
		return fmt.Sprintf("channel %d %s", id, control)
	}
	if s.isMasterFeedback(address) {
		level := value
		// A "...Val" address carries the formatted dB readout ("-12.1 dB"),
		// already parsed to a number above. Only the plain address carries the
		// classic layout's 0..1 control value, so only that one is converted.
		if s.cfg.Mode == TotalMixModeClassic && !strings.HasSuffix(address, "Val") {
			level = totalMixOSCToDB(value)
		}
		s.mu.Lock()
		s.master = clampDB(level)
		s.mu.Unlock()
		hub.Invalidate(topicStatus)
		return "main out"
	}
	return "unmatched"
}

// applyChannelMeta handles the per-channel metadata TotalMix publishes:
// /input/3/name, /output/0/color and so on.
//
// Names are the reason this exists. TotalMix does send them - they were
// missed earlier only because a single unparseable element used to discard
// its entire bundle, and the names travel in the same bundles as everything
// else. A name the user set in RMEdiy wins, so renaming here is not undone
// by the next dump.
func (s *TotalMixService) applyChannelMeta(address string, args []interface{}) (string, bool) {
	parts := strings.Split(strings.Trim(address, "/"), "/")
	if len(parts) != 3 {
		return "", false
	}
	var bus string
	switch parts[0] {
	case "input":
		bus = busInput
	case "playback":
		bus = busPlayback
	case "output":
		bus = busOutput
	default:
		return "", false
	}
	index, err := strconv.Atoi(parts[1])
	if err != nil {
		return "", false
	}
	index -= s.cfg.ChannelBase
	id, err := channelIDFor(bus, index)
	if err != nil || len(args) == 0 || !s.meterIndexInRange(index) {
		return "", false
	}

	switch parts[2] {
	case "name":
		name, ok := args[0].(string)
		if !ok {
			return "", false
		}
		name = strings.TrimSpace(name)
		if name == "" {
			return "channel name (empty)", true
		}
		changed := false
		if ch := s.ensure(bus, index); ch != nil {
			s.mu.Lock()
			if !ch.Custom && ch.Name != name {
				ch.Name = name
				changed = true
			}
			s.mu.Unlock()
		}
		if changed {
			hub.Invalidate(topicChannels)
			MarkStateDirty()
		}
		return fmt.Sprintf("name %d", id), true
	case "color":
		value, ok := firstOSCFloat(args)
		if !ok {
			return "", false
		}
		s.updateChannel(id, func(c *TotalMixChannel) { c.Color = int(value) })
		return fmt.Sprintf("colour %d", id), true
	default:
		return "", false
	}
}

// applyMixSend handles /mix/{in|pb}/{source}/{destination}/{control}, the
// routing matrix Global OSC reports. It also mirrors the main destination's
// sends onto the flat channel list, because that send is exactly what the
// fader in TotalMix's own GUI shows for the submix in view.
func (s *TotalMixService) applyMixSend(address string, value float32) (string, bool) {
	rest, ok := strings.CutPrefix(address, "/mix/")
	if !ok {
		return "", false
	}
	parts := strings.Split(rest, "/")
	if len(parts) != 4 {
		return "", false
	}
	bus := parts[0]
	if bus != busInput && bus != busPlayback {
		return "", false
	}
	source, err := strconv.Atoi(parts[1])
	if err != nil {
		return "", false
	}
	destination, err := strconv.Atoi(parts[2])
	if err != nil {
		return "", false
	}
	control := parts[3]
	switch control {
	case "fader", "balpan", "solo", "groupflags":
	default:
		return "", false // before it creates a send that never had a level
	}

	source -= s.cfg.ChannelBase
	destination -= s.cfg.ChannelBase
	// The number comes from the network and becomes a map key.
	if !s.meterIndexInRange(source) || !s.meterIndexInRange(destination) {
		return "", false
	}

	key := fmt.Sprintf("%s/%d/%d", bus, source, destination)
	s.mu.Lock()
	if s.sends == nil {
		s.sends = map[string]*TotalMixSend{}
	}
	send, ok := s.sends[key]
	if !ok {
		send = &TotalMixSend{Bus: bus, Source: source, Destination: destination, Level: totalMixOffDB}
		s.sends[key] = send
	}
	switch control {
	case "fader":
		send.Level = value
	case "balpan":
		send.Pan = clampUnit(value)
	case "solo":
		send.Solo = value != 0
	case "groupflags":
		send.GroupFlags = int(value)
	}
	// The lowest destination seen becomes the main one unless configured.
	//
	// This used to test `s.mainDest == 0` for "not yet set", but 0 is a
	// perfectly good destination - on a UFX+ it is the main monitor pair.
	// Destination 0 could therefore never win: the next message along saw
	// the zero and treated it as unset, so main landed on 1 and the
	// overview metered out/1 and out/2 instead of out/0 and out/1.
	if !s.mainDestSet || (s.cfg.MainDestination <= 0 && destination < s.mainDest) {
		if s.cfg.MainDestination > 0 {
			s.mainDest = s.cfg.MainDestination
		} else {
			s.mainDest = destination
		}
		s.mainDestSet = true
		hub.Invalidate(topicStatus)
	}
	isMain := destination == s.mainDest
	snapshot := *send
	s.mu.Unlock()

	if isMain {
		id, err := channelIDFor(bus, source)
		if err == nil {
			s.updateChannel(id, func(c *TotalMixChannel) {
				switch control {
				case "fader":
					c.Level = clampDB(snapshot.Level)
				case "balpan":
					c.Pan = snapshot.Pan
				case "solo":
					c.Solo = snapshot.Solo
				}
			})
		}
	}
	hub.InvalidateKey(topicSends, key)
	MarkStateDirty()
	return fmt.Sprintf("send %s %s", key, control), true
}

// Sends returns the routing matrix, sorted for a stable API response.
func (s *TotalMixService) Sends() []TotalMixSend {
	if s == nil {
		return []TotalMixSend{}
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]TotalMixSend, 0, len(s.sends))
	for _, send := range s.sends {
		out = append(out, *send)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Bus != out[j].Bus {
			return out[i].Bus < out[j].Bus
		}
		if out[i].Destination != out[j].Destination {
			return out[i].Destination < out[j].Destination
		}
		return out[i].Source < out[j].Source
	})
	return out
}

// MainDestination is the output pair the flat channel list mirrors.
func (s *TotalMixService) MainDestination() int {
	if s == nil {
		return 0
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.mainDest
}

// noteDialect records which dialect is actually arriving and complains once if
// it disagrees with the configured mode.
//
// Meters survive a mismatch because their scale comes from the address, but
// writes do not: a fader sent in Global OSC form is simply ignored by a
// TotalMix in classic mode, and the symptom - controls that do nothing - gives
// no hint why.
func (s *TotalMixService) noteDialect(classic bool) {
	observed := TotalMixModeGlobal
	if classic {
		observed = TotalMixModeClassic
	}
	s.mu.Lock()
	changed := s.observedMode != observed
	previous := s.observedMode
	s.observedMode = observed
	if changed && previous != "" {
		// The dialects key meters differently - "in/0" in Global OSC, but
		// "in/0L" and "in/0R" in the classic layout. Switching TotalMix's
		// compatibility mode at runtime would otherwise leave the old keys
		// frozen at their last value forever, showing as meters that never
		// move. They refill within one frame.
		s.meters = map[string]float32{}
	}
	s.mu.Unlock()
	if !changed {
		return
	}
	if observed != s.cfg.Mode {
		klog.Warningf("TotalMix %q is speaking %s but RMEdiy is configured for %s; "+
			"meters still read correctly, but controls will not work until the two agree",
			s.cfg.Name, observed, s.cfg.Mode)
	}
	hub.Invalidate(topicStatus)
}

// ObservedMode is the dialect actually seen on the wire, which may differ from
// the configured one.
func (s *TotalMixService) ObservedMode() string {
	if s == nil {
		return ""
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.observedMode
}

func (s *TotalMixService) isMasterFeedback(address string) bool {
	return address == "/controlroom/mainout/fader" ||
		address == "/controlroom/mainout/faderVal" ||
		address == "/1/mastervolume" ||
		address == "/1/mastervolumeVal"
}

// ensureFromMeterKey creates the channel a meter key refers to.
//
// Keys look like "in/8", or "pb/10L" / "pb/10R" in the classic layout where
// each fader slot meters a stereo pair, so the side suffix is trimmed first.
func (s *TotalMixService) ensureFromMeterKey(key string) {
	bus, rest, ok := strings.Cut(key, "/")
	if !ok {
		return
	}
	rest = strings.TrimSuffix(strings.TrimSuffix(rest, "L"), "R")
	index, err := strconv.Atoi(rest)
	if err != nil {
		return
	}
	// Only a newly created channel is worth telling clients about. Firing on
	// every meter message re-broadcast the whole channel list at meter rate,
	// which on a 190-channel interface halved the effective meter frame rate.
	if _, created := s.ensureCreated(bus, index); created {
		hub.Invalidate(topicChannels)
		// A newly discovered channel is worth caching, so the layout is there
		// next start even if the mixer's host is asleep.
		MarkStateDirty()
	}
}

// meterKey turns a meter address into a "bus/index" key, or reports that the
// address is not a meter at all.
//
// Global OSC: /level/in/3, /level/pb/0, /level/out/5
// Classic:    /1/level3Left, /1/level3Right - a fader slot in the selected
// bank, which is resolved back to a channel index here.
// meterKey turns a meter address into a "bus/index" key, reports whether the
// value is normalised 0..1, and whether it was a meter at all.
//
// The scale is decided by the address form, not by the configured mode. The
// two dialects are unambiguous on the wire, and reading the config instead
// meant that a TotalMix switched to classic while RMEdiy was set to global
// stored silence as 0.0 dBFS - full scale on every meter.
//
//	/level/in/3                 Global OSC, already dB
//	/1/level3Left, /1/level3Right   classic, 0..1 over the fader range
func (s *TotalMixService) meterKey(address string) (key string, normalised bool, ok bool) {
	if rest, found := strings.CutPrefix(address, "/level/"); found {
		parts := strings.Split(rest, "/")
		if len(parts) != 2 {
			return "", false, false
		}
		index, err := strconv.Atoi(parts[1])
		if err != nil {
			return "", false, false
		}
		switch parts[0] {
		case busInput, busPlayback, busOutput:
			// Bound it the same way channel discovery is bounded. The
			// listener accepts traffic from any host and cannot
			// authenticate, so an unbounded index grows the meter map
			// without limit - measured at +1500 keys from 1500 junk
			// indices before this check existed. A meter for a channel
			// that cannot exist carries no information anyway.
			if !s.meterIndexInRange(index - s.cfg.ChannelBase) {
				return "", false, false
			}
			return fmt.Sprintf("%s/%d", parts[0], index-s.cfg.ChannelBase), false, true
		default:
			return "", false, false
		}
	}

	rest, found := strings.CutPrefix(address, "/1/level")
	if !found {
		return "", false, false
	}
	side := ""
	switch {
	case strings.HasSuffix(rest, "Left"):
		side, rest = "L", strings.TrimSuffix(rest, "Left")
	case strings.HasSuffix(rest, "Right"):
		side, rest = "R", strings.TrimSuffix(rest, "Right")
	default:
		return "", false, false
	}
	slot, err := strconv.Atoi(rest)
	if err != nil || slot < 1 {
		return "", false, false
	}
	s.mu.RLock()
	bus, bank := s.selectedBus, s.selectedBank
	s.mu.RUnlock()
	if !s.meterIndexInRange(bank + slot - 1) {
		return "", false, false
	}
	// Each classic fader slot is a stereo pair's worth of meter data; the
	// side suffix is kept so a stereo channel shows both halves.
	return fmt.Sprintf("%s/%d%s", bus, bank+slot-1, side), true, true
}

// meterIndexInRange bounds a meter's channel index to the range a channel
// could actually occupy, so the meter map cannot be grown past the channel
// map it describes.
func (s *TotalMixService) meterIndexInRange(index int) bool {
	limit := s.cfg.MaxChannels
	if limit <= 0 {
		limit = 96
	}
	return index >= 0 && index < limit
}

// feedbackTarget maps an incoming address onto an internal channel id and the
// control it carries.
func (s *TotalMixService) feedbackTarget(address string) (int, string, bool) {
	if s.cfg.Mode == TotalMixModeGlobal {
		return s.globalFeedbackTarget(address)
	}
	return s.classicFeedbackTarget(address)
}

func (s *TotalMixService) globalFeedbackTarget(address string) (int, string, bool) {
	parts := strings.Split(strings.Trim(address, "/"), "/")
	if len(parts) != 3 {
		return 0, "", false
	}
	var kind string
	switch parts[0] {
	case "input":
		kind = "input"
	case "playback":
		kind = "playback"
	case "output":
		kind = "output"
	default:
		return 0, "", false
	}
	index, err := strconv.Atoi(parts[1])
	if err != nil {
		return 0, "", false
	}
	control := parts[2]
	// An output strip's fader and pan are spelled volume and balpan; see
	// stripControl. They were not mapped, so every output's level stayed at
	// its default whatever TotalMix reported.
	if kind == "output" {
		switch control {
		case "volume":
			control = "fader"
		case "balpan":
			control = "pan"
		}
	}
	// Linear fader feedback is ignored: we ask for and store dB, and mixing
	// the two scales would make the console jump.
	switch control {
	case "fader", "pan", "mute", "solo":
	default:
		return 0, "", false
	}
	id, err := channelIDFor(kind, index-s.cfg.ChannelBase)
	if err != nil || !s.meterIndexInRange(index-s.cfg.ChannelBase) {
		return 0, "", false
	}
	return id, control, true
}

func (s *TotalMixService) classicFeedbackTarget(address string) (int, string, bool) {
	path, ok := strings.CutPrefix(address, "/1/")
	if !ok {
		return 0, "", false
	}
	var slot int
	var control string
	switch {
	case strings.HasPrefix(path, "volume") && strings.HasSuffix(path, "Val"):
		slot, ok = numberBetween(path, "volume", "Val")
		control = "faderVal"
	case strings.HasPrefix(path, "volume"):
		slot, ok = numberAfter(path, "volume")
		control = "fader"
	case strings.HasPrefix(path, "pan") && strings.HasSuffix(path, "Val"):
		return 0, "", false
	case strings.HasPrefix(path, "pan"):
		slot, ok = numberAfter(path, "pan")
		control = "pan"
	case strings.HasPrefix(path, "mute/1/"):
		slot, ok = numberAfter(path, "mute/1/")
		control = "mute"
	case strings.HasPrefix(path, "solo/1/"):
		slot, ok = numberAfter(path, "solo/1/")
		control = "solo"
	default:
		return 0, "", false
	}
	if !ok || slot < 1 {
		return 0, "", false
	}
	s.mu.RLock()
	bus, bank := s.selectedBus, s.selectedBank
	s.mu.RUnlock()
	id, err := channelIDFor(bus, bank+slot-1)
	if err != nil {
		return 0, "", false
	}
	return id, control, true
}

func numberBetween(value, prefix, suffix string) (int, bool) {
	raw := strings.TrimSuffix(strings.TrimPrefix(value, prefix), suffix)
	number, err := strconv.Atoi(raw)
	return number, err == nil
}

func numberAfter(value, prefix string) (int, bool) {
	raw := strings.TrimPrefix(value, prefix)
	if slash := strings.IndexByte(raw, '/'); slash >= 0 {
		raw = raw[:slash]
	}
	number, err := strconv.Atoi(raw)
	return number, err == nil
}

// Scaling -------------------------------------------------------------------

func clampDB(db float32) float32 {
	if db < totalMixMinDB {
		return totalMixMinDB
	}
	if db > totalMixMaxDB {
		return totalMixMaxDB
	}
	return db
}

func clampUnit(value float32) float32 {
	if value < -1 {
		return -1
	}
	if value > 1 {
		return 1
	}
	return value
}

// totalMixDBToOSC maps dB onto the classic layout's 0..1 control range, where
// unity sits at 0.75 of travel.
// inDB turns a linear fader position into the level it stands for, at the
// address that carries dB. TotalMix sends these instead when "Send faders in
// linear scale" is ticked, and everything here works in dB.
func inDB(address string, args []interface{}) (string, []interface{}) {
	base, linear := strings.CutSuffix(address, "/faderlin")
	if !linear || len(args) == 0 {
		return address, args
	}
	pos, ok := firstOSCFloat(args)
	switch {
	case !ok:
		return address, args
	case strings.HasPrefix(base, "/output/"):
		return base + "/volume", []interface{}{faderLinToDB(pos)}
	case strings.HasPrefix(base, "/mix/"):
		return base + "/fader", []interface{}{faderLinToDB(pos)}
	}
	return address, args
}

// faderLinToDB and dbToFaderLin are the curve RME gives for faderlin, on the
// "Fader curve" sheet of the Global OSC table.
func faderLinToDB(pos float32) float32 {
	p := float64(pos) * 1023
	db := p*0.0320855615 - 26.8235294118
	if p < 649 {
		db = -p*p/11033 + p*0.1497326203 - 65
	}
	if db < -64.9 {
		return totalMixOffDB
	}
	return float32(db)
}

func dbToFaderLin(db float32) float32 {
	p := (float64(db) + 26.8235294118) / 0.0320855615
	if db < -6 {
		p = 826 - math.Sqrt(max(0, -34869-11033*float64(db)))
	}
	return float32(min(1, max(0, p/1023)))
}

func totalMixDBToOSC(db float32) float32 {
	switch {
	case db <= totalMixMinDB:
		return 0
	case db >= totalMixMaxDB:
		return 1
	case db <= 0:
		return ((db - totalMixMinDB) / -totalMixMinDB) * 0.75
	default:
		return 0.75 + (db/totalMixMaxDB)*0.25
	}
}

func totalMixOSCToDB(value float32) float32 {
	switch {
	case value <= 0:
		return totalMixMinDB
	case value >= 1:
		return totalMixMaxDB
	case value <= 0.75:
		return (value/0.75)*-totalMixMinDB + totalMixMinDB
	default:
		return ((value - 0.75) / 0.25) * totalMixMaxDB
	}
}

func totalMixPanToOSC(pan float32) float32 {
	return (clampUnit(pan) + 1) / 2
}

func totalMixOSCToPan(value float32) float32 {
	return clampUnit((value * 2) - 1)
}
