package hub

import (
	"cmp"
	"encoding/json"
	"maps"
	"math"
	"net/http"
	"reflect"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gorilla/websocket"
	"github.com/julienschmidt/httprouter"
	"github.com/n00bmax/RMEdiy/pkg/measure"
	"k8s.io/klog/v2"
)

// Hub fans RMEdiy state out to websocket clients. Meters arrive from TotalMix
// far faster than any browser needs to repaint, so meter frames are coalesced
// into a snapshot and flushed on a ticker instead of being forwarded one by
// one. Everything else (channel changes, ADI parameters, connection state) is
// marked dirty and flushed on the same tick, which keeps a single client to
// roughly 20 messages a second regardless of how busy the mixer is.
//
// It knows nothing of mixers, though: whoever has something to show registers it with
// Topic or Feed, and says with Invalidate that it changed.
type Hub struct {
	mu      sync.Mutex
	clients map[*Client]struct{}

	topics []source
	feeds  []Feed

	// Version is the build of the pages being served, and MayRead whether a page of
	// another origin may listen. Both are set before Start.
	Version func() string
	MayRead func(r *http.Request) bool

	dirty map[string]struct{}
	// Which entries of a keyed topic changed since the last tick. See
	// InvalidateKey.
	changed  map[string]map[string]struct{}
	interval time.Duration
	now      chan struct{} // FlushNow
	feedNow  chan string   // FeedNow
	stopCh   chan struct{}
	once     sync.Once

	// A dropped frame was only a V(4) log line, which means in practice it
	// was invisible: "the meters feel laggy" could not be told apart from
	// "the hub is throwing this page's frames away". Counted so it can be
	// read off /api/console/stats instead of argued about.
	sent    uint64
	dropped uint64
}

// ClientInfo identifies one open socket.
type ClientInfo struct {
	Agent   string `json:"agent"`
	Addr    string `json:"addr"`
	Browser bool   `json:"browser"`
	AgeSec  int    `json:"age_s"`
	// Per socket, because the hub-wide figure cannot say *who* is losing
	// frames: Home Assistant on the far side of the network and a browser on
	// this machine add into one number, and a page that stutters looks the
	// same as one that is fine beside a slow integration.
	Sent    uint64 `json:"frames_sent"`
	Dropped uint64 `json:"frames_dropped"`
}

// Stats is what the hub will admit to.
type Stats struct {
	Clients int          `json:"clients"`
	Sent    uint64       `json:"frames_sent"`
	Dropped uint64       `json:"frames_dropped"`
	Browser int          `json:"browser_clients"`
	Settled int          `json:"-"` // browsers connected long enough to have reported
	Detail  []ClientInfo `json:"client_detail,omitempty"`
}

// looksLikeABrowser is deliberately crude: it only has to separate a real page
// from Home Assistant's aiohttp client and SignalRGB's XMLHttpRequest.
func looksLikeABrowser(agent string) bool {
	a := strings.ToLower(agent)
	if strings.Contains(a, "python") || strings.Contains(a, "aiohttp") || strings.Contains(a, "go-http") {
		return false
	}
	return strings.Contains(a, "mozilla") || strings.Contains(a, "webkit") || strings.Contains(a, "chrome")
}

// Stats reports the fan-out counters.
func (h *Hub) Stats() Stats {
	h.mu.Lock()
	defer h.mu.Unlock()
	out := Stats{Clients: len(h.clients), Sent: h.sent, Dropped: h.dropped}
	now := time.Now()
	for c := range h.clients {
		browser := looksLikeABrowser(c.agent)
		if browser {
			out.Browser++
			if now.Sub(c.since) > 10*time.Second {
				out.Settled++
			}
		}
		out.Detail = append(out.Detail, ClientInfo{
			Agent: c.agent, Addr: c.addr, Browser: browser,
			AgeSec: int(now.Sub(c.since).Seconds()),
			Sent:   c.sent, Dropped: c.dropped,
		})
	}
	return out
}

type Client struct {
	conn   *websocket.Conn
	sendCh chan []byte
	hub    *Hub

	// Who connected, so a socket that is being fed frames but never reports
	// back can be told apart from one that is. A browser page running current
	// code POSTs /api/console/stats; Home Assistant and SignalRGB never do.
	// Without this, a page on cached JavaScript looks identical to no page at
	// all - clients:2, pages:[] - and that cost two debugging sessions.
	agent string
	addr  string
	since time.Time
	order uint64 // counts connections: two can come within one tick of the clock

	// Guarded by hub.mu, like the hub-wide counters beside them.
	sent    uint64
	dropped uint64

	// Asked for ?delta=1, so keyed topics arrive as patches.
	Options
	// What this page shows of the feeds that only go to pages that show them.
	shown Shown
	// Topics this client needs in full: all of them when it connects, and
	// any whose frame it was too slow to take. Without the second half a
	// dropped patch would leave a page wrong until something moved again.
	stale map[string]struct{}
	// When a keyed topic last went out whole, for clients without delta.
	wholeAt map[string]time.Time
}

type message struct {
	Type string      `json:"type"`
	Data interface{} `json:"data"`
	TS   int64       `json:"ts"`

	// The build the server is serving, on every frame.
	//
	// A rebuilt binary used to be invisible to an open page: the websocket
	// drops, the page reconnects to the new server and carries on running the
	// old JavaScript, so a fix looked like it had done nothing. Stamping the
	// asset version on each frame means a page learns within one frame of
	// reconnecting that its code is out of date, and reloads itself. This is
	// the cheap half of the problem solved for good - the page no longer
	// depends on anybody remembering ctrl-shift-R.
	AV string `json:"av,omitempty"`
}

// Options is what a client asks for when it connects.
type Options struct {
	Delta    bool // keyed topics as patches
	Monitors bool // the main pair of the other desks too, for the Overview
}

// Shown is what one page is showing at the moment.
type Shown struct {
	RMS bool `json:"rms"`
	Pre bool `json:"pre"` // levels from before the effects
	measure.Cells
}

// source is a topic every client gets. patch is nil unless it is keyed.
type source struct {
	name  string
	whole func() (interface{}, bool)
	patch func(keys map[string]struct{}) (interface{}, bool)
}

// Feed goes only to the clients that want it.
type Feed struct {
	Name string
	// Wants says whether a client is sent it.
	Wants func(Options, Shown) bool
	Data  func(Shown) interface{}
	// PerPage: what a client gets depends on what it shows.
	PerPage bool
	// Always sends it at every tick and not only after Invalidate. No data, no frame.
	Always bool
}

// Topic registers something every client is told. Topics go out in the order they are
// registered. With a patch it is keyed: see InvalidateKey.
func (h *Hub) Topic(name string, whole func() (interface{}, bool), patch func(keys map[string]struct{}) (interface{}, bool)) {
	h.topics = append(h.topics, source{name, whole, patch})
}

// Feed registers something only some clients are told. Feeds go out before the topics.
func (h *Hub) Feed(f Feed) { h.feeds = append(h.feeds, f) }

// Default is the server's hub. The functions named like its methods act on it.
var Default = New(50 * time.Millisecond)

func Invalidate(topic string)         { Default.Invalidate(topic) }
func InvalidateKey(topic, key string) { Default.InvalidateKey(topic, key) }
func FlushNow()                       { Default.FlushNow() }
func FeedNow(name string)             { Default.FeedNow(name) }
func Counters() Stats                 { return Default.Stats() }
func Asked() Shown                    { return Default.Asked() }

var upgrader = websocket.Upgrader{
	ReadBufferSize:  1024,
	WriteBufferSize: 8192,
	// Only used for large frames; see writeLoop.
	EnableCompression: true,
	// The console is served from the same origin as the API, but Home
	// Assistant and other local clients connect cross-origin. This server is
	// meant for a trusted LAN and write operations are gated on the API key,
	// so any origin may read the stream, unless reading needs a login.
	CheckOrigin: func(r *http.Request) bool {
		return Default.MayRead == nil || Default.MayRead(r)
	},
}

const (
	Meters   = "meters"
	Channels = "channels"
	Sends    = "sends"
	Controls = "controls"
	ADI      = "adi"
	Status   = "status"
	// The converters on the MADI ports: their settings, not their levels.
	MADI = "madi"
	// The converters read over the network.
	Network = "network"
	// TotalMix's own held peaks, from a second remote slot with Peak Hold
	// on. Empty when that slot is not configured or has gone quiet.
	Holds = "holds"
	// The speaker sets, sent when one is chosen, dimmed or edited.
	Speakers = "speakers"
	// These go only to the pages that show them, as a Feed:
	// TotalMix's own RMS and the peak beside it, and what was measured in the audio.
	RMS = "rms"
	// The same from before the channel's effects.
	Pre   = "pre"
	Audio = "audio"
)

// Keyed topics are too big to send whole on every change. On a UFX+ the
// control mirror is 3.5 MB of JSON, and sending it for each step of a fader
// drag cost 68 MB/s and 18 ms of parsing a frame, with meters queued behind.

// wholeInterval is how often a client that did not ask for patches is sent a
// keyed topic. It gets everything, just not twenty times a second.
const wholeInterval = 2 * time.Second

// New is a hub that sends at most once per interval.
func New(interval time.Duration) *Hub {
	if interval <= 0 {
		interval = 50 * time.Millisecond
	}
	return &Hub{
		clients:  map[*Client]struct{}{},
		dirty:    map[string]struct{}{},
		changed:  map[string]map[string]struct{}{},
		interval: interval,
		stopCh:   make(chan struct{}),
		now:      make(chan struct{}, 1),
		feedNow:  make(chan string, 4),
	}
}

// SetInterval adjusts the flush cadence before Start is called.
func (h *Hub) SetInterval(ms int) {
	if ms <= 0 {
		return
	}
	if ms < 20 {
		ms = 20
	}
	h.interval = time.Duration(ms) * time.Millisecond
}

func (h *Hub) Start() {
	h.once.Do(func() {
		go h.flushLoop()
	})
}

func (h *Hub) Stop() {
	close(h.stopCh)
}

// Invalidate marks a topic as changed. The next tick sends its current value,
// so a thousand fader moves between ticks cost one message.
func (h *Hub) Invalidate(topic string) {
	h.mu.Lock()
	if len(h.clients) > 0 {
		h.dirty[topic] = struct{}{}
	}
	h.mu.Unlock()
}

// InvalidateKey marks one entry of a keyed topic as changed.
func (h *Hub) InvalidateKey(topic, key string) {
	h.mu.Lock()
	if len(h.clients) > 0 {
		if h.changed[topic] == nil {
			h.changed[topic] = map[string]struct{}{}
		}
		h.changed[topic][key] = struct{}{}
	}
	h.mu.Unlock()
}

func (h *Hub) Clients() int {
	h.mu.Lock()
	defer h.mu.Unlock()
	return len(h.clients)
}

// FlushNow sends what is waiting without waiting for the tick. For a feed with a steady
// pace of its own: two clocks beside each other lost three of its twenty frames a second.
func (h *Hub) FlushNow() {
	select {
	case h.now <- struct{}{}:
	default:
	}
}

// FeedNow sends one feed without waiting for the tick, and leaves the rest to it. For a
// feed that comes faster than the tick.
func (h *Hub) FeedNow(name string) {
	select {
	case h.feedNow <- name:
	default:
	}
}

// flushOne sends a feed if it is waiting.
func (h *Hub) flushOne(name string, now time.Time) {
	h.mu.Lock()
	_, waiting := h.dirty[name]
	delete(h.dirty, name)
	clients := make([]*Client, 0, len(h.clients))
	for c := range h.clients {
		clients = append(clients, c)
	}
	h.mu.Unlock()
	for _, f := range h.feeds {
		if waiting && f.Name == name {
			h.flushFeed(clients, f, now)
		}
	}
}

// flushLoop emits whatever is dirty, at most once per interval, and at FlushNow.
//
// The interval is a ceiling on how often a frame goes out, not a pace: a tick
// with nothing dirty sends nothing. Its real cost is queuing delay - a level
// that lands just after a tick waits for the next one - so the interval is
// also the worst-case latency this end adds. A UFX+ sends
// about 20 levels a second per channel, so a longer interval would drop some.
func (h *Hub) flushLoop() {
	ticker := time.NewTicker(h.interval)
	defer ticker.Stop()
	for {
		select {
		case <-h.stopCh:
			return
		case <-ticker.C:
			h.Flush(time.Now())
		case <-h.now:
			h.Flush(time.Now())
			ticker.Reset(h.interval)
		case name := <-h.feedNow:
			h.flushOne(name, time.Now())
		}
	}
}

// Flush sends every client what it is owed. Only this goroutine enqueues, so
// a patch can never overtake the full snapshot it applies to.
func (h *Hub) Flush(now time.Time) {
	h.mu.Lock()
	dirty, changed := h.dirty, h.changed
	h.dirty = map[string]struct{}{}
	h.changed = map[string]map[string]struct{}{}
	clients := make([]*Client, 0, len(h.clients))
	for c := range h.clients {
		clients = append(clients, c)
	}
	h.mu.Unlock()

	for _, f := range h.feeds {
		if _, changed := dirty[f.Name]; changed || f.Always {
			h.flushFeed(clients, f, now)
		}
	}

	for _, from := range h.topics {
		topic := from.name
		_, all := dirty[topic]
		keys := changed[topic]
		var whole, patch []*Client

		h.mu.Lock()
		for _, c := range clients {
			_, stale := c.stale[topic]
			switch {
			case stale && from.patch != nil && !c.Delta && now.Sub(c.wholeAt[topic]) < wholeInterval:
				// Still owed, and stays marked until its turn.
			case stale || all:
				whole = append(whole, c)
			case len(keys) == 0:
			case c.Delta:
				patch = append(patch, c)
			case now.Sub(c.wholeAt[topic]) >= wholeInterval:
				whole = append(whole, c)
			default:
				c.stale[topic] = struct{}{}
			}
		}
		h.mu.Unlock()

		if len(whole) > 0 {
			if payload, ok := from.whole(); ok {
				h.send(whole, topic, topic, payload, now)
			} else {
				h.mu.Lock()
				for _, c := range whole {
					delete(c.stale, topic)
				}
				h.mu.Unlock()
			}
		}
		if len(patch) > 0 && from.patch != nil {
			if payload, ok := from.patch(keys); ok {
				h.send(patch, topic, topic+"_patch", payload, now)
			}
		}
	}
}

func (h *Hub) send(clients []*Client, topic, kind string, payload interface{}, now time.Time) {
	data, err := json.Marshal(message{Type: kind, Data: payload, TS: now.UnixMilli(), AV: h.version()})
	if err != nil {
		klog.ErrorS(err, "failed to encode websocket payload", "topic", kind)
		return
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	for _, client := range clients {
		if _, open := h.clients[client]; !open {
			continue // left since the list was taken, and its channel is closed
		}
		select {
		case client.sendCh <- data:
			h.sent++
			client.sent++
			if kind == topic {
				delete(client.stale, topic)
				client.wholeAt[topic] = now
			}
		default:
			// A client that cannot keep up loses this frame rather than
			// stalling the mixer, and is owed the whole topic instead.
			h.dropped++
			client.dropped++
			client.stale[topic] = struct{}{}
			klog.V(4).Infof("dropping %s frame for a slow websocket client", kind)
		}
	}
}

func (h *Hub) version() string {
	if h.Version == nil {
		return ""
	}
	return h.Version()
}

func (h *Hub) add(client *Client) {
	h.mu.Lock()
	h.clients[client] = struct{}{}
	h.mu.Unlock()
}

func (h *Hub) remove(client *Client) {
	h.mu.Lock()
	if _, ok := h.clients[client]; ok {
		delete(h.clients, client)
		close(client.sendCh)
	}
	h.mu.Unlock()
}

// joined numbers the clients in the order they came.
var joined atomic.Uint64

// newClient owes its client every topic, so the next tick sends a freshly
// loaded page the full state without waiting for a device to change.
//
// Controls has to be among them. It was once left out for its size, and every
// panel built on the mirror stayed blank on a desk nobody was touching, which
// reads exactly like "this desk has no such control".
func newClient(h *Hub, o Options) *Client {
	c := &Client{
		Options: o, sendCh: make(chan []byte, 16), hub: h, since: time.Now(), order: joined.Add(1),
		stale: map[string]struct{}{}, wholeAt: map[string]time.Time{},
	}
	for _, topic := range h.topics {
		c.stale[topic.name] = struct{}{}
	}
	return c
}

// Join adds a client that has no socket: its frames wait in Frames.
func (h *Hub) Join(o Options) *Client {
	c := newClient(h, o)
	h.add(c)
	return c
}

// Frames are the messages waiting for this client.
func (c *Client) Frames() <-chan []byte { return c.sendCh }

// Leave ends a client that Join added.
func (c *Client) Leave() { c.hub.remove(c) }

// ServeWS upgrades the connection and hands it to the hub.
func ServeWS(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	conn, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		klog.V(2).ErrorS(err, "websocket upgrade failed")
		return
	}
	asked := r.URL.Query()
	client := newClient(Default, Options{Delta: asked.Get("delta") == "1", Monitors: asked.Get("monitors") == "1"})
	client.conn, client.agent, client.addr = conn, r.UserAgent(), r.RemoteAddr
	Default.add(client)
	klog.V(2).Infof("websocket client connected (%d total)", Default.Clients())

	go client.writeLoop()
	client.readLoop()
}

const (
	wsWriteWait  = 10 * time.Second
	wsPongWait   = 60 * time.Second
	wsPingPeriod = 25 * time.Second
)

// flushFeed sends a feed to the clients that want it. Those that are to get the same
// get one frame.
func (h *Hub) flushFeed(clients []*Client, f Feed, now time.Time) {
	type group struct {
		shown   Shown
		clients []*Client
	}
	var groups []*group
	h.mu.Lock()
	for _, c := range clients {
		if !f.Wants(c.Options, c.shown) {
			continue
		}
		at := slices.IndexFunc(groups, func(g *group) bool { return !f.PerPage || reflect.DeepEqual(g.shown, c.shown) })
		if at < 0 {
			at, groups = len(groups), append(groups, &group{shown: c.shown})
		}
		groups[at].clients = append(groups[at].clients, c)
	}
	h.mu.Unlock()
	for _, g := range groups {
		if data := f.Data(g.shown); data != nil || !f.Always {
			h.send(g.clients, f.Name, f.Name, data, now)
		}
	}
}

// maxAsked is how much of one kind a page may ask to have measured.
const maxAsked = 64

// Show keeps what a page is showing. It counts until the page says otherwise or its
// connection ends.
func (c *Client) Show(r Shown) {
	r.Cells = r.Each(func(list []string) []string {
		list = slices.DeleteFunc(list, func(cell string) bool { return !measure.IsCell(cell) })
		return list[:min(len(list), maxAsked)]
	})
	c.hub.mu.Lock()
	c.shown = r
	c.hub.mu.Unlock()
}

// Asked is what all pages show together, the page that came first first.
func (h *Hub) Asked() Shown {
	h.mu.Lock()
	defer h.mu.Unlock()
	clients := slices.SortedFunc(maps.Keys(h.clients), func(a, b *Client) int { return cmp.Compare(a.order, b.order) })
	var all Shown
	for _, c := range clients {
		all.RMS = all.RMS || c.shown.RMS
		all.Pre = all.Pre || c.shown.Pre
		all.Bands = measure.AddUpTo(math.MaxInt, all.Bands, c.shown.Bands)
		all.Fine = measure.AddUpTo(math.MaxInt, all.Fine, c.shown.Fine)
		all.Loud = measure.AddUpTo(math.MaxInt, all.Loud, c.shown.Loud)
		all.Phase = measure.AddUpTo(math.MaxInt, all.Phase, c.shown.Phase)
		all.Sides = measure.AddUpTo(math.MaxInt, all.Sides, c.shown.Sides)
	}
	return all
}

// readLoop drains incoming frames. The console never sends commands over the
// socket (writes go through the authenticated REST endpoints). The one thing it
// says is which of the feeds above it is showing. Beyond that the loop notices
// disconnects and keeps pong deadlines moving.
func (c *Client) readLoop() {
	defer c.hub.remove(c)
	c.conn.SetReadLimit(4096)
	_ = c.conn.SetReadDeadline(time.Now().Add(wsPongWait))
	c.conn.SetPongHandler(func(string) error {
		return c.conn.SetReadDeadline(time.Now().Add(wsPongWait))
	})
	for {
		_, data, err := c.conn.ReadMessage()
		if err != nil {
			return
		}
		var said struct {
			Shown *Shown `json:"shown"`
		}
		if json.Unmarshal(data, &said) == nil && said.Shown != nil {
			c.Show(*said.Shown)
		}
	}
}

func (c *Client) writeLoop() {
	ticker := time.NewTicker(wsPingPeriod)
	defer func() {
		ticker.Stop()
		_ = c.conn.Close()
	}()
	for {
		select {
		case data, ok := <-c.sendCh:
			_ = c.conn.SetWriteDeadline(time.Now().Add(wsWriteWait))
			if !ok {
				_ = c.conn.WriteMessage(websocket.CloseMessage, []byte{})
				return
			}
			// The opening mirror shrinks a great deal. A meter frame is a few
			// hundred bytes and would only gain latency.
			c.conn.EnableWriteCompression(len(data) > 16<<10)
			if err := c.conn.WriteMessage(websocket.TextMessage, data); err != nil {
				return
			}
		case <-ticker.C:
			_ = c.conn.SetWriteDeadline(time.Now().Add(wsWriteWait))
			if err := c.conn.WriteMessage(websocket.PingMessage, nil); err != nil {
				return
			}
		}
	}
}
