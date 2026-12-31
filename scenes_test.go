package main

import (
	"encoding/json"
	"github.com/n00bmax/RMEdiy/internal/testkit"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/julienschmidt/httprouter"
	"github.com/n00bmax/RMEdiy/internal/config"
	"github.com/n00bmax/RMEdiy/internal/totalmix"
)

func TestASceneHoldsOnlyWhatIsAllowed(t *testing.T) {
	both := []string{sceneOutputs, sceneMix}
	for _, a := range []string{"/output/0/volume", "/output/3/roomeq/band4gain", "/output/3/eq/enable", "/mix/pb/1/2/fader"} {
		if !sceneAllows(both, a) {
			t.Errorf("%s should be in a scene", a)
		}
	}
	for _, a := range []string{"/input/8/48v", "/input/8/gain", "/output/0/reflevel", "/output/0/loopback",
		"/output/0/name", "/output/0/stereo", "/snapshot/load/1", "/controlroom/dim", "/mix/in/0/0/solo"} {
		if sceneAllows(both, a) {
			t.Errorf("%s must never be in a scene", a)
		}
	}
	if sceneAllows([]string{sceneOutputs}, "/mix/pb/1/2/fader") {
		t.Error("an outputs scene took the mix")
	}
}

// withTestDesk makes a desk that sends to nobody the first device, for one test.
func withTestDesk(t *testing.T) *totalmix.Service {
	t.Helper()
	sink, err := net.ListenUDP("udp", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	conn, err := net.DialUDP("udp", nil, sink.LocalAddr().(*net.UDPAddr))
	if err != nil {
		t.Fatal(err)
	}
	s, was := totalmix.NewTest(config.TotalMixModeGlobal), totalmix.Main
	s.TestConn(conn)
	s.TestOnline(true)
	totalmix.Main = s
	t.Cleanup(func() {
		totalmix.Main = was
		conn.Close()
		sink.Close()
	})
	return s
}

func TestRecallWritesTheDifferenceAndCanBeUndone(t *testing.T) {
	defer testkit.WithAuth(t, config.AuthConfig{Mode: config.AuthModeAPIKey}, "a-key")()
	defer testkit.WithStateFile(t)()

	s := withTestDesk(t)
	set := func(address string, v float32) { s.TestFeed(address, []interface{}{v}) }
	get := func(address string) float32 {
		v, _ := s.ValueOf(address)
		return float32(v)
	}
	set("/output/0/volume", -20)
	set("/output/0/roomeq/band1gain", 3)
	set("/output/1/volume", -10)
	set("/input/8/48v", 1)

	call := func(h httprouter.Handle, id, body string) map[string]interface{} {
		r := httptest.NewRequest(http.MethodPost, "/api/scenes", strings.NewReader(body))
		r.Header.Set("X-RMEdiy-Key", "a-key")
		w := httptest.NewRecorder()
		h(w, r, httprouter.Params{{Key: "id", Value: id}})
		if w.Code != http.StatusOK {
			t.Fatalf("got %d: %s", w.Code, w.Body)
		}
		var out map[string]interface{}
		if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
			t.Fatal(err)
		}
		return out
	}

	saved := call(APISceneSave, "", `{"name":"Film"}`)
	set("/output/0/volume", -5)
	set("/output/0/roomeq/band1gain", 0)
	set("/input/8/48v", 0)

	listed := call(APISceneChanges, saved["id"].(string), "")["changes"].([]interface{})
	if len(listed) != 2 || get("/output/0/volume") != -5 {
		t.Errorf("the comparison lists %v, want the 2 that differ and no write", listed)
	}
	if last := listed[1].(map[string]interface{}); last["address"] != "/output/0/volume" || last["now"] != float64(-5) || last["scene"] != float64(-20) {
		t.Errorf("the level is listed as %v", last)
	}
	if n := call(APISceneRecall, saved["id"].(string), "")["applied"]; n != float64(2) {
		t.Errorf("recall wrote %v values, want the 2 that differ", n)
	}
	if get("/output/0/volume") != -20 || get("/output/0/roomeq/band1gain") != 3 {
		t.Errorf("recall left %v and %v", get("/output/0/volume"), get("/output/0/roomeq/band1gain"))
	}
	if get("/input/8/48v") != 0 {
		t.Error("recall changed phantom power")
	}
	call(APISceneRecall, undoSceneID, "")
	if get("/output/0/volume") != -5 || get("/output/0/roomeq/band1gain") != 0 {
		t.Error("undo did not put the desk back")
	}

	// After a TotalMix snapshot the mirror cannot be trusted to say what differs.
	set("/snapshot/load/2", 0)
	set("/snapshot/load/2", 2)
	if n := call(APISceneRecall, saved["id"].(string), "")["applied"]; n != float64(3) {
		t.Errorf("after a snapshot recall wrote %v values, want all 3", n)
	}
}

func TestAnUnreadableSceneFileIsNotOverwritten(t *testing.T) {
	defer testkit.WithStateFile(t)()
	if err := os.WriteFile(scenePath(), []byte("{broken"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := putScene(Scene{ID: "a"}); err == nil {
		t.Fatal("saving over an unreadable file succeeded")
	}
	if data, _ := os.ReadFile(scenePath()); string(data) != "{broken" {
		t.Errorf("the file was replaced with %q", data)
	}
}
