package main

import (
	"encoding/json"
	"github.com/n00bmax/RMEdiy/internal/testkit"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/julienschmidt/httprouter"
	"github.com/n00bmax/RMEdiy/internal/config"
)

func TestSceneKindNamesTheOutputASettingBelongsTo(t *testing.T) {
	for address, want := range map[string]struct {
		kind   string
		output int
	}{
		"/output/6/volume": {"level", 6}, "/output/6/mute": {"mute", 6}, "/output/6/lowcut/freq": {"eq", 6},
		"/output/7/roomeq/band1gain": {"roomeq", 7}, "/output/6/autolevel/enable": {"dynamics", 6},
		"/output/6/delay": {"other", 6}, "/mix/pb/62/8/fader": {"mix", 8},
	} {
		if kind, output := sceneKind(address); kind != want.kind || output != want.output {
			t.Errorf("%s is %s of %d, want %s of %d", address, kind, output, want.kind, want.output)
		}
	}
}

func TestARecallLeavesAloneWhatItIsTold(t *testing.T) {
	defer testkit.WithAuth(t, config.AuthConfig{Mode: config.AuthModeAPIKey}, "a-key")()
	defer testkit.WithStateFile(t)()
	s := withTestDesk(t)
	set := func(address string, v float32) { s.recordOSC(address, []interface{}{v}) }
	get := func(address string) float64 { v, _ := s.valueOf(address); return v }
	call := func(h httprouter.Handle, id, body string, want int) map[string]interface{} {
		t.Helper()
		r := httptest.NewRequest(http.MethodPost, "/api/scenes", strings.NewReader(body))
		r.Header.Set("X-RMEdiy-Key", "a-key")
		w := httptest.NewRecorder()
		h(w, r, httprouter.Params{{Key: "id", Value: id}})
		if w.Code != want {
			t.Fatalf("got %d, want %d: %s", w.Code, want, w.Body)
		}
		var out map[string]interface{}
		if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
			t.Fatal(err)
		}
		return out
	}
	desk := func(v float32) {
		for _, a := range []string{"/output/6/volume", "/output/7/roomeq/band1gain", "/output/8/volume", "/output/8/eq/band1gain", "/mix/pb/0/8/fader"} {
			set(a, v)
		}
	}
	set("/output/6/stereo", 1)
	desk(-20)
	id := call(APISceneSave, "", `{"name":"Take","parts":["outputs","mix"],"submix":8}`, 200)["id"].(string)
	desk(-5)

	// 6 and 7 are a pair, so protecting it covers the right side's Room EQ.
	if got := call(APIProtect, "", `{"output":7,"on":true}`, 200)["outputs"].([]interface{}); len(got) != 1 || got[0] != float64(6) {
		t.Fatalf("protected %v, want the pair's left output", got)
	}
	changes := call(APISceneChanges, id, "", 200)
	if n := len(changes["changes"].([]interface{})); n != 5 {
		t.Errorf("the list shows %d differences, want all 5, protected ones too", n)
	}
	if n := call(APISceneRecall, id, `{"skip":{"kinds":["level"]},"keep":true}`, 200)["applied"]; n != float64(2) {
		t.Errorf("recall wrote %v, want output 8's EQ and send", n)
	}
	for address, want := range map[string]float64{"/output/6/volume": -5, "/output/7/roomeq/band1gain": -5,
		"/output/8/volume": -5, "/output/8/eq/band1gain": -20, "/mix/pb/0/8/fader": -20} {
		if get(address) != want {
			t.Errorf("%s is %v, want %v", address, get(address), want)
		}
	}
	// Going back leaves alone what the recall did not touch, even if it moved since.
	set("/output/8/volume", -30)
	if n := call(APISceneRecall, undoSceneID, "", 200)["applied"]; n != float64(2) || get("/output/8/volume") != -30 || get("/mix/pb/0/8/fader") != -5 {
		t.Errorf("going back wrote %v and left the level at %v", n, get("/output/8/volume"))
	}
	// The choice was kept, and a recall that says nothing follows it.
	if scene, _, _ := findScene(s.cfg.ID, id); len(scene.Skip.Kinds) != 1 || scene.Submix == nil || *scene.Submix != 8 {
		t.Errorf("kept %+v and submix %v", scene.Skip, scene.Submix)
	}
	if n := call(APISceneRecall, id, "", 200)["applied"]; n != float64(2) {
		t.Errorf("the second recall wrote %v, want 2", n)
	}
	call(APISceneRecall, id, `{"skip":{"kinds":["volume"]}}`, 400)

	// In a fader group that is on, TotalMix would move the protected output too.
	set("/output/6/groupflags", 1<<12)
	set("/output/8/groupflags", 1<<12)
	set("/output/8/volume", -30)
	call(APISceneRecall, id, `{"skip":{}}`, 200)
	set("/output/8/volume", -30)
	set("/fadergroup/1", 1)
	call(APISceneRecall, id, `{"skip":{}}`, 409)
	if get("/output/8/volume") != -30 {
		t.Error("a recall that would move a protected output still ran")
	}
	call(APISceneRecall, id, `{"skip":{"kinds":["level"]}}`, 200)

	// A protection that cannot be read stops a recall. It is not "none".
	desk(-1)
	if err := os.WriteFile(protectedPath(), []byte("{broken"), 0o644); err != nil {
		t.Fatal(err)
	}
	call(APISceneRecall, id, "", 500)
	if get("/output/8/eq/band1gain") != -1 {
		t.Error("a recall ran without knowing what is protected")
	}
}

func TestASceneFromAFileHoldsOnlyWhatIsAllowed(t *testing.T) {
	defer testkit.WithStateFile(t)()
	s := withTestDesk(t)
	scene, _, err := s.saveScene(Scene{Name: "File", Parts: []string{sceneOutputs},
		Values: map[string]float32{"/output/0/volume": -9, "/input/8/48v": 1, "/mix/pb/0/0/fader": 0}})
	if err != nil || len(scene.Values) != 1 {
		t.Errorf("kept %v, %v", scene.Values, err)
	}
	if _, _, err := s.saveScene(Scene{Name: "File", Values: map[string]float32{"/input/8/48v": 1}}); err == nil {
		t.Error("a file with nothing allowed in it was saved")
	}
}
