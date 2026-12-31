package main

import (
	"encoding/json"
	"github.com/n00bmax/RMEdiy/internal/testkit"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/julienschmidt/httprouter"
	"github.com/n00bmax/RMEdiy/internal/config"
)

func TestAGroupMovesTogetherAndKeepsItsDistances(t *testing.T) {
	defer testkit.WithAuth(t, config.AuthConfig{Mode: config.AuthModeAPIKey}, "a-key")()
	defer testkit.WithStateFile(t)()
	s := withTestDesk(t)
	level := map[string]float32{
		"/output/0/volume": -10, "/output/1/volume": -4, "/output/2/volume": -300,
		"/mix/pb/3/6/fader": -20, "/mix/pb/3/0/fader": -30,
	}
	for address, v := range level {
		s.recordOSC(address, []interface{}{v})
	}
	for _, address := range []string{"/output/0/mute", "/output/1/mute", "/output/2/mute", "/playback/3/mute"} {
		s.recordOSC(address, []interface{}{int32(0)})
	}
	call := func(h httprouter.Handle, id, body string, want int) map[string]interface{} {
		t.Helper()
		r := httptest.NewRequest(http.MethodPost, "/api/groups", strings.NewReader(body))
		r.Header.Set("X-RMEdiy-Key", "a-key")
		w := httptest.NewRecorder()
		h(w, r, httprouter.Params{{Key: "id", Value: id}})
		if w.Code != want {
			t.Fatalf("%s gave %d: %s", body, w.Code, w.Body)
		}
		var out map[string]interface{}
		_ = json.Unmarshal(w.Body.Bytes(), &out)
		return out
	}
	expect := func(what string, want map[string]float32) {
		t.Helper()
		for address, v := range want {
			if got, _ := mirroredNumber(s.controls[address]); got != v {
				t.Errorf("%s: %s is %v, want %v", what, address, got, v)
			}
		}
	}

	id := call(APIGroupSave, "", `{"name":"Stage","members":["out/1","out/0","out/2","pb/3","out/0"]}`, 200)["id"].(string)
	call(APIGroupAct, id, `{"db":-2,"submix":6}`, 200)
	expect("down 2", map[string]float32{"/output/0/volume": -12, "/output/1/volume": -6, "/output/2/volume": -300,
		"/mix/pb/3/6/fader": -22, "/mix/pb/3/0/fader": -30})
	call(APIGroupAct, id, `{"db":-1}`, 200)
	expect("with no submix a source stays", map[string]float32{"/output/0/volume": -13, "/mix/pb/3/6/fader": -22})

	s.recordOSC("/output/1/volume", []interface{}{float32(5)})
	call(APIGroupAct, id, `{"db":4}`, 200)
	expect("the loudest stops the rest at the top", map[string]float32{"/output/0/volume": -12, "/output/1/volume": 6})

	call(APIGroupAct, id, `{"mute":true}`, 200)
	expect("mute", map[string]float32{"/output/0/mute": 1, "/output/2/mute": 1, "/playback/3/mute": 1})
	if n := call(APIGroupAct, id, `{"mute":true}`, 200)["applied"]; n != float64(0) {
		t.Errorf("muting what is muted wrote %v values", n)
	}

	call(APIGroupAct, id, `{"db":20}`, 400)
	call(APIGroupAct, id, `{}`, 400)
	call(APIGroupAct, "nothing", `{"mute":true}`, 404)
	call(APIGroupSave, "", `{"name":"Bad","members":["/output/0/48v"]}`, 400)
	call(APIGroupDelete, id, "", 200)
	if groups, _ := groupsOf(s.cfg.ID); len(groups) != 0 {
		t.Errorf("the group is still there: %v", groups)
	}
}
