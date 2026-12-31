package main

import (
	"cmp"
	"fmt"
	"maps"
	"math"
	"reflect"
	"slices"
	"sync"
	"time"

	"github.com/n00bmax/RMEdiy/audiocap"
	"github.com/n00bmax/RMEdiy/internal/measure"
	"k8s.io/klog/v2"
)

// AudioConfig switches the measurements that need the audio: spectrum, loudness
// and phase. TotalMix sends levels only, so the audio itself has to come from
// Windows or macOS, which has what it plays and records. The hardware outputs are
// mixed inside the interface, so the computer has only those with Loopback on in
// TotalMix: they arrive on the input of the same number. RMEdiy never switches it.
type AudioConfig struct {
	Enabled bool `yaml:"enabled" json:"enabled"`
	// Inputs adds the hardware inputs, and the outputs that arrive on them.
	// The computer shows its microphone sign then.
	Inputs bool `yaml:"inputs" json:"inputs"`
}

// audioFrame is what was measured since the last frame.
type audioFrame struct {
	Seconds float64 `json:"s"` // how long it was measured for
	measure.Reading
}

// only is the part of a frame that one page shows. All pages are measured together,
// and what another one shows is none of its business.
func (f audioFrame) only(r shownRequest) audioFrame {
	return audioFrame{f.Seconds, f.For(r.Cells, func(cell string) string { return cell })}
}

// shownRequest is what one page is showing at the moment.
type shownRequest struct {
	RMS bool `json:"rms"`
	Pre bool `json:"pre"` // levels from before the effects
	measure.Cells
}

const (
	audioMaxBands = 8 // channels with a spectrum, over all pages
	audioMaxLoud  = 16
	audioMaxPhase = 4
	audioMaxSides = 48
	audioMaxAsked = 64 // of one kind, by one page
	audioFrameGap = 50 * time.Millisecond
	audioIdle     = 3 * time.Second // kept open while a page changes its mind
	// How long a source may be silent before another one with the same channel is
	// taken instead.
	audioPinned = 2 * time.Second
)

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

// audioStream is an open device and what is measured on it.
type audioStream struct {
	block  audioBlock
	stream *audiocap.Stream
	engine *measure.Engine
	needed time.Time // when a page last showed something of it
}

// audioPins remembers which device each cell is measured on. The same channels can
// be on two of them, eight at once and in pairs. Taking the louder one anew for every
// frame would mix two programmes in one figure, so a cell stays where it is until
// that device is silent and another one plays.
type audioPins map[string]string

func (p audioPins) pick(cell string, open []*audioStream, now time.Time) *audioStream {
	var first, had, plays *audioStream
	since := now.Add(-audioPinned)
	for _, a := range open {
		if !a.engine.Has(cell) {
			continue
		}
		if first == nil {
			first = a
		}
		if a.block.ID == p[cell] {
			had = a
		}
		if plays == nil && a.engine.Heard(cell, since) {
			plays = a
		}
	}
	switch {
	case had != nil && (plays == nil || had.engine.Heard(cell, since)):
		return had
	case plays != nil:
		first = plays
	}
	if first != nil {
		p[cell] = first.block.ID
	}
	return first
}

// choose picks a device for every cell. One that is taken over from another device
// starts its loudness anew, with the tenth of a second in which it was noticed: what it
// did before that was not part of that measurement.
func (p audioPins) choose(wanted []string, open []*audioStream, now time.Time) map[string]*audioStream {
	from := map[string]*audioStream{}
	for _, cell := range wanted {
		if from[cell] != nil {
			continue
		}
		had := p[cell]
		a := p.pick(cell, open, now)
		if a != nil && had != "" && had != a.block.ID {
			a.engine.TakeOver(cell)
		}
		from[cell] = a
	}
	return from
}

// admit keeps the work within limits. What was measured before goes on, so a new
// page cannot take a figure away from another one. The second result is what had to
// be left out.
func admit(had, asked shownRequest) (shownRequest, []string) {
	var left []string
	some := func(most int, had, asked []string) []string {
		kept := slices.DeleteFunc(slices.Clone(had), func(cell string) bool { return !slices.Contains(asked, cell) })
		kept = addUpTo(most, kept, asked)
		for _, cell := range asked {
			if !slices.Contains(kept, cell) && !slices.Contains(left, cell) {
				left = append(left, cell)
			}
		}
		return kept
	}
	return shownRequest{asked.RMS, asked.Pre, measure.Cells{Bands: some(audioMaxBands, had.Bands, asked.Bands), Fine: some(measure.MaxFine, had.Fine, asked.Fine),
		Loud: some(audioMaxLoud, had.Loud, asked.Loud), Phase: some(audioMaxPhase, had.Phase, asked.Phase), Sides: some(audioMaxSides, had.Sides, asked.Sides)}}, left
}

// AudioMeter measures while at least one page shows it. An open stream keeps
// Windows awake, so nothing is open otherwise.
type AudioMeter struct {
	mu       sync.Mutex
	frame    audioFrame
	channels []string
	sources  []string // what could be measured with the inputs switched on
	devices  [][]string
	left     []string // what the pages show and there was no room for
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
		"built": audiocap.Built, "system": audiocap.System, "enabled": cfg.Enabled, "inputs": cfg.Inputs,
		"running": m.running, "problem": m.problem, "channels": append([]string{}, m.channels...),
		"bands": measure.BandCentres, "assigned": currentLoopbacks(), "sources": append([]string{}, m.sources...),
		"devices": append([][]string{}, m.devices...), "left": append([]string{}, m.left...),
	}
}

func (m *AudioMeter) report(channels, sources []string, devices [][]string, left []string, running bool, problem string) {
	m.mu.Lock()
	changed := !slices.Equal(m.channels, channels) || !slices.Equal(m.sources, sources) || !slices.EqualFunc(m.devices, devices, slices.Equal) || !slices.Equal(m.left, left) || m.running != running || m.problem != problem
	if problem != "" && m.problem != problem {
		klog.Warningf("audio measurement: %s", problem)
	}
	m.channels, m.sources, m.devices, m.left, m.running, m.problem = channels, sources, devices, left, running, problem
	m.mu.Unlock()
	if changed {
		hub.Invalidate(topicStatus)
	}
}

// run owns every stream. Windows wants them used on one thread.
func (m *AudioMeter) run() {
	detach, err := audiocap.Attach()
	if err != nil {
		m.report(nil, nil, nil, nil, false, err.Error())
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
		shown            shownRequest
		left             []string
		carried          map[string][]string // the channels of each device
		shows            map[string]bool     // whether a page shows something of it
		showsFor         shownRequest
		pins             = audioPins{}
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
			m.report(nil, nil, nil, nil, false, "")
			looked, listed = time.Time{}, time.Time{}
			time.Sleep(time.Second)
			continue
		}
		if cfg != was || now.Sub(looked) > 10*time.Second {
			was, looked, listed, problem = cfg, now, time.Time{}, ""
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
				problem = fmt.Sprintf("no audio device of the %s was found, or its channel layout is not known", device)
			}
		}

		if now.Sub(listed) > time.Second {
			carried = map[string][]string{}
			for _, b := range blocks {
				carried[b.ID] = audioKeys([]audioBlock{b}, totalMix)
			}
			shows = nil
		}
		assigned := currentLoopbacks()
		shown, left = admit(shown, hub.shown())
		want := assigned.sources(shown)
		if want.Any() {
			wantedAt = now
		}
		listening := now.Sub(wantedAt) < audioIdle
		fault := problem
		if shows == nil || !reflect.DeepEqual(want, showsFor) {
			shows, showsFor = map[string]bool{}, want
			for id, keys := range carried {
				shows[id] = slices.ContainsFunc(want.All(), func(cell string) bool { return measure.CellChannels(cell, keys) != nil })
			}
		}
		if !listening {
			closeAll()
		} else {
			here := map[string]bool{}
			for _, b := range blocks {
				id := b.ID
				here[id] = true
				if a := open[id]; a != nil {
					if shows[id] {
						a.needed = now
					} else if now.Sub(a.needed) > audioIdle {
						a.stream.Close()
						delete(open, id)
					}
					continue
				}
				if !shows[id] || now.Before(retry[id]) {
					continue
				}
				a, err := openAudio(b, now)
				if err != nil {
					fault = err.Error()
					problem = fault
					retry[id] = now.Add(5 * time.Second)
					continue
				}
				a.needed = now
				open[id] = a
			}
			for id, a := range open {
				err := error(nil)
				if here[id] {
					a.engine.Configure(want.Cells)
					err = a.stream.Read(func(samples []float32, frames int, gap bool) { a.engine.Push(samples, frames, gap, now) })
					a.engine.Polled(now)
				}
				if err != nil || !here[id] {
					a.stream.Close()
					delete(open, id)
					retry[id] = now.Add(2 * time.Second)
					looked = time.Time{} // it may have come back as another device
				}
			}
			if now.Sub(framed) >= audioFrameGap {
				var streams []*audioStream
				for _, b := range blocks {
					if a := open[b.ID]; a != nil {
						streams = append(streams, a)
					}
				}
				f := audioFrame{min(now.Sub(framed), time.Second).Seconds(), measured(streams, want.Cells, pins, now)}
				framed = now
				m.publish(assigned.name(f, shown))
			}
		}
		if now.Sub(listed) > time.Second || fault != "" {
			listed, keys, sources = now, assigned.keys(audioKeys(blocks, totalMix)), audioKeys(inputs, totalMix)
			devices = audioDevices(blocks, totalMix)
		}
		m.report(keys, sources, devices, left, listening && len(open) > 0, fault)
		if listening {
			time.Sleep(10 * time.Millisecond)
		} else {
			time.Sleep(200 * time.Millisecond)
		}
	}
}

func openAudio(b audioBlock, now time.Time) (*audioStream, error) {
	s, err := audiocap.Open(b.Endpoint)
	if err != nil {
		return nil, err
	}
	// Above 48 kHz ADAT and MADI carry fewer channels and the numbers shift.
	if s.Channels != b.count || s.Rate > 48000 {
		s.Close()
		return nil, fmt.Errorf("%s: %d channels at %d Hz, which is not known here", b.Name, s.Channels, s.Rate)
	}
	return &audioStream{block: b, stream: s, engine: measure.NewEngine(s.Rate, b.keys(totalMix), now)}, nil
}

// keys says whose audio each channel of a device is; "" is not known.
func (b audioBlock) keys(desk *TotalMixService) []string {
	out := make([]string, b.count)
	for c := range out {
		out[c] = b.key(c, desk)
	}
	return out
}

// audioKeys lists what can be measured now.
func audioKeys(blocks []audioBlock, desk *TotalMixService) []string {
	var out []string
	for _, b := range blocks {
		for _, key := range b.keys(desk) {
			if key != "" && !slices.Contains(out, key) {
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

// measured reads every stream and takes each cell from the device it is pinned to. All
// are read, or a device that is taken later would begin with a mean of everything it did
// until then.
func measured(open []*audioStream, want measure.Cells, pins audioPins, now time.Time) measure.Reading {
	wanted := want.All()
	for cell := range pins {
		if !slices.Contains(wanted, cell) {
			delete(pins, cell)
		}
	}
	from, all := pins.choose(wanted, open, now), measure.NewReading()
	for _, a := range open {
		all.Add(a.engine.Read(now), func(cell string) bool { return from[cell] == a })
		a.engine.Name(a.block.keys(totalMix))
	}
	return all
}

func (m *AudioMeter) publish(f audioFrame) {
	m.mu.Lock()
	m.frame = f
	m.mu.Unlock()
	hub.Invalidate(topicAudio)
}

// noteShown keeps what a page is showing. It counts until the page says
// otherwise or its connection ends.
func (h *Hub) noteShown(c *hubClient, r shownRequest) {
	r.Cells = r.Each(func(list []string) []string {
		list = slices.DeleteFunc(list, func(cell string) bool { return !measure.IsCell(cell) })
		return list[:min(len(list), audioMaxAsked)]
	})
	h.mu.Lock()
	c.shown = r
	h.mu.Unlock()
}

// shown is what all pages show together, the page that came first first.
func (h *Hub) shown() shownRequest {
	h.mu.Lock()
	defer h.mu.Unlock()
	clients := slices.SortedFunc(maps.Keys(h.clients), func(a, b *hubClient) int { return cmp.Compare(a.order, b.order) })
	var all shownRequest
	for _, c := range clients {
		all.RMS = all.RMS || c.shown.RMS
		all.Pre = all.Pre || c.shown.Pre
		all.Bands = addUpTo(math.MaxInt, all.Bands, c.shown.Bands)
		all.Fine = addUpTo(math.MaxInt, all.Fine, c.shown.Fine)
		all.Loud = addUpTo(math.MaxInt, all.Loud, c.shown.Loud)
		all.Phase = addUpTo(math.MaxInt, all.Phase, c.shown.Phase)
		all.Sides = addUpTo(math.MaxInt, all.Sides, c.shown.Sides)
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
