package main

import (
	"cmp"
	"fmt"
	"maps"
	"math"
	"reflect"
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
	Seconds float64                 `json:"s"` // how long it was measured for
	Bands   map[string][]float64    `json:"bands"`
	Loud    map[string]loudReading  `json:"loud"`
	Phase   map[string]phaseReading `json:"phase"`
	Sides   map[string]sidesReading `json:"sides"`
}

// only is the part of a frame that one page shows. All pages are measured together,
// and what another one shows is none of its business.
func (f audioFrame) only(r shownRequest) audioFrame {
	return audioFrame{Seconds: f.Seconds, Bands: onlyKeys(f.Bands, r.Bands), Loud: onlyKeys(f.Loud, r.Loud), Phase: onlyKeys(f.Phase, r.Phase), Sides: onlyKeys(f.Sides, r.Sides)}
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
	audioMaxAsked = 64 // of one kind, by one page
	audioFrameGap = 50 * time.Millisecond
	audioIdle     = 3 * time.Second // kept open while a page changes its mind
	// A device that plays nothing sends nothing, which is not the same as a
	// packet that is a little late.
	audioLate = 150 * time.Millisecond
	// How long a source may be silent before another one with the same channel is
	// taken instead.
	audioPinned = 2 * time.Second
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
	keys   []string    // whose audio each channel is; "" is not known
	heard  []time.Time // when each channel last had a sound
	frames int
	begun  bool
	last   time.Time // of the last packet
	looked time.Time // when it was last asked for one
	needed time.Time // when a page last showed something of it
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

func (a *audioStream) take(samples []float32, frames int, gap bool, now time.Time) {
	// A device that plays nothing sends nothing, and goes on after the pause as if
	// there had been none. Only a gap without a pause before it is a loss.
	if paused := a.looked.Sub(a.last) > audioLate; gap || paused {
		a.broken(gap && !paused && a.begun)
	}
	a.begun = true
	a.frames += frames
	a.last = now
	for i, v := range samples {
		if c := i % len(a.keys); (v > 1e-5 || v < -1e-5) && c < len(a.heard) {
			a.heard[c] = now
		}
	}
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

// broken tells every measurement that what comes next does not follow what it had.
func (a *audioStream) broken(lost bool) {
	for _, bank := range a.bands {
		if bank != nil {
			bank.reset()
		}
	}
	for _, bank := range a.loud {
		bank.broken(lost)
	}
}

// plays says whether a cell had a sound on this device lately.
func (a *audioStream) plays(cell string, now time.Time) bool {
	for _, c := range cellChannels(cell, a.keys) {
		if now.Sub(a.heard[c]) < audioPinned {
			return true
		}
	}
	return false
}

// audioPins remembers which device each cell is measured on. The same channels can
// be on two of them, eight at once and in pairs. Taking the louder one anew for every
// frame would mix two programmes in one figure, so a cell stays where it is until
// that device is silent and another one plays.
type audioPins map[string]string

func (p audioPins) pick(cell string, open []*audioStream, now time.Time) *audioStream {
	var first, had, plays *audioStream
	for _, a := range open {
		if cellChannels(cell, a.keys) == nil {
			continue
		}
		if first == nil {
			first = a
		}
		if a.block.ID == p[cell] {
			had = a
		}
		if plays == nil && a.plays(cell, now) {
			plays = a
		}
	}
	switch {
	case had != nil && (plays == nil || had.plays(cell, now)):
		return had
	case plays != nil:
		first = plays
	}
	if first != nil {
		p[cell] = first.block.ID
	}
	return first
}

// cells is everything that is asked for.
func (r shownRequest) cells() []string { return slices.Concat(r.Bands, r.Loud, r.Phase, r.Sides) }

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
	return shownRequest{RMS: asked.RMS, Bands: some(audioMaxBands, had.Bands, asked.Bands), Loud: some(audioMaxLoud, had.Loud, asked.Loud),
		Phase: some(audioMaxPhase, had.Phase, asked.Phase), Sides: some(audioMaxSides, had.Sides, asked.Sides)}, left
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
		"built": audiocap.Built, "enabled": cfg.Enabled, "inputs": cfg.Inputs,
		"running": m.running, "problem": m.problem, "channels": append([]string{}, m.channels...),
		"bands": audioBandCentres, "assigned": currentLoopbacks(), "sources": append([]string{}, m.sources...),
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
				problem = fmt.Sprintf("no Windows audio device of the %s was found, or its channel layout is not known", device)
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
		if want.audio() {
			wantedAt = now
		}
		listening := now.Sub(wantedAt) < audioIdle
		fault := problem
		if shows == nil || !reflect.DeepEqual(want, showsFor) {
			shows, showsFor = map[string]bool{}, want
			for id, keys := range carried {
				shows[id] = slices.ContainsFunc(want.cells(), func(cell string) bool { return cellChannels(cell, keys) != nil })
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
				a, err := openAudio(b)
				if err != nil {
					fault = err.Error()
					problem = fault
					retry[id] = now.Add(5 * time.Second)
					continue
				}
				a.name(totalMix)
				a.last, a.looked, a.needed = now, now, now
				open[id] = a
			}
			for id, a := range open {
				err := error(nil)
				if here[id] {
					a.want(want)
					err = a.stream.Read(func(samples []float32, frames int, gap bool) { a.take(samples, frames, gap, now) })
					a.looked = now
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
				f := measured(streams, want, pins, now)
				f.Seconds = min(now.Sub(framed), time.Second).Seconds()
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
	return &audioStream{block: b, stream: s, bands: make([]*bandBank, s.Channels), keys: make([]string, s.Channels), heard: make([]time.Time, s.Channels)}, nil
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

// measured reads every stream and takes each cell from the device it is pinned to.
func measured(open []*audioStream, want shownRequest, pins audioPins, now time.Time) audioFrame {
	f := audioFrame{Bands: map[string][]float64{}, Loud: map[string]loudReading{}, Phase: map[string]phaseReading{}, Sides: map[string]sidesReading{}}
	wanted := want.cells()
	for cell := range pins {
		if !slices.Contains(wanted, cell) {
			delete(pins, cell)
		}
	}
	from := map[string]*audioStream{}
	for _, cell := range wanted {
		if from[cell] == nil {
			from[cell] = pins.pick(cell, open, now)
		}
	}
	for _, a := range open {
		late := a.frames == 0 && now.Sub(a.last) < audioLate
		// All are read, or a device that is taken later would begin with a mean of
		// everything it did until then.
		for c, bank := range a.bands {
			if bank == nil {
				continue
			}
			if got := bank.read(late); from[a.keys[c]] == a {
				f.Bands[a.keys[c]] = got
			}
		}
		// A device that sent nothing has nothing to add to these.
		if a.frames > 0 {
			readCells(a, from, a.loud, f.Loud, (*loudBank).read)
			readCells(a, from, a.phase, f.Phase, (*phaseBank).read)
			readCells(a, from, a.sides, f.Sides, func(b *phaseBank) sidesReading { return b.read().sidesReading })
		}
		a.frames = 0
		a.name(totalMix)
	}
	return f
}

func readCells[B, R any](a *audioStream, from map[string]*audioStream, banks map[string]B, into map[string]R, read func(B) R) {
	for cell, bank := range banks {
		if got := read(bank); from[cell] == a {
			into[cell] = got
		}
	}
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
	notCell := func(cell string) bool { return !audioCell(cell) }
	for _, list := range []*[]string{&r.Bands, &r.Loud, &r.Phase, &r.Sides} {
		*list = slices.DeleteFunc(*list, notCell)
		*list = (*list)[:min(len(*list), audioMaxAsked)]
	}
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
		all.Bands = addUpTo(math.MaxInt, all.Bands, c.shown.Bands)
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
