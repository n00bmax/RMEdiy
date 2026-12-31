package main

import (
	"bytes"
	"encoding/json"
	"github.com/n00bmax/RMEdiy/internal/testkit"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/n00bmax/RMEdiy/internal/adi"
	"github.com/n00bmax/RMEdiy/internal/config"
)

// mcpRig is a mixer with a few named channels, whose writes land on a socket
// the test can read.
func mcpRig(t *testing.T) (*TotalMixService, func() string) {
	t.Helper()
	sink, err := net.ListenUDP("udp", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	conn, err := net.DialUDP("udp", nil, sink.LocalAddr().(*net.UDPAddr))
	if err != nil {
		t.Fatal(err)
	}
	s := testService(config.TotalMixModeGlobal)
	s.cfg.ID = "ufx"
	s.conn = conn
	s.online = true
	s.refreshAnswered.Store(true)
	for address, value := range map[string]interface{}{
		"/output/0/name": "Main", "/output/1/name": "Phones 1", "/output/2/name": "Phones 2", "/output/3/name": "Center",
		"/input/0/name": "Mic", "/playback/0/name": "Center",
	} {
		s.recordOSC(address, []interface{}{value})
	}
	for address, value := range map[string]float32{
		"/output/0/volume": -20, "/output/1/volume": -30, "/controlroom/mainout": 0, "/output/0/stereo": 0,
		"/mutegroup/1": 0, "/output/1/groupflags": 2, "/controlroom/dim": 0, "/input/0/48v": 0,
	} {
		s.recordOSC(address, []interface{}{value})
	}
	totalMixesMu.Lock()
	was, wasAll := totalMix, totalMixes
	totalMix, totalMixes = s, []*TotalMixService{s}
	totalMixesMu.Unlock()
	undo := testkit.WithAuth(t, config.AuthConfig{Mode: config.AuthModeAPIKey}, "a-key")
	wasADI := adi.Available.Load()
	adi.Available.Store(false)
	t.Cleanup(func() {
		undo()
		adi.Available.Store(wasADI)
		totalMixesMu.Lock()
		totalMix, totalMixes = was, wasAll
		totalMixesMu.Unlock()
		conn.Close()
		sink.Close()
	})
	return s, func() string {
		buf := make([]byte, 2048)
		sink.SetReadDeadline(time.Now().Add(100 * time.Millisecond))
		for {
			n, _, err := sink.ReadFromUDP(buf)
			if err != nil {
				return ""
			}
			// The refresh that follows a command arrives when it likes.
			if address := string(buf[:bytes.IndexByte(buf[:n], 0)]); address != "/sendall" {
				return address
			}
		}
	}
}

func mcpPost(body string, headers ...string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(http.MethodPost, "/mcp", strings.NewReader(body))
	r.Header.Set("X-RMEdiy-Key", "a-key")
	for i := 0; i+1 < len(headers); i += 2 {
		r.Header.Set(headers[i], headers[i+1])
	}
	w := httptest.NewRecorder()
	APIMCP(w, r, nil)
	return w
}

func mcpCall(t *testing.T, tool, args string) (string, bool) {
	t.Helper()
	w := mcpPost(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"` + tool + `","arguments":` + args + `}}`)
	var reply struct {
		Result struct {
			Content []struct{ Text string }
			IsError bool
		}
		Error *struct{ Message string }
	}
	if err := json.Unmarshal(w.Body.Bytes(), &reply); err != nil {
		t.Fatalf("%s: %v in %s", tool, err, w.Body)
	}
	if reply.Error != nil {
		return reply.Error.Message, true
	}
	return reply.Result.Content[0].Text, reply.Result.IsError
}

func toolNames() string {
	names := []string{}
	for _, tool := range mcpTools() {
		names = append(names, tool.Name)
	}
	return " " + strings.Join(names, " ") + " "
}

func TestMCPHandshake(t *testing.T) {
	mcpRig(t)
	w := mcpPost(`{"jsonrpc":"2.0","id":"a","method":"initialize","params":{"protocolVersion":"2025-03-26"}}`)
	if !strings.Contains(w.Body.String(), `"protocolVersion":"2025-03-26"`) || !strings.Contains(w.Body.String(), `"id":"a"`) {
		t.Errorf("initialize answered %s", w.Body)
	}
	if w := mcpPost(`{"jsonrpc":"2.0","method":"notifications/initialized"}`); w.Code != http.StatusAccepted || w.Body.Len() != 0 {
		t.Errorf("a notification got %d %q", w.Code, w.Body)
	}
	if w := mcpPost(`{"jsonrpc":"2.0","id":1,"method":"nope"}`); !strings.Contains(w.Body.String(), "-32601") {
		t.Errorf("an unknown method got %s", w.Body)
	}
	if w := mcpPost(`{"jsonrpc":"2.0","id":1,"method":"ping"}`, "X-RMEdiy-Key", "wrong"); w.Code != http.StatusUnauthorized {
		t.Errorf("a wrong key got %d", w.Code)
	}
	if w := mcpPost(`{"jsonrpc":"2.0","id":1,"method":"ping"}`, "Origin", "https://evil.test"); w.Code != http.StatusForbidden {
		t.Errorf("another site's page got %d", w.Code)
	}
}

// The list is what this rig reported, not everything RMEdiy knows.
func TestMCPToolsFollowTheDevices(t *testing.T) {
	s, _ := mcpRig(t)
	list, _ := json.Marshal(mcpToolSchema(t, "set_group"))
	if !strings.Contains(string(list), `["mute"]`) {
		t.Errorf("only mute groups were reported, but set_group offers %s", list)
	}
	names := toolNames()
	if strings.Contains(names, " load_snapshot ") || strings.Contains(names, " set_adi ") {
		t.Errorf("offered something this rig does not have:%s", names)
	}
	s.recordOSC("/snapshot/load/1", []interface{}{float32(0)})
	adi.Available.Store(true)
	names = toolNames()
	if !strings.Contains(names, " load_snapshot ") || !strings.Contains(names, " set_adi ") {
		t.Errorf("did not pick up what appeared:%s", names)
	}
	// A desk that has not reported might have anything; the call checks.
	s.refreshAnswered.Store(false)
	if list, _ := json.Marshal(mcpToolSchema(t, "set_group")); !strings.Contains(string(list), `"fader"`) {
		t.Errorf("before the desk reports, set_group offers %s", list)
	}
	if text, _ := mcpCall(t, "get_status", `{}`); strings.Contains(text, `"muted"`) {
		t.Errorf("get_status claims to know what is muted: %s", text)
	}
	s.cfg.Enabled = false
	adi.Available.Store(false)
	if names := toolNames(); names != " get_status detect_devices " {
		t.Errorf("with nothing connected the tools are%s", names)
	}
}

func mcpToolSchema(t *testing.T, name string) map[string]interface{} {
	t.Helper()
	for _, tool := range mcpTools() {
		if tool.Name == name {
			return tool.Properties
		}
	}
	t.Fatalf("no tool %s", name)
	return nil
}

func TestMCPFindsTheChannelThatWasMeant(t *testing.T) {
	s, _ := mcpRig(t)
	for name, want := range map[string]string{"phones 1": "Phones 1", "mic": "Mic", "output 2": "Phones 1", "main out": "Main"} {
		ch, err := s.mcpChannel(name, "")
		if err != nil || ch.Name != want {
			t.Errorf("%q found %v, %v", name, ch, err)
		}
	}
	for _, name := range []string{"phones", "center", "tuba", ""} {
		if ch, err := s.mcpChannel(name, ""); err == nil {
			t.Errorf("%q should not pick one, got %s", name, ch.Name)
		}
	}
	if ch, err := s.mcpChannel("center", "playback"); err != nil || ch.Type != "playback" {
		t.Errorf("type did not settle it: %v %v", ch, err)
	}
}

func TestMCPWritesWhatWasAsked(t *testing.T) {
	rig, sent := mcpRig(t)
	for _, c := range []struct{ tool, args, address string }{
		{"set_group", `{"kind":"mute","number":1,"on":true}`, "/mutegroup/1"},
		{"set_mute", `{"channel":"Phones 2","on":true}`, "/output/2/mute"},
		{"set_level", `{"channel":"main","change":-3}`, "/output/0/volume"},
		{"set_level", `{"channel":"mic","submix":"phones 1","db":-60}`, "/mix/in/0/1/fader"},
		{"set_switch", `{"switch":"dim","on":true}`, "/controlroom/dim"},
	} {
		text, failed := mcpCall(t, c.tool, c.args)
		if got := sent(); failed || got != c.address {
			t.Errorf("%s %s sent %q, want %s (%s)", c.tool, c.args, got, c.address, text)
		}
	}
	// The group mutes its member, whose own switch is still off.
	if text, _ := mcpCall(t, "list_channels", `{"search":"phones 1"}`); !strings.Contains(text, "mute group 1") {
		t.Errorf("a member of an engaged group is not shown as muted: %s", text)
	}
	// A solo group's membership starts at bit 6 of the same mask.
	rig.recordOSC("/output/2/groupflags", []interface{}{float32(1 << 6)})
	rig.recordOSC("/sologroup/1", []interface{}{float32(1)})
	if text, _ := mcpCall(t, "list_channels", `{"search":"phones 2"}`); !strings.Contains(text, "solo group 1") {
		t.Errorf("a member of a solo group is not shown as one: %s", text)
	}
}

func TestMCPAsksBeforeAnythingRisky(t *testing.T) {
	_, sent := mcpRig(t)
	for _, c := range []struct{ tool, args string }{
		{"set_level", `{"channel":"main","db":-5`},
		{"set_level", `{"channel":"phones 1","change":10`},
		{"set_control", `{"address":"/input/0/48v","value":1`},
	} {
		text, failed := mcpCall(t, c.tool, c.args+`}`)
		if got := sent(); got != "" || failed || !strings.Contains(text, "Needs confirmation") {
			t.Errorf("%s %s sent %q and said %q", c.tool, c.args, got, text)
		}
		if text, failed := mcpCall(t, c.tool, c.args+`,"confirm":true}`); failed || sent() == "" {
			t.Errorf("%s did nothing once confirmed: %s", c.tool, text)
		}
	}
	for _, c := range []struct{ tool, args string }{
		{"set_control", `{"address":"/output/0/volume","value":6,"confirm":true}`},
		{"set_control", `{"address":"/no/such/thing","value":1}`},
		{"set_group", `{"kind":"fader","number":1,"on":true}`},
		{"set_mute", `{"channel":"main"}`},
	} {
		if text, failed := mcpCall(t, c.tool, c.args); !failed || sent() != "" {
			t.Errorf("%s %s should be refused, said %q", c.tool, c.args, text)
		}
	}
}

// The main level is the assigned output's own volume.
func TestMasterLevelIsTheMainOutput(t *testing.T) {
	s, sent := mcpRig(t)
	if got := s.Status()["master"]; got != float32(-20) {
		t.Errorf("master reads %v, the main output is at -20", got)
	}
	if err := s.SetMasterLevel(-25); err != nil {
		t.Fatal(err)
	}
	if got := sent(); got != "/output/0/volume" {
		t.Errorf("master wrote %q", got)
	}
	s.recordOSC("/controlroom/mainout", []interface{}{float32(-1)})
	if err := s.SetMasterLevel(-25); err == nil {
		t.Error("with no main out assigned there is nothing to set")
	}
}

func TestWritesFromAnotherSiteAreRefused(t *testing.T) {
	h := sameSiteWrites(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(204) }))
	for _, c := range []struct {
		method, path, site string
		want               int
	}{
		{"POST", "/api/x", "cross-site", 403}, {"PUT", "/api/x", "cross-site", 403},
		{"GET", "/metercolor/1", "cross-site", 403}, {"GET", "/", "cross-site", 204},
		{"POST", "/api/x", "same-origin", 204}, {"POST", "/api/x", "", 204},
	} {
		r := httptest.NewRequest(c.method, c.path, nil)
		if c.site != "" {
			r.Header.Set("Sec-Fetch-Site", c.site)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != c.want {
			t.Errorf("%s %s from %q got %d, want %d", c.method, c.path, c.site, w.Code, c.want)
		}
	}
}

func TestMCPBridgePassesLinesThrough(t *testing.T) {
	mcpRig(t)
	t.Setenv("RMEDIY_KEY", "a-key")
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { APIMCP(w, r, nil) }))
	defer server.Close()
	in := `{"jsonrpc":"2.0","method":"notifications/initialized"}` + "\n" + `{"jsonrpc":"2.0","id":7,"method":"ping"}` + "\n"
	var out bytes.Buffer
	if err := runMCPBridge([]string{server.URL}, strings.NewReader(in), &out); err != nil {
		t.Fatal(err)
	}
	if got := out.String(); strings.Count(got, "\n") != 1 || !strings.Contains(got, `"id":7`) {
		t.Errorf("the bridge printed %q", got)
	}
}
