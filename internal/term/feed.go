// Package term shows a running RMEdiy in a terminal. It is a client, as a browser is:
// it opens no device, and several can run beside each other and over SSH.
package term

import (
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"
)

const (
	noLevel = -200.0
	stale   = 600 * time.Millisecond // a feed older than this is not drawn as now
)

type channel struct {
	Key   string `json:"key"`
	Name  string `json:"name"`
	Bus   string `json:"bus"`
	Index int    `json:"index"`
}

type sides struct{ LL, RR, LR float64 }

type loud struct {
	Run    int64     `json:"run"`
	N      int       `json:"n"`
	Blocks []float64 `json:"b"`
	Peaks  []float64 `json:"p"`
	Tail   []float64 `json:"tail"`
}

type audioFrame struct {
	Bands map[string][]float64 `json:"bands"`
	Loud  map[string]loud      `json:"loud"`
	Sides map[string]sides     `json:"sides"`
}

type audioStatus struct {
	Built    bool      `json:"built"`
	Enabled  bool      `json:"enabled"`
	Problem  string    `json:"problem"`
	Channels []string  `json:"channels"`
	Bands    []float64 `json:"bands"`
	// Devices lists the channels of each audio device.
	Devices [][]string `json:"devices"`
}

// shown is what this terminal asks the server to measure.
type shown struct {
	RMS   bool     `json:"rms"`
	Bands []string `json:"bands"`
	Loud  []string `json:"loud"`
	Sides []string `json:"sides"`
}

type feed struct {
	mu       sync.Mutex
	trouble  string // why nothing arrives, or ""
	device   string
	online   bool
	channels []channel
	stereo   map[string]bool
	levels   map[string]float64
	rms      map[string][2]float64
	rmsAt    time.Time
	audio    audioStatus
	frame    audioFrame           // the last reading of each channel
	heard    map[string]time.Time // when: bands by channel, loudness and sides by cell
	loudness map[string]*loudness
	want     shown
	conn     *websocket.Conn
}

func newFeed() *feed {
	return &feed{trouble: "connecting", stereo: map[string]bool{}, levels: map[string]float64{},
		loudness: map[string]*loudness{}, heard: map[string]time.Time{}}
}

// socketURL turns what somebody typed into the address of the websocket.
func socketURL(at string) (string, error) {
	if !strings.Contains(at, "://") {
		at = "http://" + at
	}
	u, err := url.Parse(at)
	if err != nil || u.Host == "" {
		return "", fmt.Errorf("%q is not an address such as 192.0.2.10:3333", at)
	}
	switch u.Scheme {
	case "http":
		u.Scheme = "ws"
	case "https":
		u.Scheme = "wss"
	default:
		return "", fmt.Errorf("%s is not http or https", u.Scheme)
	}
	if u.Port() == "" && u.Scheme == "ws" {
		u.Host += ":3333"
	}
	u.Path, u.RawQuery = "/ws", "delta=1"
	return u.String(), nil
}

// run keeps the connection up until stop is closed.
func (f *feed) run(address, key string, stop <-chan struct{}) {
	header := http.Header{}
	if key != "" {
		header.Set("X-RMEdiy-Key", key)
	}
	for {
		conn, answer, err := websocket.DefaultDialer.Dial(address, header)
		if err == nil {
			f.mu.Lock()
			f.trouble, f.conn = "", conn
			f.tell()
			f.mu.Unlock()
			err = f.read(conn)
			_ = conn.Close()
		} else if answer != nil && (answer.StatusCode == http.StatusUnauthorized || answer.StatusCode == http.StatusForbidden) {
			err = fmt.Errorf("RMEdiy asks for a key: set RMEDIY_KEY")
		}
		f.mu.Lock()
		f.trouble, f.conn, f.levels, f.rms = err.Error(), nil, map[string]float64{}, nil
		f.mu.Unlock()
		select {
		case <-stop:
			return
		case <-time.After(2 * time.Second):
		}
	}
}

func (f *feed) read(conn *websocket.Conn) error {
	for {
		_, data, err := conn.ReadMessage()
		if err != nil {
			return err
		}
		f.take(data, time.Now())
	}
}

// ask says what is on screen, when that changed. The server measures nothing else.
func (f *feed) ask(want shown) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if fmt.Sprint(want) == fmt.Sprint(f.want) {
		return
	}
	f.want = want
	f.tell()
}

func (f *feed) tell() {
	if f.conn != nil {
		_ = f.conn.SetWriteDeadline(time.Now().Add(time.Second))
		_ = f.conn.WriteJSON(map[string]shown{"shown": f.want})
	}
}

func (f *feed) take(data []byte, now time.Time) {
	var m struct {
		Type string          `json:"type"`
		Data json.RawMessage `json:"data"`
	}
	if json.Unmarshal(data, &m) != nil {
		return
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	switch m.Type {
	case "meters":
		levels := map[string]float64{}
		if json.Unmarshal(m.Data, &levels) == nil {
			f.levels = levels
		}
	case "rms":
		rms := map[string][2]float64{}
		if json.Unmarshal(m.Data, &rms) == nil {
			f.rms, f.rmsAt = rms, now
		}
	case "channels":
		var list []channel
		if json.Unmarshal(m.Data, &list) == nil {
			f.channels = list
		}
	case "controls", "controls_patch":
		var list []struct {
			Address string  `json:"address"`
			Value   float64 `json:"value"`
		}
		_ = json.Unmarshal(m.Data, &list) // a text value among them leaves the others whole
		for _, c := range list {
			parts := strings.Split(c.Address, "/")
			if len(parts) == 4 && parts[3] == "stereo" {
				if bus := map[string]string{"input": "in", "playback": "pb", "output": "out"}[parts[1]]; bus != "" {
					f.stereo[bus+"/"+parts[2]] = c.Value > 0.5
				}
			}
		}
	case "status":
		var s struct {
			TotalMix struct {
				Online bool   `json:"online"`
				Device string `json:"device"`
			} `json:"totalmix"`
			Audio audioStatus `json:"audio"`
		}
		if json.Unmarshal(m.Data, &s) == nil {
			f.online, f.device, f.audio = s.TotalMix.Online, s.TotalMix.Device, s.Audio
		}
	case "audio":
		var a audioFrame
		if json.Unmarshal(m.Data, &a) != nil {
			return
		}
		if f.frame.Bands == nil {
			f.frame.Bands = map[string][]float64{}
		}
		if f.frame.Sides == nil {
			f.frame.Sides = map[string]sides{}
		}
		for key, b := range a.Bands {
			f.frame.Bands[key], f.heard["bands "+key] = b, now
		}
		for id, d := range a.Sides {
			f.frame.Sides[id], f.heard["sides "+id] = d, now
		}
		for id, r := range a.Loud {
			f.heard["loud "+id] = now
			if f.loudness[id] == nil {
				f.loudness[id] = &loudness{}
			}
			f.loudness[id].add(r)
		}
	}
}

// fresh says whether every one of these arrived lately. Each has its own clock: a
// spectrum that goes on must not keep an old loudness on the screen.
func (f *feed) fresh(now time.Time, what string, ids ...string) bool {
	for _, id := range ids {
		if now.Sub(f.heard[what+" "+id]) >= stale {
			return false
		}
	}
	return true
}

// together says whether one device carries both sides. Two devices do not start at the
// same moment, so their sides cannot be compared.
func (f *feed) together(c cell) bool {
	return slices.ContainsFunc(f.audio.Devices, func(carried []string) bool {
		return !slices.ContainsFunc(c.keys, func(k string) bool { return !slices.Contains(carried, k) })
	})
}

// cell is one meter: a channel, or a stereo pair.
type cell struct {
	name string
	bus  string
	keys []string
}

func (c cell) id() string { return strings.Join(c.keys, ",") }

// cells lists what the desk has, a pair once. Its right side has a name nobody gave it.
func (f *feed) cells() []cell {
	var out []cell
	right := map[string]bool{}
	for _, c := range f.channels {
		if right[c.Key] {
			continue
		}
		one := cell{name: c.Name, bus: c.Bus, keys: []string{c.Key}}
		if f.stereo[c.Key] {
			other := fmt.Sprintf("%s/%d", c.Bus, c.Index+1)
			right[other] = true
			one.keys = append(one.keys, other)
		}
		out = append(out, one)
	}
	return out
}

func (f *feed) level(key string) float64 {
	if v, ok := f.levels[key]; ok {
		return v
	}
	return noLevel
}

// loudness makes the longer figures of BS.1770 from the tenths of a second that arrive.
type loudness struct {
	begun  bool
	run    int64
	seen   int
	recent []float64 // power of the last three seconds
	blocks blockBins // every 400 ms, one each tenth
	peak   float64
}

func power(db float64) float64 { return math.Pow(10, db/10) }
func decibels(p float64) float64 {
	if p <= 0 {
		return noLevel
	}
	return 10 * math.Log10(p)
}

func (l *loudness) add(r loud) {
	if !l.begun {
		// What was there before belongs to somebody else's measurement.
		l.begun, l.run, l.seen, l.peak = true, r.Run, r.N, noLevel
		return
	}
	if l.run != r.Run {
		l.run, l.seen, l.recent = r.Run, 0, nil
		for _, p := range r.Tail {
			l.peak = math.Max(l.peak, p)
		}
	}
	fresh := r.N - l.seen
	l.seen = r.N
	if fresh > len(r.Blocks) { // more was missed than is sent again
		fresh, l.recent = len(r.Blocks), nil
	}
	for i := len(r.Blocks) - max(0, fresh); i < len(r.Blocks); i++ {
		l.recent = append(l.recent, power(r.Blocks[i]))
		if len(l.recent) > 30 {
			l.recent = l.recent[1:]
		}
		if m := l.mean(4); m > power(-70) {
			l.blocks.add(m)
		}
		if i < len(r.Peaks) {
			l.peak = math.Max(l.peak, r.Peaks[i])
		}
	}
}

// mean is the power over the last n tenths, or 0 until there are that many.
func (l *loudness) mean(n int) float64 {
	if len(l.recent) < n {
		return 0
	}
	return average(l.recent[len(l.recent)-n:], 0)
}

// integrated leaves out what is 10 LU below the average, as the standard says.
func (l *loudness) integrated() float64 {
	return decibels(l.blocks.average(l.blocks.average(0) / 10))
}

// blockBins holds the blocks by their level in tenths of a dB, with the exact power of
// each tenth, so that a day takes no more room than a minute.
type blockBins map[int]struct {
	power float64
	n     int
}

func (b *blockBins) add(p float64) {
	if *b == nil {
		*b = blockBins{}
	}
	at := int(math.Floor(decibels(p) * 10))
	bin := (*b)[at]
	bin.power, bin.n = bin.power+p, bin.n+1
	(*b)[at] = bin
}

func (b blockBins) count() (n int) {
	for _, bin := range b {
		n += bin.n
	}
	return n
}

func (b blockBins) average(above float64) float64 {
	sum, n := 0.0, 0
	for _, bin := range b {
		if bin.power/float64(bin.n) > above {
			sum, n = sum+bin.power, n+bin.n
		}
	}
	return sum / float64(max(n, 1))
}

func average(list []float64, above float64) float64 {
	sum, n := 0.0, 0
	for _, p := range list {
		if p > above {
			sum, n = sum+p, n+1
		}
	}
	return sum / float64(max(n, 1))
}
