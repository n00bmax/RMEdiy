package main

import (
	"github.com/n00bmax/RMEdiy/internal/testkit"
	"math"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/n00bmax/RMEdiy/internal/config"
)

// loudestOnTheWay plays a list of writes one by one, and gives the highest gain from a
// playback through an output at any moment, both ends included.
func loudestOnTheWay(now map[string]float64, writes []sceneWrite) float64 {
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
								s.recordOSC(a, []interface{}{float32(v)})
							}
							writes := s.quietOrder([]sceneWrite{{"/mix/pb/10/1/fader", f1}, {"/output/1/eq/enable", 1}, {"/output/1/mute", m1}, {"/output/1/volume", v1}})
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
	s.recordOSC("/output/1/mute", []interface{}{float32(0)})
	writes, extra := closedFirst([]sceneWrite{{"/output/1/mute", 0}, {"/output/1/volume", -40}, {"/mix/pb/10/1/fader", 0}})
	got := s.quietOrder(writes)
	if extra != 1 || got[0] != (sceneWrite{"/output/1/mute", 1}) || got[len(got)-1] != (sceneWrite{"/output/1/mute", 0}) || len(got) != 4 {
		t.Errorf("%d more: %v", extra, got)
	}
}

func TestNothingIsWrittenToADeskThatDoesNotAnswer(t *testing.T) {
	defer testkit.WithStateFile(t)()
	s := withTestDesk(t)
	s.recordOSC("/output/1/volume", []interface{}{float32(-10)})
	if err := putScene(Scene{ID: "x", Name: "X", Device: s.cfg.ID, Parts: []string{sceneOutputs}, Values: map[string]float32{"/output/1/volume": -40}}); err != nil {
		t.Fatal(err)
	}
	s.online = false
	if n, code, err := s.recallScene("x", nil, false); err == nil || code != http.StatusServiceUnavailable || n != 0 {
		t.Errorf("recall: %d, %d, %v", n, code, err)
	}
	if v, _ := s.controlValue("/output/1/volume"); v != -10 {
		t.Errorf("the page would show %v", v)
	}
	if _, _, err := s.saveScene(Scene{Name: "Now"}); err == nil {
		t.Error("the settings of a desk that is away were saved as those of now")
	}
	if _, err := s.setMuteAll(true); err == nil {
		t.Error("mute all says it worked")
	}
}

func TestMuteAllBringsBackOnlyWhatItMuted(t *testing.T) {
	defer testkit.WithStateFile(t)()
	muteAll.list, muteAll.loaded = nil, false
	defer func() { muteAll.list, muteAll.loaded = nil, false }()
	s := withTestDesk(t)
	for n, v := range []float32{0, 1, 0} {
		s.recordOSC("/output/"+string(rune('0'+n))+"/mute", []interface{}{v})
		s.recordOSC("/output/"+string(rune('0'+n))+"/volume", []interface{}{float32(-10)})
	}
	s.recordOSC("/globalmute", []interface{}{float32(0)})
	want := func(what string, all ...float32) {
		t.Helper()
		for n, v := range all {
			at := "/output/" + string(rune('0'+n)) + "/mute"
			if n == 3 {
				at = "/globalmute"
			}
			if got, _ := s.controlValue(at); got != v {
				t.Errorf("%s: %s is %v, want %v", what, at, got, v)
			}
		}
	}
	act := func(on bool) {
		t.Helper()
		if _, err := s.setMuteAll(on); err != nil {
			t.Fatal(err)
		}
	}
	act(true)
	want("on", 1, 1, 1, 1)
	act(true) // twice
	muteAll.list, muteAll.loaded = nil, false
	if got := s.mutedAll(); !slices.Equal(got, []string{"out/0", "out/2"}) {
		t.Errorf("after a restart it knows of %v", got)
	}
	act(false)
	want("off", 0, 1, 0, 0)
	act(false) // nothing of ours is muted
	want("off twice", 0, 1, 0, 0)

	act(true)
	s.forgetMuteAll()
	for range 100 {
		if len(s.mutedAll()) == 0 {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	act(false)
	want("a snapshot set the mutes itself", 1, 1, 1)
}

func TestARoomMeasurementBelongsToItsPage(t *testing.T) {
	defer testkit.WithAuth(t, config.AuthConfig{Mode: config.AuthModeOpen}, "")()
	desk := rewDesk(t)
	desk.levelMessages.Add(1) // it sends levels, and none for this pair
	// What other sources can be sent to, this one has to be known for too.
	call := func(method, query, body string) int {
		t.Helper()
		r := httptest.NewRequest(method, "/api/rew/session"+query, strings.NewReader(body))
		w := httptest.NewRecorder()
		switch method {
		case http.MethodPost:
			APIREWSessionStart(w, r, nil)
		case http.MethodPut:
			APIREWSessionKeep(w, r, nil)
		default:
			APIREWSessionEnd(w, r, nil)
		}
		return w.Code
	}
	const good = `"enable":"/output/1/roomeq/enable","playback":10,"send":-8`
	open := func() bool { return desk.numbers(everySend)["/mix/pb/10/1/fader"] == -8 }

	if code := call("POST", "", `{"id":"mine",`+good+`}`); code != 200 || !open() {
		t.Fatalf("prepare gave %d", code)
	}
	if code := call("DELETE", "?id=other", ""); code != 409 || !open() {
		t.Errorf("another page ended it: %d", code)
	}
	if code := call("POST", "", `{"id":"other",`+good+`}`); code != 409 || rewSessionNow.ID != "mine" {
		t.Errorf("another page took it without asking: %d", code)
	}
	if code := call("POST", "", `{"id":"x","replaces":"mine","enable":"nonsense","playback":10}`); code == 200 || rewSessionNow == nil || !open() {
		t.Errorf("a request that cannot be carried out ended it: %d", code)
	}
	call("PUT", "", `{"id":"other","corrected":true}`)
	if rewSessionNow.Corrected {
		t.Error("another page changed it")
	}
	desk.recordOSC("/level/pb/9", []interface{}{float32(-6)})
	desk.recordOSC("/mix/pb/8/10/fader", []interface{}{float32(-300)})
	desk.recordOSC("/mix/pb/8/15/fader", []interface{}{float32(-300)})
	if n := desk.missingSends(8); n != 0 {
		t.Fatalf("%d sends of the busy pair are missing, so this tests something else", n)
	}
	desk.recordOSC("/output/40/volume", []interface{}{float32(-10)})
	if n := desk.missingSends(8); n != 1 {
		t.Errorf("an output no source reports a send to: %d missing, want 1", n)
	}
	desk.recordOSC("/mix/pb/8/40/fader", []interface{}{float32(-300)})
	desk.recordOSC("/mix/pb/10/40/fader", []interface{}{float32(-300)})
	if code := call("POST", "", `{"id":"next","replaces":"mine","enable":"/output/1/roomeq/enable","playback":8,"send":-8}`); code != 409 || rewSessionNow.ID != "mine" {
		t.Errorf("a page that measures already may take a pair that plays: %d", code)
	}
	if code := call("POST", "", `{"id":"next","replaces":"mine",`+good+`}`); code != 200 || rewSessionNow.ID != "next" {
		t.Errorf("its own page cannot prepare again: %d", code)
	}
	if code := call("POST", "", `{"id":"other","take":true,`+good+`}`); code != 200 || rewSessionNow.ID != "other" {
		t.Errorf("taken on purpose: %d", code)
	}
	if code := call("DELETE", "?id=other", ""); code != 200 || rewSessionNow != nil || open() {
		t.Errorf("ending gave %d", code)
	}

	desk.recordOSC("/level/pb/11", []interface{}{float32(-6)})
	if code := call("POST", "", `{"id":"mine",`+good+`}`); code != 409 || open() {
		t.Errorf("the right side plays, and it gave %d", code)
	}
	desk.recordOSC("/level/pb/11", []interface{}{float32(-120)})
	levelPast.mu.Lock()
	levelPast.rows = nil
	levelPast.mu.Unlock()
	desk.mu.Lock()
	delete(desk.controls, "/mix/pb/10/10/fader")
	desk.mu.Unlock()
	desk.recordOSC("/mix/pb/8/10/fader", []interface{}{float32(-300)})
	if code := call("POST", "", `{"id":"mine",`+good+`}`); code != 409 || open() {
		t.Errorf("a send is not known, and it gave %d", code)
	}
}
