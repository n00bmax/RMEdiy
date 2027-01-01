package signalrgb

import (
	"bytes"
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/julienschmidt/httprouter"
	"github.com/n00bmax/RMEdiy/internal/auth"
	"github.com/n00bmax/RMEdiy/internal/config"
	"github.com/n00bmax/RMEdiy/internal/httpjson"
)

// SignalRGB has two local interfaces. The documented one (docs.signalrgb.com,
// "SignalRGB API") has the effect, the brightness and the layouts. The places of the
// devices are only in its MCP server, which listens on this computer and which its
// documentation does not mention, so everything read from there may be absent.
const (
	apiPort = 16038
	mcpPort = 16037
	// The device our plugin announces. Another one is moved only when it is named.
	ourDevice = "RMEdiyADI2"
	// Our effect, by SignalRGB's id for a file in the Effects folder.
	ourEffect = "RMEdiy Meters.html"
)

// Box is a device's place on SignalRGB's canvas, in its pixels from the top left.
type Box struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
	W float64 `json:"w"`
	H float64 `json:"h"`
}

// Device is one device as SignalRGB lists it.
type Device struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Type     string `json:"type"`
	Enabled  bool   `json:"enabled"`
	Parts    bool   `json:"parts"`             // a controller whose fans and strips are not known
	Of       string `json:"of,omitempty"`      // the device it is a part of
	NoSize   bool   `json:"no_size,omitempty"` // only its top left corner is known
	Ours     bool   `json:"ours"`
	Placed   bool   `json:"placed"`
	Box      *Box   `json:"box,omitempty"`
	Rotation int    `json:"rotation"`
	// Lights is where its lights are, as shares of the box, where that is known.
	Lights [][2]float64 `json:"lights,omitempty"`
	// Movable: SignalRGB accepts a new place for it.
	Movable     bool `json:"movable,omitempty"`
	leds, scale [2]float64
}

// Effect is one installed effect.
type Effect struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// State is everything the console shows of SignalRGB.
type State struct {
	Running    bool     `json:"running"`
	Note       string   `json:"note,omitempty"`
	Enabled    bool     `json:"enabled"`
	Brightness int      `json:"brightness"`
	Effect     Effect   `json:"effect"`
	Effects    []Effect `json:"effects"`
	OurEffect  string   `json:"our_effect,omitempty"`
	// EffectUnread: it is installed, but SignalRGB needs a restart to read it.
	EffectUnread bool `json:"effect_unread,omitempty"`
	// Look is our effect's settings, while it runs.
	Look    []Setting  `json:"look,omitempty"`
	Layout  string     `json:"layout,omitempty"`
	Layouts []string   `json:"layouts"`
	Canvas  [2]float64 `json:"canvas"`
	Devices []Device   `json:"devices"`
	// Unplaced is how many fans and strips have no place in the layout.
	Unplaced int `json:"unplaced,omitempty"`
	// CanMove says that our own device can be moved from here.
	CanMove  bool   `json:"can_move"`
	MoveNote string `json:"move_note,omitempty"`
}

type app struct {
	api, mcp string
	client   *http.Client
	saved    func(layout string) saved // nil: SignalRGB is on another computer

	mu        sync.Mutex
	state     State
	at        time.Time
	effects   []Effect
	effectsAt time.Time
	unread    bool
	lights    map[string]int // how many lights a device has, by its id
}

var errUnknown = errors.New("SignalRGB does not have it")

var theApp = sync.OnceValue(func() *app {
	c := config.Current().Sync.RGB.SignalRGB
	host, port := c.Host, c.Port
	if host == "" {
		host = "127.0.0.1"
	}
	if port == 0 {
		port = apiPort
	}
	a := newApp("http://"+net.JoinHostPort(host, strconv.Itoa(port)), "http://"+net.JoinHostPort(host, strconv.Itoa(mcpPort)))
	if ip := net.ParseIP(host); host == "localhost" || ip != nil && ip.IsLoopback() {
		a.saved = readSaved
	}
	return a
})

func newApp(api, mcp string) *app {
	return &app{api: api + "/api/v1", mcp: mcp + "/mcp", client: &http.Client{Timeout: 3 * time.Second}}
}

func (a *app) send(method, address string, body, into interface{}) error {
	var payload io.Reader
	if body != nil {
		data, err := json.Marshal(body)
		if err != nil {
			return err
		}
		payload = bytes.NewReader(data)
	}
	req, err := http.NewRequest(method, address, payload)
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")
	res, err := a.client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	data, err := io.ReadAll(io.LimitReader(res.Body, 4<<20))
	if err != nil {
		return err
	}
	switch {
	case res.StatusCode == http.StatusForbidden:
		return errors.New("SignalRGB refused: its local API needs a signed-in Pro account")
	case res.StatusCode == http.StatusNotFound:
		return errUnknown
	case res.StatusCode >= 300:
		return fmt.Errorf("SignalRGB answered %s", res.Status)
	}
	if into == nil {
		return nil
	}
	return json.Unmarshal(data, into)
}

// tool calls one tool of SignalRGB's MCP server and returns its lines of text.
func (a *app) tool(name string, args map[string]interface{}) ([]string, error) {
	if args == nil {
		args = map[string]interface{}{}
	}
	var out struct {
		Result struct {
			IsError bool `json:"isError"`
			Content []struct {
				Text string `json:"text"`
			} `json:"content"`
		} `json:"result"`
		Error *struct {
			Message string `json:"message"`
		} `json:"error"`
	}
	err := a.send(http.MethodPost, a.mcp, map[string]interface{}{"jsonrpc": "2.0", "id": 1, "method": "tools/call",
		"params": map[string]interface{}{"name": name, "arguments": args}}, &out)
	if err != nil {
		return nil, err
	}
	if out.Error != nil {
		return nil, errors.New(out.Error.Message)
	}
	lines := make([]string, 0, len(out.Result.Content))
	for _, c := range out.Result.Content {
		lines = append(lines, c.Text)
	}
	if out.Result.IsError {
		return nil, fmt.Errorf("SignalRGB could not do %s", name)
	}
	return lines, nil
}

var (
	deviceRE = regexp.MustCompile(`^uid:(.*?), name:(.*), type:([^,]*), enabled:(true|false)(?:.*, components: (yes|no))?`)
	placeRE  = regexp.MustCompile(`position: \[(-?[\d.]+), (-?[\d.]+)\], rotation: (-?\d+), size: \[([\d.]+), ([\d.]+)\], scale: \[([\d.]+), ([\d.]+)\], visible canvas size: \[([\d.]+), ([\d.]+)\]`)
	ledsRE   = regexp.MustCompile(`led_count: (\d+)`)
)

func parseDevice(line string) (Device, bool) {
	m := deviceRE.FindStringSubmatch(line)
	if m == nil {
		return Device{}, false
	}
	return Device{ID: m[1], Name: strings.TrimSpace(m[2]), Type: m[3], Enabled: m[4] == "true", Parts: m[5] == "yes", Ours: m[1] == ourDevice}, true
}

// place reads where a device is. A device takes its size in lights times its scale.
func (d *Device) place(line string) (canvas [2]float64, ok bool) {
	m := placeRE.FindStringSubmatch(line)
	if m == nil {
		return canvas, false
	}
	n := make([]float64, len(m))
	for i := 1; i < len(m); i++ {
		n[i], _ = strconv.ParseFloat(m[i], 64)
	}
	d.leds, d.scale = [2]float64{n[4], n[5]}, [2]float64{n[6], n[7]}
	d.Rotation = int(n[3])
	d.Box = &Box{X: n[1], Y: n[2], W: n[4] * n[6], H: n[5] * n[7]}
	// One light at the scale of 40 is how SignalRGB lists a controller without lights
	// of its own, so nothing stands there.
	d.Placed = !(n[4] == 1 && n[5] == 1 && n[6] == 40 && n[7] == 40)
	return [2]float64{n[8], n[9]}, true
}

func (a *app) where(d *Device) ([2]float64, bool) {
	lines, err := a.tool("device_position", map[string]interface{}{"name": d.ID})
	if err != nil || len(lines) == 0 {
		return [2]float64{}, false
	}
	return d.place(lines[0])
}

type apiItem struct {
	ID         string `json:"id"`
	Attributes struct {
		Name       string `json:"name"`
		Enabled    bool   `json:"enabled"`
		Brightness int    `json:"global_brightness"`
	} `json:"attributes"`
}

// read returns what SignalRGB says now. Several pages share one answer, and the list of
// effects is asked for once a minute, because SignalRGB asks not to fetch it often.
func (a *app) read() State {
	a.mu.Lock()
	defer a.mu.Unlock()
	if time.Since(a.at) < 1500*time.Millisecond {
		return a.state
	}
	s := State{Canvas: [2]float64{320, 200}, Effects: []Effect{}, Layouts: []string{}, Devices: []Device{}}
	defer func() { a.state, a.at = s, time.Now() }()
	var now struct {
		Data apiItem `json:"data"`
	}
	if err := a.send(http.MethodGet, a.api+"/lighting", nil, &now); err != nil {
		s.Note = "SignalRGB is not running on this computer, or its local API is off."
		if strings.Contains(err.Error(), "Pro account") {
			s.Note = err.Error()
		}
		return s
	}
	s.Running = true
	s.Enabled, s.Brightness = now.Data.Attributes.Enabled, now.Data.Attributes.Brightness
	s.Effect = Effect{now.Data.ID, strings.TrimSuffix(now.Data.Attributes.Name, ".html")}

	var wait sync.WaitGroup
	wait.Add(3)
	go func() { defer wait.Done(); a.readLook(&s) }()
	go func() { defer wait.Done(); a.readLists(&s) }()
	go func() { defer wait.Done(); a.readDevices(&s) }()
	wait.Wait()
	if a.saved != nil {
		s.addParts(a.saved(s.Layout))
	}
	return s
}

func (a *app) readLists(s *State) {
	type list struct {
		Data struct {
			Items   []apiItem `json:"items"`
			Current apiItem   `json:"current_layout"`
		} `json:"data"`
	}
	if time.Since(a.effectsAt) > time.Minute {
		var got list
		if a.send(http.MethodGet, a.api+"/lighting/effects", nil, &got) == nil {
			a.effects, a.effectsAt, a.unread = nil, time.Now(), false
			for _, e := range got.Data.Items {
				// Shown by its file's name, it was not read, and cannot be run.
				a.unread = a.unread || e.ID == ourEffect && e.Attributes.Name == e.ID
				a.effects = append(a.effects, Effect{e.ID, strings.TrimSuffix(e.Attributes.Name, ".html")})
			}
		}
	}
	s.Effects = append(s.Effects, a.effects...)
	for _, e := range a.effects {
		if e.ID == ourEffect {
			s.OurEffect = e.ID
			s.EffectUnread = a.unread
		}
	}
	var layouts, current list
	if a.send(http.MethodGet, a.api+"/scenes/layouts", nil, &layouts) == nil {
		for _, l := range layouts.Data.Items {
			s.Layouts = append(s.Layouts, l.ID)
		}
	}
	if a.send(http.MethodGet, a.api+"/scenes/current_layout", nil, &current) == nil {
		s.Layout = current.Data.Current.ID
	}
}

func (a *app) readDevices(s *State) {
	lines, err := a.tool("read_devices", nil)
	if err != nil {
		s.MoveNote = "This SignalRGB does not report where its devices are."
		return
	}
	s.MoveNote = "SignalRGB does not list our device. Install the plugin in Setup under Integrations."
	for _, line := range lines {
		d, ok := parseDevice(line)
		if !ok {
			continue
		}
		if canvas, ok := a.where(&d); ok {
			s.Canvas = canvas
		}
		if !d.Ours && d.Placed {
			count := a.countLights(d.ID)
			d.Lights = d.fullGrid(count)
			d.Placed = count > 0 || !d.Parts // a controller is only as good as what is on it
		}
		if d.Ours {
			s.CanMove, s.MoveNote = a.movable(d)
		}
		d.Movable = d.Placed && (!d.Ours || s.CanMove)
		s.Devices = append(s.Devices, d)
	}
}

// countLights asks once how many lights a device has.
func (a *app) countLights(id string) int {
	if n, ok := a.lights[id]; ok {
		return n
	}
	lines, err := a.tool("device_settings", map[string]interface{}{"name": id})
	if err != nil {
		return 0
	}
	n := 0
	if m := ledsRE.FindStringSubmatch(strings.Join(lines, "\n")); m != nil {
		n, _ = strconv.Atoi(m[1])
	}
	if a.lights == nil {
		a.lights = map[string]int{}
	}
	a.lights[id] = n
	return n
}

// fullGrid is where the lights of a device are when it has one in every place of its
// grid, as memory has. Of others, such as a keyboard, only the number is reported.
func (d *Device) fullGrid(count int) (out [][2]float64) {
	w, h := int(d.leds[0]), int(d.leds[1])
	if count == 0 || w*h != count {
		return nil
	}
	for i := range count {
		out = append(out, [2]float64{(float64(i%w) + 0.5) / float64(w), (float64(i/w) + 0.5) / float64(h)})
	}
	return out
}

// movable: until version 2.1 the plugin had its lights in a part of the device, and
// SignalRGB moves only whole devices. The device itself then has no lights.
func (a *app) movable(d Device) (bool, string) {
	lines, err := a.tool("device_settings", map[string]interface{}{"name": d.ID})
	if err != nil || d.Box == nil {
		return false, "SignalRGB does not report where our device is."
	}
	if m := ledsRE.FindStringSubmatch(strings.Join(lines, "\n")); m == nil || m[1] == "0" {
		return false, "An older plugin is running. Update it in Setup under Integrations, and it can be moved here."
	}
	return true, ""
}

// move puts a device somewhere else, ours when none is named. It stays on the canvas,
// because what is outside of it has no colour. SignalRGB moves whole devices only: of a
// fan or a strip it says that there is no such device.
func (a *app) move(id string, to Box) error {
	d := Device{ID: cmp.Or(id, ourDevice)}
	if d.ID != ourDevice {
		known := a.read().Devices
		i := slices.IndexFunc(known, func(k Device) bool { return k.ID == d.ID })
		if i < 0 || !known[i].Movable {
			return errors.New("SignalRGB does not let this one be moved from outside")
		}
	}
	canvas, ok := a.where(&d)
	if !ok || d.leds[0] == 0 || d.leds[1] == 0 {
		return errors.New("SignalRGB does not report where this device is")
	}
	was, scale := *d.Box, d.scale
	to = onCanvas(to, canvas, was)
	if to.W != was.W {
		scale[0] = to.W / d.leds[0]
	}
	if to.H != was.H {
		scale[1] = to.H / d.leds[1]
	}
	_, err := a.tool("device_writeposition", map[string]interface{}{"name": d.ID, "rotation": d.Rotation,
		"x": int(to.X), "y": int(to.Y), "x-scale": scale[0], "y-scale": scale[1]})
	a.forget()
	return err
}

// onCanvas keeps a size that was not changed, to the last digit and however small.
func onCanvas(b Box, canvas [2]float64, was Box) Box {
	size := func(to, was, most float64) float64 {
		if math.Abs(to-was) < 0.5 {
			return was
		}
		return math.Round(math.Min(math.Max(to, 8), most))
	}
	b.W, b.H = size(b.W, was.W, canvas[0]), size(b.H, was.H, canvas[1])
	b.X = math.Round(math.Max(math.Min(b.X, canvas[0]-b.W), 0))
	b.Y = math.Round(math.Max(math.Min(b.Y, canvas[1]-b.H), 0))
	return b
}

func (a *app) forget() {
	a.mu.Lock()
	a.at = time.Time{}
	a.mu.Unlock()
}

// change is what the console may ask for. What is left out stays as it is.
type change struct {
	Enabled    *bool   `json:"enabled"`
	Brightness *int    `json:"brightness"`
	Effect     *string `json:"effect"`
	Layout     *string `json:"layout"`
	// Look changes our effect's own settings.
	Look map[string]interface{} `json:"look"`
}

func (a *app) set(c change) error {
	if c.Brightness != nil && (*c.Brightness < 0 || *c.Brightness > 100) {
		return errors.New("brightness must be from 0 to 100")
	}
	defer a.forget()
	type step struct {
		method, path string
		body         interface{}
	}
	var steps []step
	if c.Enabled != nil {
		steps = append(steps, step{http.MethodPatch, "/lighting/enabled", map[string]bool{"enabled": *c.Enabled}})
	}
	if c.Brightness != nil {
		steps = append(steps, step{http.MethodPatch, "/lighting/global_brightness", map[string]int{"global_brightness": *c.Brightness}})
	}
	if c.Layout != nil {
		steps = append(steps, step{http.MethodPatch, "/scenes/current_layout", map[string]string{"layout": *c.Layout}})
	}
	if c.Effect != nil {
		steps = append(steps, step{http.MethodPost, "/lighting/effects/" + url.PathEscape(*c.Effect) + "/apply", nil})
	}
	if len(steps) == 0 && len(c.Look) == 0 {
		return errors.New("give one of enabled, brightness, effect, layout or look")
	}
	if len(c.Look) > 0 {
		if err := checkLook(a.read().Look, c.Look); err != nil {
			return err
		}
	}
	for _, s := range steps {
		if err := a.send(s.method, a.api+s.path, s.body, nil); err != nil {
			return err
		}
	}
	if len(c.Look) > 0 {
		_, err := a.tool("effect_setproperties", c.Look)
		return err
	}
	return nil
}

// APIState says what SignalRGB is doing and where its devices are.
func APIState(w http.ResponseWriter, _ *http.Request, _ httprouter.Params) {
	httpjson.Write(w, http.StatusOK, theApp().read())
}

func answer(w http.ResponseWriter, err error) {
	if err != nil {
		httpjson.Error(w, http.StatusBadGateway, err.Error())
		return
	}
	httpjson.Write(w, http.StatusOK, theApp().read())
}

func decode(w http.ResponseWriter, r *http.Request, into interface{}) bool {
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(into); err != nil {
		httpjson.Error(w, http.StatusBadRequest, "body must be JSON: "+err.Error())
		return false
	}
	return true
}

// APISet changes the effect, the layout, the brightness, or turns the lighting on and off.
func APISet(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	if !auth.RequireWrite(w, r) {
		return
	}
	var c change
	if decode(w, r, &c) {
		answer(w, theApp().set(c))
	}
}

// APIMove moves a device on SignalRGB's canvas, ours when it names none.
func APIMove(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	if !auth.RequireWrite(w, r) {
		return
	}
	var to struct {
		ID string `json:"id"`
		Box
	}
	if decode(w, r, &to) {
		answer(w, theApp().move(to.ID, to.Box))
	}
}
