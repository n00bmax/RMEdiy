package main

import (
	"encoding/json"
	"net/http"
	"reflect"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gorilla/websocket"
	"github.com/julienschmidt/httprouter"
	"github.com/n00bmax/RMEdiy/internal/config"
	"k8s.io/klog/v2"
)

// Hub fans RMEdiy state out to websocket clients. Meters arrive from TotalMix
// far faster than any browser needs to repaint, so meter frames are coalesced
// into a snapshot and flushed on a ticker instead of being forwarded one by
// one. Everything else (channel changes, ADI parameters, connection state) is
// marked dirty and flushed on the same tick, which keeps a single client to
// roughly 20 messages a second regardless of how busy the mixer is.
type Hub struct {
	mu      sync.Mutex
	clients map[*hubClient]struct{}

	dirty map[string]struct{}
	// Which entries of a keyed topic changed since the last tick. See
	// InvalidateKey.
	changed  map[string]map[string]struct{}
	interval time.Duration
	now      chan struct{} // FlushNow
	stopCh   chan struct{}
	once     sync.Once

	// A dropped frame was only a V(4) log line, which means in practice it
	// was invisible: "the meters feel laggy" could not be told apart from
	// "the hub is throwing this page's frames away". Counted so it can be
	// read off /api/console/stats instead of argued about.
	sent    uint64
	dropped uint64
}

// HubClientInfo identifies one open socket.
type HubClientInfo struct {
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

// HubStats is what the hub will admit to.
type HubStats struct {
	Clients int             `json:"clients"`
	Sent    uint64          `json:"frames_sent"`
	Dropped uint64          `json:"frames_dropped"`
	Browser int             `json:"browser_clients"`
	Settled int             `json:"-"` // browsers connected long enough to have reported
	Detail  []HubClientInfo `json:"client_detail,omitempty"`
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
func (h *Hub) Stats() HubStats {
	h.mu.Lock()
	defer h.mu.Unlock()
	out := HubStats{Clients: len(h.clients), Sent: h.sent, Dropped: h.dropped}
	now := time.Now()
	for c := range h.clients {
		browser := looksLikeABrowser(c.agent)
		if browser {
			out.Browser++
			if now.Sub(c.since) > 10*time.Second {
				out.Settled++
			}
		}
		out.Detail = append(out.Detail, HubClientInfo{
			Agent: c.agent, Addr: c.addr, Browser: browser,
			AgeSec: int(now.Sub(c.since).Seconds()),
			Sent:   c.sent, Dropped: c.dropped,
		})
	}
	return out
}

type hubClient struct {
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
	delta    bool
	monitors bool // Overview also needs the main pair of secondary desks.
	// What this page shows of the feeds that only go to pages that show them.
	shown shownRequest
	// Topics this client needs in full: all of them when it connects, and
	// any whose frame it was too slow to take. Without the second half a
	// dropped patch would leave a page wrong until something moved again.
	stale map[string]struct{}
	// When a keyed topic last went out whole, for clients without delta.
	wholeAt map[string]time.Time
}

type hubMessage struct {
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

var hub = NewHub(50 * time.Millisecond)

var hubUpgrader = websocket.Upgrader{
	ReadBufferSize:  1024,
	WriteBufferSize: 8192,
	// Only used for large frames; see writeLoop.
	EnableCompression: true,
	// The console is served from the same origin as the API, but Home
	// Assistant and other local clients connect cross-origin. This server is
	// meant for a trusted LAN and write operations are gated on the API key,
	// so any origin may read the stream.
	CheckOrigin: func(r *http.Request) bool {
		return !config.Current().Auth.RequireAuthForReads || sameOrigin(r)
	},
}

const (
	topicMeters   = "meters"
	topicChannels = "channels"
	topicSends    = "sends"
	topicControls = "controls"
	topicADI      = "adi"
	topicStatus   = "status"
	// The converters on the MADI ports: their settings, not their levels.
	topicMADI = "madi"
	// TotalMix's own held peaks, from a second remote slot with Peak Hold
	// on. Empty when that slot is not configured or has gone quiet.
	topicHolds = "holds"
	// The speaker sets, sent when one is chosen, dimmed or edited.
	topicSpeakers = "speakers"
	// These two go only to the pages that show them, so not in topicOrder:
	// TotalMix's own RMS and the peak beside it, and what was measured in the audio.
	topicRMS = "rms"
	// The same from before the channel's effects.
	topicPre   = "pre"
	topicAudio = "audio"
)

// topicOrder is the order topics go out in. Meters lead because they are the
// only ones where a few milliseconds show.
var topicOrder = []string{
	topicMeters, topicHolds, topicStatus, topicMADI, topicChannels, topicSends, topicControls, topicADI, topicSpeakers,
}

// Keyed topics are too big to send whole on every change. On a UFX+ the
// control mirror is 3.5 MB of JSON, and sending it for each step of a fader
// drag cost 68 MB/s and 18 ms of parsing a frame, with meters queued behind.
var keyedTopics = map[string]bool{topicControls: true, topicSends: true}

// wholeInterval is how often a client that did not ask for patches is sent a
// keyed topic. It gets everything, just not twenty times a second.
const wholeInterval = 2 * time.Second

func NewHub(interval time.Duration) *Hub {
	if interval <= 0 {
		interval = 50 * time.Millisecond
	}
	return &Hub{
		clients:  map[*hubClient]struct{}{},
		dirty:    map[string]struct{}{},
		changed:  map[string]map[string]struct{}{},
		interval: interval,
		stopCh:   make(chan struct{}),
		now:      make(chan struct{}, 1),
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
		go h.watchADI()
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
			h.flush(time.Now())
		case <-h.now:
			h.flush(time.Now())
			ticker.Reset(h.interval)
		}
	}
}

// flush sends every client what it is owed. Only this goroutine enqueues, so
// a patch can never overtake the full snapshot it applies to.
func (h *Hub) flush(now time.Time) {
	h.mu.Lock()
	dirty, changed := h.dirty, h.changed
	h.dirty = map[string]struct{}{}
	h.changed = map[string]map[string]struct{}{}
	clients := make([]*hubClient, 0, len(h.clients))
	for c := range h.clients {
		clients = append(clients, c)
	}
	h.mu.Unlock()

	var monitors []*hubClient
	for _, c := range clients {
		if c.monitors {
			monitors = append(monitors, c)
		}
	}
	if len(monitors) > 0 {
		if desks := TotalMixServices(); len(desks) > 1 {
			pairs := make(map[string]monitorPair, len(desks)-1)
			for _, desk := range desks[1:] {
				pairs[desk.cfg.ID] = desk.monitorPair()
			}
			h.send(monitors, "monitors", "monitors", pairs, now)
		}
	}

	h.flushShown(clients, dirty, topicRMS, now, func(s shownRequest) bool { return s.RMS },
		func(shownRequest) interface{} { return totalMix.rmsSnapshot() })
	h.flushShown(clients, dirty, topicPre, now, func(s shownRequest) bool { return s.Pre },
		func(shownRequest) interface{} { return totalMix.preSnapshot() })
	h.flushShown(clients, dirty, topicAudio, now, func(s shownRequest) bool { return s.Any() },
		func(r shownRequest) interface{} { return audioMeter.Frame().only(r) })

	for _, topic := range topicOrder {
		_, all := dirty[topic]
		keys := changed[topic]
		var whole, patch []*hubClient

		h.mu.Lock()
		for _, c := range clients {
			_, stale := c.stale[topic]
			switch {
			case stale && keyedTopics[topic] && !c.delta && now.Sub(c.wholeAt[topic]) < wholeInterval:
				// Still owed, and stays marked until its turn.
			case stale || all:
				whole = append(whole, c)
			case len(keys) == 0:
			case c.delta:
				patch = append(patch, c)
			case now.Sub(c.wholeAt[topic]) >= wholeInterval:
				whole = append(whole, c)
			default:
				c.stale[topic] = struct{}{}
			}
		}
		h.mu.Unlock()

		if len(whole) > 0 {
			if payload, ok := h.snapshot(topic); ok {
				h.send(whole, topic, topic, payload, now)
			} else {
				h.mu.Lock()
				for _, c := range whole {
					delete(c.stale, topic)
				}
				h.mu.Unlock()
			}
		}
		if len(patch) > 0 {
			if payload, ok := h.patch(topic, keys); ok {
				h.send(patch, topic, topic+"_patch", payload, now)
			}
		}
	}
}

// watchADI bridges the existing SysEx status broker onto the websocket.
func (h *Hub) watchADI() {
	updates := StatusBroker.Subscribe()
	defer StatusBroker.Unsubscribe(updates)
	for {
		select {
		case <-h.stopCh:
			return
		case <-updates:
			h.Invalidate(topicADI)
		}
	}
}

func (h *Hub) snapshot(topic string) (interface{}, bool) {
	switch topic {
	case topicMeters:
		if totalMix == nil {
			return nil, false
		}
		// A converter's meters go out in the same frame as TotalMix's, keyed
		// the same way, because a meter is a key and a number wherever it
		// came from. Every element that can draw a TotalMix channel can then
		// draw an ADI-8 QS input with no new code on either side - which is
		// the whole reason the walls take a list of keys rather than a list
		// of TotalMix channels.
		return meterSnapshot(totalMix), true
	case topicHolds:
		if totalMix == nil || totalMix.cfg.HoldListenPort <= 0 {
			return nil, false
		}
		return totalMix.Holds(), true
	case topicChannels:
		if totalMix == nil {
			return nil, false
		}
		return totalMix.Channels(), true
	case topicSends:
		if totalMix == nil {
			return nil, false
		}
		return totalMix.Sends(), true
	case topicControls:
		if totalMix == nil {
			return nil, false
		}
		return totalMix.Controls(""), true
	case topicADI:
		return statusSnapshot(), true
	case topicStatus:
		return apiStatusPayload(), true
	case topicMADI:
		return LastMADIScan(), true
	case topicSpeakers:
		if totalMix == nil || !totalMix.Enabled() {
			return nil, false
		}
		view, err := totalMix.speakerView()
		return view, err == nil
	default:
		return nil, false
	}
}

// patch is the changed entries of a keyed topic, in the same shape as the
// whole topic.
func (h *Hub) patch(topic string, keys map[string]struct{}) (interface{}, bool) {
	if totalMix == nil {
		return nil, false
	}
	switch topic {
	case topicControls:
		return totalMix.controlsFor(keys), true
	case topicSends:
		return totalMix.sendsFor(keys), true
	default:
		return nil, false
	}
}

func (h *Hub) send(clients []*hubClient, topic, kind string, payload interface{}, now time.Time) {
	data, err := json.Marshal(hubMessage{Type: kind, Data: payload, TS: now.UnixMilli(), AV: AssetVersion()})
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

func (h *Hub) add(client *hubClient) {
	h.mu.Lock()
	h.clients[client] = struct{}{}
	h.mu.Unlock()
}

func (h *Hub) remove(client *hubClient) {
	h.mu.Lock()
	if _, ok := h.clients[client]; ok {
		delete(h.clients, client)
		close(client.sendCh)
	}
	h.mu.Unlock()
}

// hubClients numbers the clients in the order they came.
var hubClients atomic.Uint64

// newHubClient owes its client every topic, so the next tick sends a freshly
// loaded page the full state without waiting for a device to change.
//
// Controls has to be among them. It was once left out for its size, and every
// panel built on the mirror stayed blank on a desk nobody was touching, which
// reads exactly like "this desk has no such control".
func newHubClient(h *Hub, conn *websocket.Conn) *hubClient {
	c := &hubClient{
		conn: conn, sendCh: make(chan []byte, 16), hub: h, since: time.Now(), order: hubClients.Add(1),
		stale: map[string]struct{}{}, wholeAt: map[string]time.Time{},
	}
	for _, topic := range topicOrder {
		c.stale[topic] = struct{}{}
	}
	return c
}

// ServeWS upgrades the connection and hands it to the hub.
func ServeWS(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	conn, err := hubUpgrader.Upgrade(w, r, nil)
	if err != nil {
		klog.V(2).ErrorS(err, "websocket upgrade failed")
		return
	}
	client := newHubClient(hub, conn)
	client.delta = r.URL.Query().Get("delta") == "1"
	client.monitors = r.URL.Query().Get("monitors") == "1"
	client.agent, client.addr = r.UserAgent(), r.RemoteAddr
	hub.add(client)
	klog.V(2).Infof("websocket client connected (%d total)", hub.Clients())

	go client.writeLoop()
	client.readLoop()
}

const (
	wsWriteWait  = 10 * time.Second
	wsPongWait   = 60 * time.Second
	wsPingPeriod = 25 * time.Second
)

// flushShown sends a topic to the pages that show it, each what it asked for. Pages
// that show the same get one frame.
func (h *Hub) flushShown(clients []*hubClient, dirty map[string]struct{}, topic string, now time.Time, wants func(shownRequest) bool, data func(shownRequest) interface{}) {
	if _, changed := dirty[topic]; !changed {
		return
	}
	type group struct {
		shown   shownRequest
		clients []*hubClient
	}
	var groups []*group
	h.mu.Lock()
	for _, c := range clients {
		if !wants(c.shown) {
			continue
		}
		at := slices.IndexFunc(groups, func(g *group) bool { return topic != topicAudio || reflect.DeepEqual(g.shown, c.shown) })
		if at < 0 {
			at, groups = len(groups), append(groups, &group{shown: c.shown})
		}
		groups[at].clients = append(groups[at].clients, c)
	}
	h.mu.Unlock()
	for _, g := range groups {
		h.send(g.clients, topic, topic, data(g.shown), now)
	}
}

// readLoop drains incoming frames. The console never sends commands over the
// socket (writes go through the authenticated REST endpoints). The one thing it
// says is which of the feeds above it is showing. Beyond that the loop notices
// disconnects and keeps pong deadlines moving.
func (c *hubClient) readLoop() {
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
			Shown *shownRequest `json:"shown"`
		}
		if json.Unmarshal(data, &said) == nil && said.Shown != nil {
			c.hub.noteShown(c, *said.Shown)
		}
	}
}

func (c *hubClient) writeLoop() {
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
