package main

import (
	"fmt"
	"math"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/n00bmax/RMEdiy/audiocap"
	"k8s.io/klog/v2"
)

// AudioConfig switches the measurements that need the audio: spectrum, loudness
// and phase. TotalMix sends levels only, so the audio
// itself has to come from Windows, which has what it plays and records. The
// hardware outputs are mixed inside the interface, so Windows has only those with
// Loopback on in TotalMix: they arrive on the input of the same number. RMEdiy
// never switches it.
type AudioConfig struct {
	Enabled bool `yaml:"enabled" json:"enabled"`
	// Inputs adds the hardware inputs, and the outputs that arrive on them.
	// Windows shows its microphone sign then.
	Inputs bool `yaml:"inputs" json:"inputs"`
}

// audioFrame is what was measured since the last frame. Bands are the power in
// each band per channel, in dBFS where a full scale sine reads 0.
type audioFrame struct {
	Bands map[string][]float64    `json:"bands"`
	Loud  map[string]loudReading  `json:"loud"`
	Phase map[string]phaseReading `json:"phase"`
	Sides map[string]sidesReading `json:"sides"`
}

// only is the part of a frame that one page shows. All pages are measured together,
// and what another one shows is none of its business.
func (f audioFrame) only(r shownRequest) audioFrame {
	return audioFrame{Bands: onlyKeys(f.Bands, r.Bands), Loud: onlyKeys(f.Loud, r.Loud), Phase: onlyKeys(f.Phase, r.Phase), Sides: onlyKeys(f.Sides, r.Sides)}
}

func onlyKeys[T any](from map[string]T, keys []string) map[string]T {
	out := make(map[string]T, len(keys))
	for _, key := range keys {
		if v, ok := from[key]; ok {
			out[key] = v
		}
	}
	return out
}

// shownRequest is what one page is showing at the moment.
type shownRequest struct {
	RMS   bool     `json:"rms"`
	Bands []string `json:"bands"`
	Loud  []string `json:"loud"`
	Phase []string `json:"phase"`
	Sides []string `json:"sides"` // pairs of which only the correlation is shown
}

func (r shownRequest) audio() bool { return len(r.Bands)+len(r.Loud)+len(r.Phase)+len(r.Sides) > 0 }

const (
	audioSilence  = -120.0
	audioMaxBands = 8 // channels with a spectrum, over all pages
	audioMaxLoud  = 16
	audioMaxPhase = 4
	audioMaxSides = 48
	audioFrameGap = 50 * time.Millisecond
	audioIdle     = 3 * time.Second // kept open while a page changes its mind
	// A device that plays nothing sends nothing, which is not the same as a
	// packet that is a little late.
	audioLate = 150 * time.Millisecond
)

// audioFirst is where each kind of connector starts in TotalMix's channel
// list. A device that is not here is not guessed at.
var audioFirst = map[string]map[string]int{
	"UFX+": {"Analog": 0, "AES": 12, "ADAT": 14, "MADI": 30},
}

var (
	audioWave = regexp.MustCompile(`mfacewave(\d+)_`)
	audioName = regexp.MustCompile(`^(Analog|AES|ADAT|MADI)(?: \((\d+)[-+](\d+)\))?$`)
)

// audioBlock is one Windows device and the TotalMix channels it carries.
type audioBlock struct {
	audiocap.Endpoint
	side         string // pb or in
	first, count int
}

// key says which TotalMix channel is heard there. An input carries the output of
// the same number while that has Loopback on. Until TotalMix has said, it is not
// known whose audio it is, and it has no name.
func (b audioBlock) key(channel int, desk *TotalMixService) string {
	side, n := b.side, b.first+channel
	if side == "in" {
		looped, known := desk.loopedBack(n)
		if !known {
			return ""
		}
		if looped {
			side = "out"
		}
	}
	return side + "/" + strconv.Itoa(n)
}

// audioBlocks finds the active devices of the interface TotalMix is showing.
// The names say which channels a device carries, but anybody can rename one, and
// Windows calls the first of them "Speakers". The driver keeps the same number
// for the same channels, and another entry with that number has the real name.
// Two devices can use one number, so the device is part of the comparison.
func audioBlocks(all []audiocap.Endpoint, device string, inputs bool) []audioBlock {
	var first map[string]int
	model := ""
	for name, f := range audioFirst {
		if strings.Contains(device, name) {
			model, first = name, f
		}
	}
	if first == nil {
		return nil
	}
	type span struct{ first, count int }
	known := map[string]map[span]bool{}
	wave := func(e audiocap.Endpoint) string {
		m := audioWave.FindStringSubmatch(e.Path)
		if m == nil || !strings.Contains(e.Device, model) {
			return ""
		}
		return m[1]
	}
	for _, e := range all {
		w, m := wave(e), audioName.FindStringSubmatch(e.Name)
		if w == "" || m == nil {
			continue
		}
		from, to := 1, 2
		if m[2] != "" {
			from, _ = strconv.Atoi(m[2])
			to, _ = strconv.Atoi(m[3])
		}
		if known[w] == nil {
			known[w] = map[span]bool{}
		}
		known[w][span{first[m[1]] + from - 1, to - from + 1}] = true
	}
	var out []audioBlock
	for _, e := range all {
		if !e.Active || (!e.Render && !inputs) {
			continue
		}
		spans := known[wave(e)]
		if len(spans) != 1 {
			continue // no name to go by, or two that disagree
		}
		side := "in"
		if e.Render {
			side = "pb"
		}
		for s := range spans {
			out = append(out, audioBlock{Endpoint: e, side: side, first: s.first, count: s.count})
		}
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].side > out[j].side || (out[i].side == out[j].side && out[i].first < out[j].first)
	})
	return out
}

// loopedBack says whether an input carries an output instead of its socket, and
// whether TotalMix has said so.
func (s *TotalMixService) loopedBack(input int) (looped, known bool) {
	if s == nil {
		return false, false
	}
	at := func(n int, what string) (bool, bool) {
		v, ok := s.controlValue(fmt.Sprintf("/output/%d/%s", n, what))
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

type audioStream struct {
	block  audioBlock
	stream *audiocap.Stream
	bands  []*bandBank // per channel, nil while nobody shows it
	loud   map[string]*loudBank
	phase  map[string]*phaseBank
	sides  map[string]*phaseBank
	keys   []string // whose audio each channel is; "" is not known
	frames int
	last   time.Time
}

// name looks up whose audio each channel is. What was measured under another
// name is dropped.
func (a *audioStream) name(desk *TotalMixService) {
	for c := range a.keys {
		if key := a.block.key(c, desk); key != a.keys[c] {
			a.keys[c], a.bands[c] = key, nil
			a.loud, a.phase, a.sides = nil, nil, nil
		}
	}
}

func (a *audioStream) take(samples []float32, frames int, now time.Time) {
	a.frames += frames
	a.last = now
	for c, bank := range a.bands {
		switch {
		case bank == nil:
		case samples == nil:
			bank.silence(frames)
		default:
			for i := c; i < len(samples); i += len(a.bands) {
				bank.add(soundSample(samples[i]))
			}
		}
	}
	if len(a.loud)+len(a.phase)+len(a.sides) == 0 {
		return
	}
	size := len(a.keys)
	frame := make([]float32, size) // silence, when there are no samples
	for i := range frames {
		if samples != nil {
			if (i+1)*size > len(samples) {
				return
			}
			frame = samples[i*size : (i+1)*size]
		}
		for _, bank := range a.loud {
			bank.add(frame)
		}
		for _, bank := range a.phase {
			bank.add(frame)
		}
		for _, bank := range a.sides {
			bank.add(frame)
		}
	}
}

// meanDB is the level of a sum of squares, where a full scale sine reads 0.
func meanDB(sum float64, frames int) float64 {
	if frames <= 0 || sum <= 0 {
		return audioSilence
	}
	return math.Round(100*math.Max(audioSilence, 10*math.Log10(2*sum/float64(frames)))) / 100
}

// AudioMeter measures while at least one page shows it. An open stream keeps
// Windows awake, so nothing is open otherwise.
type AudioMeter struct {
	mu       sync.Mutex
	frame    audioFrame
	channels []string
	sources  []string // what could be measured with the inputs switched on
	devices  [][]string
	running  bool
	problem  string
	once     sync.Once
}

var audioMeter = &AudioMeter{}

func (m *AudioMeter) Start() {
	loadLoopbacks()
	if audiocap.Built {
		m.once.Do(func() { go m.run() })
	}
}

// Frame is the latest measurement.
func (m *AudioMeter) Frame() audioFrame {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.frame
}

// Status goes out with the rest of the state.
func (m *AudioMeter) Status() map[string]interface{} {
	cfg := currentConfig().Audio
	m.mu.Lock()
	defer m.mu.Unlock()
	return map[string]interface{}{
		"built": audiocap.Built, "enabled": cfg.Enabled, "inputs": cfg.Inputs,
		"running": m.running, "problem": m.problem, "channels": append([]string{}, m.channels...),
		"bands": audioBandCentres, "assigned": currentLoopbacks(), "sources": append([]string{}, m.sources...),
		"devices": append([][]string{}, m.devices...),
	}
}

func (m *AudioMeter) report(channels, sources []string, devices [][]string, running bool, problem string) {
	m.mu.Lock()
	changed := !slices.Equal(m.channels, channels) || !slices.Equal(m.sources, sources) || !slices.EqualFunc(m.devices, devices, slices.Equal) || m.running != running || m.problem != problem
	if problem != "" && m.problem != problem {
		klog.Warningf("audio measurement: %s", problem)
	}
	m.channels, m.sources, m.devices, m.running, m.problem = channels, sources, devices, running, problem
	m.mu.Unlock()
	if changed {
		hub.Invalidate(topicStatus)
	}
}

// run owns every stream. Windows wants them used on one thread.
func (m *AudioMeter) run() {
	detach, err := audiocap.Attach()
	if err != nil {
		m.report(nil, nil, nil, false, err.Error())
		return
	}
	defer detach()

	var (
		open             = map[string]*audioStream{}
		retry            = map[string]time.Time{}
		blocks, inputs   []audioBlock
		problem          string
		looked, wantedAt time.Time
		framed, listed   time.Time
		keys, sources    []string
		devices          [][]string
		was              AudioConfig
	)
	closeAll := func() {
		for id, a := range open {
			a.stream.Close()
			delete(open, id)
		}
	}
	for {
		cfg, now := currentConfig().Audio, time.Now()
		if !cfg.Enabled {
			closeAll()
			m.report(nil, nil, nil, false, "")
			looked = time.Time{}
			time.Sleep(time.Second)
			continue
		}
		if cfg != was || now.Sub(looked) > 10*time.Second {
			was, looked, problem = cfg, now, ""
			all, err := audiocap.Endpoints()
			if err != nil {
				problem = err.Error()
			}
			device := totalMix.deviceName()
			blocks = audioBlocks(all, device, cfg.Inputs)
			inputs = slices.DeleteFunc(audioBlocks(all, device, true), func(b audioBlock) bool { return b.side != "in" })
			switch {
			case problem != "":
			case device == "":
				problem = "waiting for TotalMix to say which interface it is"
			case len(blocks) == 0:
				problem = fmt.Sprintf("no Windows audio device of the %s was found, or its channel layout is not known", device)
			}
		}

		shown, assigned := hub.shown(), currentLoopbacks()
		want := assigned.sources(shown)
		if want.audio() {
			wantedAt = now
		}
		listening := now.Sub(wantedAt) < audioIdle
		fault := problem
		if !listening {
			closeAll()
		} else {
			here := map[string]bool{}
			for _, b := range blocks {
				id := b.ID
				here[id] = true
				if open[id] != nil || now.Before(retry[id]) {
					continue
				}
				a, err := openAudio(b)
				if err != nil {
					fault = err.Error()
					problem = fault
					retry[id] = now.Add(5 * time.Second)
					continue
				}
				a.name(totalMix)
				open[id] = a
			}
			for id, a := range open {
				err := error(nil)
				if here[id] {
					a.want(want)
					err = a.stream.Read(func(samples []float32, frames int) { a.take(samples, frames, now) })
				}
				if err != nil || !here[id] {
					a.stream.Close()
					delete(open, id)
					retry[id] = now.Add(2 * time.Second)
					looked = time.Time{} // it may have come back as another device
				}
			}
			if now.Sub(framed) >= audioFrameGap {
				framed = now
				m.publish(open, now, func(f audioFrame) audioFrame { return assigned.name(f, shown) })
			}
		}
		if now.Sub(listed) > time.Second || fault != "" {
			listed, keys, sources = now, assigned.keys(audioKeys(blocks, totalMix)), audioKeys(inputs, totalMix)
			devices = audioDevices(blocks, totalMix)
		}
		m.report(keys, sources, devices, listening && len(open) > 0, fault)
		if listening {
			time.Sleep(10 * time.Millisecond)
		} else {
			time.Sleep(200 * time.Millisecond)
		}
	}
}

func openAudio(b audioBlock) (*audioStream, error) {
	s, err := audiocap.Open(b.Endpoint)
	if err != nil {
		return nil, err
	}
	// Above 48 kHz ADAT and MADI carry fewer channels and the numbers shift.
	if s.Channels != b.count || s.Rate > 48000 {
		s.Close()
		return nil, fmt.Errorf("%s: %d channels at %d Hz, which is not known here", b.Name, s.Channels, s.Rate)
	}
	return &audioStream{block: b, stream: s, bands: make([]*bandBank, s.Channels), keys: make([]string, s.Channels)}, nil
}

func (a *audioStream) want(r shownRequest) {
	a.loud = cellsHere(a.loud, r.Loud, a.keys, 1, func(at []int) *loudBank { return newLoudBank(at, a.stream.Rate) })
	a.phase = cellsHere(a.phase, r.Phase, a.keys, 2, func(at []int) *phaseBank { return newPhaseBank(at, a.stream.Rate) })
	a.sides = cellsHere(a.sides, r.Sides, a.keys, 2, func(at []int) *phaseBank { return &phaseBank{left: at[0], right: at[1]} })
	for c, key := range a.keys {
		wanted := key != "" && slices.Contains(r.Bands, key)
		if !wanted {
			a.bands[c] = nil
		} else if a.bands[c] == nil {
			a.bands[c] = newBandBank(a.stream.Rate)
		}
	}
}

// audioKeys lists what can be measured now.
func audioKeys(blocks []audioBlock, desk *TotalMixService) []string {
	var out []string
	for _, b := range blocks {
		for c := 0; c < b.count; c++ {
			if key := b.key(c, desk); key != "" && !slices.Contains(out, key) {
				out = append(out, key)
			}
		}
	}
	return out
}

// audioDevices lists the channels of each Windows device. Two channels can only be
// compared within one: devices do not start at the same moment.
func audioDevices(blocks []audioBlock, desk *TotalMixService) [][]string {
	var out [][]string
	for _, b := range blocks {
		if keys := audioKeys([]audioBlock{b}, desk); len(keys) > 0 {
			out = append(out, keys)
		}
	}
	return out
}

func (m *AudioMeter) publish(open map[string]*audioStream, now time.Time, named func(audioFrame) audioFrame) {
	f := audioFrame{Bands: map[string][]float64{}, Loud: map[string]loudReading{}, Phase: map[string]phaseReading{}, Sides: map[string]sidesReading{}}
	for _, a := range open {
		late := a.frames == 0 && now.Sub(a.last) < audioLate
		for c, bank := range a.bands {
			if bank == nil {
				continue
			}
			// The same channels can be on two devices, eight at once and in
			// pairs. The one that plays is the one that counts.
			if got := bank.read(late); len(f.Bands[a.keys[c]]) == 0 || slices.Max(got) > slices.Max(f.Bands[a.keys[c]]) {
				f.Bands[a.keys[c]] = got
			}
		}
		// A device that sent nothing has nothing to add to these.
		if a.frames > 0 {
			for cell, bank := range a.loud {
				got := bank.read()
				if had, ok := f.Loud[cell]; !ok || got.louder(had) {
					f.Loud[cell] = got
				}
			}
			for cell, bank := range a.phase {
				got := bank.read()
				if had, ok := f.Phase[cell]; !ok || got.louder(had.sidesReading) {
					f.Phase[cell] = got
				}
			}
			for cell, bank := range a.sides {
				got := bank.read().sidesReading
				if had, ok := f.Sides[cell]; !ok || got.louder(had) {
					f.Sides[cell] = got
				}
			}
		}
		a.frames = 0
		a.name(totalMix)
	}
	m.mu.Lock()
	m.frame = named(f)
	m.mu.Unlock()
	hub.Invalidate(topicAudio)
}

// noteShown keeps what a page is showing. It counts until the page says
// otherwise or its connection ends.
func (h *Hub) noteShown(c *hubClient, r shownRequest) {
	notCell := func(cell string) bool { return !audioCell(cell) }
	r.Bands = r.Bands[:min(len(r.Bands), audioMaxBands)]
	r.Loud = slices.DeleteFunc(r.Loud, notCell)
	r.Phase = slices.DeleteFunc(r.Phase, notCell)
	r.Sides = slices.DeleteFunc(r.Sides, notCell)
	h.mu.Lock()
	c.shown = r
	h.mu.Unlock()
}

// shown is what all pages show together.
func (h *Hub) shown() shownRequest {
	h.mu.Lock()
	defer h.mu.Unlock()
	var all shownRequest
	for c := range h.clients {
		all.RMS = all.RMS || c.shown.RMS
		all.Bands = addUpTo(audioMaxBands, all.Bands, c.shown.Bands)
		all.Loud = addUpTo(audioMaxLoud, all.Loud, c.shown.Loud)
		all.Phase = addUpTo(audioMaxPhase, all.Phase, c.shown.Phase)
		all.Sides = addUpTo(audioMaxSides, all.Sides, c.shown.Sides)
	}
	return all
}

// addUpTo joins two lists without repeats, up to a length.
func addUpTo(most int, list, more []string) []string {
	for _, key := range more {
		if len(list) < most && !slices.Contains(list, key) {
			list = append(list, key)
		}
	}
	return list
}

// deviceName is the interface TotalMix says it is showing.
func (s *TotalMixService) deviceName() string {
	if s == nil {
		return ""
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.device
}
