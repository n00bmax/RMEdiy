package desk

import (
	"context"
	"encoding/json"
	"math"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/julienschmidt/httprouter"
	"github.com/n00bmax/RMEdiy/internal/adi"
	"github.com/n00bmax/RMEdiy/internal/config"
	"github.com/n00bmax/RMEdiy/internal/testkit"
	"github.com/n00bmax/RMEdiy/internal/tmremote"
	"github.com/n00bmax/RMEdiy/internal/totalmix"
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
		s.TestFeed(address, []interface{}{v})
	}
	for _, address := range []string{"/output/0/mute", "/output/1/mute", "/output/2/mute", "/playback/3/mute"} {
		s.TestFeed(address, []interface{}{int32(0)})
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
			if got, _ := s.ValueOf(address); float32(got) != v {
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

	s.TestFeed("/output/1/volume", []interface{}{float32(5)})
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
	if groups, _ := groupsOf(s.ID()); len(groups) != 0 {
		t.Errorf("the group is still there: %v", groups)
	}
}

// loudestOnTheWay plays a list of writes one by one, and gives the highest gain from a
// playback through an output at any moment, both ends included.
func loudestOnTheWay(now map[string]float64, writes []Write) float64 {
	gain := func() float64 {
		if now["/output/1/mute"] > 0.5 {
			return math.Inf(-1)
		}
		return now["/mix/pb/10/1/fader"] + now["/output/1/volume"]
	}
	top := gain()
	for _, one := range writes {
		now[one.Address] = float64(one.Value)
		top = max(top, gain())
	}
	return top
}

func TestNoMomentOfARecallIsLouderThanBothEnds(t *testing.T) {
	s := withTestDesk(t)
	levels, mutes := []float32{-300, -40, 0}, []float32{0, 1}
	n := 0
	for _, v0 := range levels {
		for _, f0 := range levels {
			for _, m0 := range mutes {
				for _, v1 := range levels {
					for _, f1 := range levels {
						for _, m1 := range mutes {
							from := map[string]float64{"/output/1/volume": float64(v0), "/mix/pb/10/1/fader": float64(f0), "/output/1/mute": float64(m0)}
							for a, v := range from {
								s.TestFeed(a, []interface{}{float32(v)})
							}
							writes := quietOrder(s, []Write{{"/mix/pb/10/1/fader", f1}, {"/output/1/eq/enable", 1}, {"/output/1/mute", m1}, {"/output/1/volume", v1}})
							ends := loudestOnTheWay(map[string]float64{"/output/1/volume": float64(v0), "/mix/pb/10/1/fader": float64(f0), "/output/1/mute": float64(m0)}, nil)
							ends = max(ends, loudestOnTheWay(map[string]float64{"/output/1/volume": float64(v1), "/mix/pb/10/1/fader": float64(f1), "/output/1/mute": float64(m1)}, nil))
							if got := loudestOnTheWay(from, writes); got > ends {
								t.Errorf("volume %v to %v, send %v to %v, mute %v to %v: %v dB on the way, in %v", v0, v1, f0, f1, m0, m1, got, writes)
							}
							n++
						}
					}
				}
			}
		}
	}
	if n != 324 {
		t.Fatal(n)
	}
}

// After a snapshot nobody knows what goes up and what goes down.
func TestARecallIntoTheUnknownIsMutedMeanwhile(t *testing.T) {
	s := withTestDesk(t)
	s.TestFeed("/output/1/mute", []interface{}{float32(0)})
	writes, extra := closedFirst([]Write{{"/output/1/mute", 0}, {"/output/1/volume", -40}, {"/mix/pb/10/1/fader", 0}})
	got := quietOrder(s, writes)
	if extra != 1 || got[0] != (Write{"/output/1/mute", 1}) || got[len(got)-1] != (Write{"/output/1/mute", 0}) || len(got) != 4 {
		t.Errorf("%d more: %v", extra, got)
	}
}

func TestNothingIsWrittenToADeskThatDoesNotAnswer(t *testing.T) {
	defer testkit.WithStateFile(t)()
	s := withTestDesk(t)
	s.TestFeed("/output/1/volume", []interface{}{float32(-10)})
	if err := PutScene(Scene{ID: "x", Name: "X", Device: s.ID(), Parts: []string{SceneOutputs}, Values: map[string]float32{"/output/1/volume": -40}}); err != nil {
		t.Fatal(err)
	}
	s.TestOnline(false)
	if n, code, err := RecallScene(s, "x", nil, false); err == nil || code != http.StatusServiceUnavailable || n != 0 {
		t.Errorf("recall: %d, %d, %v", n, code, err)
	}
	if v, _ := s.ControlValue("/output/1/volume"); v != -10 {
		t.Errorf("the page would show %v", v)
	}
	if _, _, err := SaveScene(s, Scene{Name: "Now"}); err == nil {
		t.Error("the settings of a desk that is away were saved as those of now")
	}
	if _, err := SetMuteAll(s, true); err == nil {
		t.Error("mute all says it worked")
	}
}

func TestMuteAllBringsBackOnlyWhatItMuted(t *testing.T) {
	defer testkit.WithStateFile(t)()
	muteAll.list, muteAll.loaded = nil, false
	defer func() { muteAll.list, muteAll.loaded = nil, false }()
	s := withTestDesk(t)
	for n, v := range []float32{0, 1, 0} {
		s.TestFeed("/output/"+string(rune('0'+n))+"/mute", []interface{}{v})
		s.TestFeed("/output/"+string(rune('0'+n))+"/volume", []interface{}{float32(-10)})
	}
	s.TestFeed("/globalmute", []interface{}{float32(0)})
	want := func(what string, all ...float32) {
		t.Helper()
		for n, v := range all {
			at := "/output/" + string(rune('0'+n)) + "/mute"
			if n == 3 {
				at = "/globalmute"
			}
			if got, _ := s.ControlValue(at); got != v {
				t.Errorf("%s: %s is %v, want %v", what, at, got, v)
			}
		}
	}
	act := func(on bool) {
		t.Helper()
		if _, err := SetMuteAll(s, on); err != nil {
			t.Fatal(err)
		}
	}
	act(true)
	want("on", 1, 1, 1, 1)
	act(true) // twice
	muteAll.list, muteAll.loaded = nil, false
	if got := MutedAll(s.ID()); !slices.Equal(got, []string{"out/0", "out/2"}) {
		t.Errorf("after a restart it knows of %v", got)
	}
	act(false)
	want("off", 0, 1, 0, 0)
	act(false) // nothing of ours is muted
	want("off twice", 0, 1, 0, 0)

	act(true)
	forgetMuteAll(s.ID())
	for range 100 {
		if len(MutedAll(s.ID())) == 0 {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	act(false)
	want("a snapshot set the mutes itself", 1, 1, 1)
}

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
	set := func(address string, v float32) { s.TestFeed(address, []interface{}{v}) }
	get := func(address string) float64 { v, _ := s.ValueOf(address); return v }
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
	if n := call(APISceneRecall, UndoSceneID, "", 200)["applied"]; n != float64(2) || get("/output/8/volume") != -30 || get("/mix/pb/0/8/fader") != -5 {
		t.Errorf("going back wrote %v and left the level at %v", n, get("/output/8/volume"))
	}
	// The choice was kept, and a recall that says nothing follows it.
	if scene, _, _ := findScene(s.ID(), id); len(scene.Skip.Kinds) != 1 || scene.Submix == nil || *scene.Submix != 8 {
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
	scene, _, err := SaveScene(s, Scene{Name: "File", Parts: []string{SceneOutputs},
		Values: map[string]float32{"/output/0/volume": -9, "/input/8/48v": 1, "/mix/pb/0/0/fader": 0}})
	if err != nil || len(scene.Values) != 1 {
		t.Errorf("kept %v, %v", scene.Values, err)
	}
	if _, _, err := SaveScene(s, Scene{Name: "File", Values: map[string]float32{"/input/8/48v": 1}}); err == nil {
		t.Error("a file with nothing allowed in it was saved")
	}
}

func TestASceneHoldsOnlyWhatIsAllowed(t *testing.T) {
	both := []string{SceneOutputs, SceneMix}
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
	if sceneAllows([]string{SceneOutputs}, "/mix/pb/1/2/fader") {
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
	call(APISceneRecall, UndoSceneID, "")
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
	if err := PutScene(Scene{ID: "a"}); err == nil {
		t.Fatal("saving over an unreadable file succeeded")
	}
	if data, _ := os.ReadFile(scenePath()); string(data) != "{broken" {
		t.Errorf("the file was replaced with %q", data)
	}
}

func TestTrimGoesIntoTheMirrorAndUndo(t *testing.T) {
	s := totalmix.NewTest(config.TotalMixModeGlobal)
	for address, db := range map[string]float32{"/mix/pb/62/0/fader": -4, "/mix/pb/62/2/fader": -10, "/mix/pb/62/4/fader": 0} {
		s.TestFeed(address, []interface{}{db})
	}
	store := &undoStore{}
	rec := &undoRecorder{store: store, page: "p", step: "drag", label: "Trim Spotify"}
	// Output 5 is the right side of a pair, output 4 is set to No Trim.
	shown := s.Recorded(rec).KeepTrimmed("pb", 62, map[int]float32{0: -6, 2: -12, 4: 0, 5: -6})
	if len(shown) != 3 || shown[0] != -6 {
		t.Errorf("shown %v", shown)
	}
	if len(s.Numbers(func(a string) bool { return a == "/mix/pb/62/5/fader" })) > 0 {
		t.Error("an address TotalMix never sent was added")
	}
	s.Recorded(rec).KeepTrimmed("pb", 62, map[int]float32{0: -9, 2: -15, 4: 0})
	steps := store.pages["p"].undo
	if len(steps) != 1 || len(steps[0].changed()) != 2 {
		t.Fatalf("a drag gave %d steps", len(steps))
	}
	for _, e := range steps[0].changed() {
		if e.From != map[string]float64{"/mix/pb/62/0/fader": -4, "/mix/pb/62/2/fader": -10}[e.Address] || e.To != e.From-5 {
			t.Errorf("undo of %s goes from %v back to %v", e.Address, e.To, e.From)
		}
	}
}

func TestTrimIsRefusedWithoutADesk(t *testing.T) {
	s := totalmix.NewTest(config.TotalMixModeGlobal)
	if _, err := s.Trim(context.Background(), "pb/62", -2, ""); err != totalmix.ErrAway {
		t.Errorf("a sleeping desk: %v", err)
	}
	s.TestOnline(true)
	if _, err := s.Trim(context.Background(), "out/6", -2, ""); err == nil {
		t.Error("an output was trimmed")
	}
	if _, err := s.Trim(context.Background(), "pb/62", -2, ""); err != tmremote.ErrNoSession {
		t.Errorf("without the Network Remote: %v", err)
	}
	defer testkit.WithAuth(t, config.AuthConfig{Mode: config.AuthModeAPIKey}, "a-key")()
	w := httptest.NewRecorder()
	APITotalMixTrim(w, httptest.NewRequest(http.MethodPost, "/api/totalmix/trim", strings.NewReader(`{"channel":"pb/0","by":-1}`)), nil)
	if w.Code != http.StatusUnauthorized && w.Code != http.StatusForbidden {
		t.Errorf("without a key: %d", w.Code)
	}
}

// A step of the ADI-2 is planned in wire units and shown in display units.
func TestUndoOfTheADI2(t *testing.T) {
	oldID, oldStatus := config.Running.ADI.ID, adi.CurrentDeviceStatusMap
	defer func() { config.Running.ADI.ID, adi.CurrentDeviceStatusMap = oldID, oldStatus }()
	config.Running.ADI.ID, adi.CurrentDeviceStatusMap = adi.Pro, map[int]map[int]int{3: {12: -400}}
	e := undoEntry{Address: "3.12", Param: [2]int{3, 12}, From: -200, To: -400}
	writes, reasons, err := (&undoStep{Entries: []undoEntry{e}}).plan(false)
	if err != nil || len(writes) != 1 || writes[0].value != -200 {
		t.Fatalf("writes %v, %v", writes, err)
	}
	if len(reasons) != 1 || reasons[0].Why != "rise" || reasons[0].From != -40 || reasons[0].undoValue.To != -20 {
		t.Errorf("reasons %+v", reasons)
	}
}

func TestUndoListsStayBounded(t *testing.T) {
	st := &undoStore{}
	for i := 0; i < maxUndoPages+5; i++ {
		rec := &undoRecorder{store: st, page: string(rune('A' + i))}
		for j := 0; j < maxUndoSteps+5 && (i == 0 || j < 1); j++ {
			rec.note(undoEntry{Device: "x", Address: "/a", From: 0, To: 1}, time.Now())
		}
		if i == 0 && len(st.pages["A"].undo) != maxUndoSteps {
			t.Errorf("%d steps kept", len(st.pages["A"].undo))
		}
	}
	if len(st.pages) != maxUndoPages {
		t.Errorf("%d pages kept", len(st.pages))
	}
}
