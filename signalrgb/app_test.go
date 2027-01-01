package signalrgb

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
)

// fake answers as SignalRGB 2.5 did, with the texts taken from a running one.
type fake struct {
	sync.Mutex
	leds  string
	calls []string
}

func (f *fake) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	body, _ := io.ReadAll(r.Body)
	f.Lock()
	defer f.Unlock()
	if r.Method != http.MethodGet && r.URL.Path != "/mcp" {
		f.calls = append(f.calls, r.Method+" "+r.URL.EscapedPath()+" "+string(body))
	}
	switch r.URL.Path {
	case "/api/v1/lighting":
		io.WriteString(w, `{"data":{"attributes":{"enabled":true,"global_brightness":80,"name":"Screen Ambience"},"id":"Screen Ambience.html"}}`)
	case "/api/v1/lighting/effects":
		io.WriteString(w, `{"data":{"items":[{"attributes":{"name":"Aurora"},"id":"-M6"},{"attributes":{"name":"RMEdiy Meters.html"},"id":"RMEdiy Meters.html"}]}}`)
	case "/api/v1/scenes/layouts":
		io.WriteString(w, `{"data":{"items":[{"id":"first","type":"layout"}]}}`)
	case "/api/v1/scenes/current_layout":
		io.WriteString(w, `{"data":{"current_layout":{"id":"first","type":"layout"}}}`)
	case "/mcp":
		f.tool(w, body)
	}
}

func (f *fake) tool(w http.ResponseWriter, body []byte) {
	var in struct {
		Params struct {
			Name      string                 `json:"name"`
			Arguments map[string]interface{} `json:"arguments"`
		} `json:"params"`
	}
	_ = json.Unmarshal(body, &in)
	id, _ := in.Params.Arguments["name"].(string)
	var lines []string
	switch in.Params.Name {
	case "read_devices":
		lines = []string{"// canvas count: 1", "uid:1b1c:0c1c:B1, name:Corsair Commander, Core, type:Lighting Controller, enabled:true, conflicts: a.exe|b.exe, components: yes",
			"uid:1b1c:1b2d:11, name:Corsair K95 Platinum, type:Keyboard, enabled:true, conflicts: iCUE.exe, components: no",
			"uid:RMEdiyADI2, name:RMEdiy ADI-2, type:Other, enabled:true, conflicts: XPG-Prime.exe, components: no"}
	case "device_position":
		lines = []string{map[string]string{
			"1b1c:0c1c:B1": "device position: [130, 79], rotation: 0, size: [1, 1], scale: [40, 40], visible canvas size: [320, 200]",
			"1b1c:1b2d:11": "device position: [77, 154], rotation: 0, size: [24, 8], scale: [6.66667, 5.625], visible canvas size: [320, 200]",
			"RMEdiyADI2":   "device position: [32, 55], rotation: 0, size: [4, 4], scale: [12.75, 10.75], visible canvas size: [320, 200]",
		}[id]}
	case "device_settings":
		lines = []string{"name: RMEdiy ADI-2, led_count: " + f.leds}
	case "device_writeposition":
		f.calls = append(f.calls, "move "+string(body))
		lines = []string{"ok"}
	}
	var out struct {
		Result struct {
			Content []map[string]string `json:"content"`
		} `json:"result"`
	}
	for _, l := range lines {
		out.Result.Content = append(out.Result.Content, map[string]string{"text": l})
	}
	_ = json.NewEncoder(w).Encode(out)
}

func started(t *testing.T, leds string) (*fake, *app) {
	t.Helper()
	f := &fake{leds: leds}
	srv := httptest.NewServer(f)
	t.Cleanup(srv.Close)
	return f, newApp(srv.URL, srv.URL)
}

func TestTheStateHasTheDevicesWhereTheyStand(t *testing.T) {
	_, a := started(t, "16")
	s := a.read()
	if !s.Running || s.Brightness != 80 || s.Effect.Name != "Screen Ambience" || s.OurEffect != ourEffect || !s.EffectUnread || s.Layout != "first" || len(s.Effects) != 2 {
		t.Fatalf("state is %+v", s)
	}
	if len(s.Devices) != 3 || !s.CanMove {
		t.Fatalf("devices %+v, can move %v (%s)", s.Devices, s.CanMove, s.MoveNote)
	}
	if d := s.Devices[0]; d.Name != "Corsair Commander, Core" || !d.Parts || d.Placed {
		t.Errorf("a controller without lights of its own is drawn: %+v", d)
	}
	if d := s.Devices[1]; !d.Placed || d.Box.X != 77 || int(d.Box.W+0.5) != 160 || d.Box.H != 45 {
		t.Errorf("the keyboard stands at %+v", d.Box)
	}
	if d := s.Devices[2]; !d.Ours || d.Box.W != 51 || d.Box.H != 43 {
		t.Errorf("ours is %+v at %+v", d, d.Box)
	}
}

func TestAnOlderPluginCannotBeMoved(t *testing.T) {
	_, a := started(t, "0")
	if s := a.read(); s.CanMove || !strings.Contains(s.MoveNote, "Update") {
		t.Fatalf("can move %v, says %q", s.CanMove, s.MoveNote)
	}
}

func TestAMoveIsOursAndStaysOnTheCanvas(t *testing.T) {
	f, a := started(t, "16")
	if err := a.move(Box{X: 300, Y: -20, W: 80, H: 40}); err != nil {
		t.Fatal(err)
	}
	var in struct {
		Params struct {
			Arguments map[string]interface{} `json:"arguments"`
		} `json:"params"`
	}
	_ = json.Unmarshal([]byte(strings.TrimPrefix(f.calls[0], "move ")), &in)
	got := in.Params.Arguments
	if got["name"] != ourDevice || got["x"] != 240.0 || got["y"] != 0.0 || got["x-scale"] != 20.0 || got["y-scale"] != 10.0 {
		t.Fatalf("moved with %v", got)
	}
}

func TestAChangeIsSentAsDocumented(t *testing.T) {
	f, a := started(t, "16")
	off, half, effect := false, 50, "RMEdiy Meters.html"
	if err := a.set(change{Enabled: &off, Brightness: &half, Effect: &effect}); err != nil {
		t.Fatal(err)
	}
	want := []string{`PATCH /api/v1/lighting/enabled {"enabled":false}`, `PATCH /api/v1/lighting/global_brightness {"global_brightness":50}`,
		"POST /api/v1/lighting/effects/RMEdiy%20Meters.html/apply "}
	if strings.Join(f.calls, "\n") != strings.Join(want, "\n") {
		t.Fatalf("sent\n%s", strings.Join(f.calls, "\n"))
	}
	over := 101
	if a.set(change{Brightness: &over}) == nil || a.set(change{}) == nil || len(f.calls) != 3 {
		t.Error("a bad change was sent")
	}
}

func TestWithoutSignalRGBItSaysSo(t *testing.T) {
	srv := httptest.NewServer(http.NotFoundHandler())
	srv.Close()
	if s := newApp(srv.URL, srv.URL).read(); s.Running || s.Note == "" || s.Devices == nil || s.Effects == nil {
		t.Fatalf("state is %+v", s)
	}
}
