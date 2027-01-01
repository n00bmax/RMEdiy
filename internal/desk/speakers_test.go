package desk

import (
	"github.com/n00bmax/RMEdiy/internal/testkit"
	"net/http"
	"strings"
	"testing"
	"time"
)

// speakerRig has two pairs and a surround set: A is output 0, B is output 6 with
// a trim, C is output 0 again with a subwoofer on output 3.
func speakerRig(t *testing.T, match bool) undoRig {
	u := newUndoRig(t)
	t.Cleanup(testkit.WithStateFile(t))
	clear(speakerDims)
	clear(speakerBalances)
	t.Cleanup(func() { clear(speakerDims); clear(speakerBalances) })
	for address, v := range map[string]float32{
		"/output/0/volume": -30, "/output/0/mute": 0, "/output/6/volume": -10, "/output/6/mute": 1,
		"/output/3/volume": -20, "/output/3/mute": 1, "/output/9/volume": -5, "/output/9/mute": 0} {
		u.s.TestFeed(address, []interface{}{v})
	}
	carry := "false"
	if match {
		carry = "true"
	}
	code, out := u.call(APISpeakersSave, http.MethodPut, `{"match":`+carry+`,"dim_db":20,"sets":[
		{"id":"a","name":"A","speakers":[{"target":"ch:out/0"}]},
		{"id":"b","name":"B","speakers":[{"target":"ch:out/6","trim":-4}]},
		{"id":"c","name":"C","layout":"5.1","speakers":[{"target":"ch:out/3","role":"LFE","trim":2},{"target":"ch:out/0","role":"L"}]}]}`)
	if code != 200 {
		t.Fatalf("saving: %d %v", code, out)
	}
	return u
}

func (u undoRig) act(body string, want int) map[string]interface{} {
	u.t.Helper()
	code, out := u.call(APISpeakersAct, http.MethodPost, body)
	if code != want {
		u.t.Fatalf("%s gave %d %v, want %d", body, code, out, want)
	}
	return out
}

func TestChoosingASpeakerSetMutesOnlyTheOthers(t *testing.T) {
	u := speakerRig(t, false)
	u.act(`{"select":true,"set":"b"}`, 200)
	u.want("/output/0/mute", 1)
	u.want("/output/6/mute", 0)
	u.want("/output/6/volume", -10) // without match every set keeps its level
	u.want("/output/9/mute", 0)     // in no set, so never written
	// C shares output 0 with A: choosing it must not mute what it plays on.
	u.act(`{"select":true,"set":"c"}`, 200)
	u.want("/output/0/mute", 0)
	u.want("/output/3/mute", 0)
	u.want("/output/6/mute", 1)
	u.act(`{"sub":false}`, 200)
	u.want("/output/3/mute", 1)
	// The subwoofer stays off when the set is muted and opened again.
	u.act(`{"mute":true}`, 200)
	u.want("/output/0/mute", 1)
	u.act(`{"mute":false}`, 200)
	u.want("/output/0/mute", 0)
	u.want("/output/3/mute", 1)
	u.act(`{"select":true,"set":"nope"}`, 404)
	u.act(`{"level":-10,"set":"a"}`, 409)
}

func TestTheListeningLevelIsCarriedOverWithItsTrims(t *testing.T) {
	u := speakerRig(t, true)
	u.act(`{"select":true,"set":"a"}`, 200)
	u.act(`{"select":true,"set":"b"}`, 200)
	u.want("/output/6/volume", -34)
	u.act(`{"level":-12}`, 200)
	u.want("/output/6/volume", -16)
	// Going back brings A up from -30 to -12, which asks first and writes nothing.
	if out := u.act(`{"select":true,"set":"a"}`, 200); out["ok"] != false || out["rise"] != float64(18) {
		t.Errorf("a rise of 18 dB answered %v", out)
	}
	u.want("/output/0/mute", 1)
	u.want("/output/0/volume", -30)
	u.act(`{"select":true,"set":"a","confirm":true}`, 200)
	u.want("/output/0/volume", -12)
	// Near the top the whole set stops together, and the balance is kept.
	u.act(`{"select":true,"set":"c","confirm":true}`, 200)
	u.act(`{"level":20}`, 200)
	u.want("/output/3/volume", 6)
	u.want("/output/0/volume", 4)
}

func TestDimLowersAndGivesBackOnlyWhatItLowered(t *testing.T) {
	u := speakerRig(t, true)
	u.act(`{"select":true,"set":"a"}`, 200)
	u.act(`{"dim":true}`, 200)
	u.want("/output/0/volume", -50)
	u.act(`{"dim":true}`, 200)
	u.want("/output/0/volume", -50) // not twice
	// The dim moves along to the next set, and A gets its level back, muted.
	u.act(`{"select":true,"set":"b"}`, 200)
	u.want("/output/6/volume", -54)
	u.want("/output/0/volume", -30)
	u.want("/output/0/mute", 1)
	u.act(`{"dim":false}`, 200)
	u.want("/output/6/volume", -34)
	// Moved by somebody since: dim is over, and ending it raises nothing.
	u.act(`{"dim":true}`, 200)
	u.s.TestFeed("/output/6/volume", []interface{}{float32(-25)})
	u.act(`{"dim":false}`, 200)
	u.want("/output/6/volume", -25)
}

// Two pairs must not play because one of them was not heard from.
func TestASwitchNeedsToKnowEveryMute(t *testing.T) {
	u := speakerRig(t, false)
	u.act(`{"select":true,"set":"a"}`, 200)
	u.s.TestForget("/output/0/mute")
	u.act(`{"select":true,"set":"b"}`, 409)
	u.want("/output/6/mute", 1)
	u.s.TestFeed("/output/0/mute", []interface{}{float32(0)})

	// What failed was not chosen: the next level goes to what still plays.
	conn := u.s.TestConn(nil)
	u.act(`{"select":true,"set":"b"}`, 502)
	u.s.TestConn(conn)
	if view, _ := SpeakerView(u.s); view["selected"] != "a" {
		t.Errorf("chosen after a failure: %v", view["selected"])
	}
	u.s.TestOnline(false)
	u.act(`{"select":true,"set":"b"}`, 503)
	u.want("/output/0/mute", 0)
	u.s.TestOnline(true)
	u.act(`{"select":true,"set":"b"}`, 200)
	u.want("/output/0/mute", 1)
}

// An ADI-2 that is switched off cannot play and must not block the others.
func TestASwitchSaysThatTheADIWasLeftOut(t *testing.T) {
	u := speakerRig(t, false)
	was := adiAnswers
	adiAnswers = func() bool { return false }
	defer func() { adiAnswers = was }()
	if code, out := u.call(APISpeakersSave, http.MethodPut, `{"dim_db":20,"sets":[
		{"id":"a","name":"A","speakers":[{"target":"ch:out/0"}]},{"id":"h","name":"H","speakers":[{"target":"adi:6"}]}]}`); code != 200 {
		t.Fatal(out)
	}
	if out := u.act(`{"select":true,"set":"a"}`, 200); out["note"] == nil {
		t.Errorf("nothing said about the ADI-2: %v", out)
	}
	u.act(`{"select":true,"set":"h"}`, 409)
}

func TestASpeakerSwitchIsOneStepOfUndo(t *testing.T) {
	u := speakerRig(t, true)
	u.act(`{"select":true,"set":"a"}`, 200)
	code, _ := u.call(APISpeakersAct, http.MethodPost, `{"select":true,"set":"b"}`, undoStepHeader, "s1", undoLabelHeader, "Speakers%20B")
	if undo, _ := u.lists("page-1"); code != 200 || len(undo) == 0 || undo[0].(map[string]interface{})["count"] != float64(3) {
		t.Fatalf("the switch is not one step: %v", undo)
	}
	u.press(false, true)
	u.want("/output/0/mute", 0)
	u.want("/output/6/mute", 1)
	u.want("/output/6/volume", -10)
}

func TestSpeakerSetsRefuseWhatCouldNotWork(t *testing.T) {
	u := speakerRig(t, true)
	for _, bad := range []string{
		`{"dim_db":20,"sets":[{"name":"","speakers":[{"target":"ch:out/0"}]}]}`,
		`{"dim_db":20,"sets":[{"name":"X","speakers":[]}]}`,
		`{"dim_db":20,"sets":[{"name":"X","speakers":[{"target":"ch:in/0"}]}]}`,
		`{"dim_db":20,"sets":[{"name":"X","speakers":[{"target":"ch:out/0"},{"target":"ch:out/0"}]}]}`,
		`{"dim_db":20,"sets":[{"name":"X","speakers":[{"target":"ch:out/0","trim":40}]}]}`,
		`{"dim_db":0,"sets":[]}`} {
		if code, _ := u.call(APISpeakersSave, http.MethodPut, bad); code != 400 {
			t.Errorf("%s was accepted: %d", bad, code)
		}
	}
	// A fader group that is on would drag A along when B is set.
	u.act(`{"select":true,"set":"a"}`, 200)
	u.s.TestFeed("/output/0/groupflags", []interface{}{float32(1 << 12)})
	u.s.TestFeed("/output/6/groupflags", []interface{}{float32(1 << 12)})
	u.s.TestFeed("/fadergroup/1", []interface{}{float32(1)})
	if out := u.act(`{"select":true,"set":"b"}`, 409); !strings.Contains(out["error"].(string), "fader group") {
		t.Errorf("answered %v", out)
	}
	u.want("/output/0/mute", 0)
	// An ADI-2 that does not answer cannot be opened, and nothing is muted for it.
	was := adiAnswers
	adiAnswers = func() bool { return false }
	defer func() { adiAnswers = was }()
	u.call(APISpeakersSave, http.MethodPut, `{"dim_db":20,"sets":[{"id":"a","name":"A","speakers":[{"target":"ch:out/0"}]},{"id":"d","name":"D","speakers":[{"target":"adi:3"}]}]}`)
	u.act(`{"select":true,"set":"d"}`, 409)
	u.want("/output/0/mute", 0)
}

// Seen on a live desk: a set without trims whose subwoofer stood 15 dB lower. A small turn
// of the level would have raised it by all of that.
func TestTheLevelKeepsTheBalanceAndTheTrimsWait(t *testing.T) {
	u := speakerRig(t, true)
	at := func(address string, v float32) { u.s.TestFeed(address, []interface{}{v}) }
	u.act(`{"select":true,"set":"c"}`, 200)
	at("/output/0/volume", -30)
	at("/output/3/volume", -50)
	// A fader group that is on is no obstacle, since both move alike.
	at("/output/0/groupflags", 4096)
	at("/output/3/groupflags", 4096)
	at("/fadergroup/1", 1)
	u.act(`{"set":"c","level":-29.5}`, 200)
	u.want("/output/0/volume", -29.5)
	u.want("/output/3/volume", -49.5)

	// A late report from before the last step must not change the balance.
	at("/output/3/volume", -50)
	u.act(`{"set":"c","level":-28}`, 200)
	u.want("/output/3/volume", -48)

	// Both ends stop the whole set, so the balance comes back from there.
	u.act(`{"set":"c","level":-100}`, 200)
	u.want("/output/3/volume", -64.5)
	u.want("/output/0/volume", -44.5)
	u.act(`{"set":"c","level":-28}`, 200)
	u.want("/output/3/volume", -48)

	// The trims need the group off, and a large rise needs a yes.
	if out := u.act(`{"set":"c","trims":true,"confirm":true}`, 409); !strings.Contains(out["error"].(string), "group") {
		t.Errorf("answered %v", out)
	}
	at("/fadergroup/1", 0)
	if out := u.act(`{"set":"c","trims":true}`, 409); !strings.Contains(out["error"].(string), "louder") {
		t.Errorf("answered %v", out)
	}
	u.want("/output/3/volume", -48)
	u.act(`{"set":"c","trims":true,"confirm":true}`, 200)
	u.want("/output/0/volume", -28)
	u.want("/output/3/volume", -26)
}

func TestTheLevelFollowsWhatWasMovedSince(t *testing.T) {
	u := speakerRig(t, true)
	u.act(`{"select":true,"set":"c"}`, 200)
	u.act(`{"set":"c","level":-30}`, 200)
	u.s.TestFeed("/output/3/volume", []interface{}{float32(-40)})
	settled(u)
	u.act(`{"set":"c","level":-31}`, 200)
	u.want("/output/3/volume", -41)

	// A speaker at its lowest level is off. It stays off and does not hold the others.
	u.s.TestFeed("/output/3/volume", []interface{}{float32(-65)})
	settled(u)
	u.act(`{"set":"c","level":-20}`, 200)
	u.want("/output/3/volume", -65)
	u.want("/output/0/volume", -20)

	// The level under a dim is moved from where it was before the dim.
	u.act(`{"dim":true}`, 200)
	u.want("/output/0/volume", -40)
	u.act(`{"set":"c","level":-22}`, 200)
	u.want("/output/0/volume", -22)
}

// Seen on a live desk: with Global Mute off a muted channel plays on, so a switch would
// have left both sets playing.
func TestSpeakersAreNotSwitchedWhileMutesDoNothing(t *testing.T) {
	u := speakerRig(t, true)
	u.act(`{"select":true,"set":"a"}`, 200)
	u.s.TestFeed("/globalmute", []interface{}{float32(0)})
	u.act(`{"select":true,"set":"b"}`, 409)
	u.act(`{"mute":true}`, 409)
	u.want("/output/0/mute", 0)
	u.act(`{"mute":false}`, 200)
	u.s.TestFeed("/globalmute", []interface{}{float32(1)})
	u.act(`{"select":true,"set":"b"}`, 200)
	u.want("/output/0/mute", 1)
	// With no mute set, turning the master on silences nothing else.
	for _, out := range []string{"0", "3", "6"} {
		u.s.TestFeed("/output/"+out+"/mute", []interface{}{float32(0)})
	}
	u.s.TestFeed("/globalmute", []interface{}{float32(0)})
	u.act(`{"select":true,"set":"a"}`, 200)
	u.want("/globalmute", 1)
	u.want("/output/6/mute", 1)
}

// settled makes the last change of the level an old one.
func settled(u undoRig) {
	for _, path := range speakerBalances[u.s.ID()].Path {
		for i := range path {
			path[i].At = time.Now().Add(-time.Minute)
		}
	}
}

// A fader that somebody moves during a drag stays where it was put, and the others go on.
func TestAFaderMovedDuringADragIsNotPutBack(t *testing.T) {
	u := speakerRig(t, true)
	at := func(address string, v float32) { u.s.TestFeed(address, []interface{}{v}) }
	u.act(`{"select":true,"set":"c"}`, 200)
	at("/output/0/volume", -30)
	at("/output/3/volume", -20)
	u.act(`{"set":"c","level":-29}`, 200)
	u.want("/output/3/volume", -19)
	at("/output/3/volume", -45)
	u.act(`{"set":"c","level":-28}`, 200)
	u.want("/output/0/volume", -28)
	u.want("/output/3/volume", -44)

	// The lead itself: a step that still counts from before must not raise the others.
	at("/output/0/volume", -50)
	u.act(`{"set":"c","level":-29}`, 200)
	u.want("/output/0/volume", -51)
	u.want("/output/3/volume", -45)
	// Nor one that counts from after it.
	at("/output/0/volume", -20)
	u.act(`{"set":"c","level":-19}`, 200)
	u.want("/output/0/volume", -19)
	u.want("/output/3/volume", -44)
}

// What is shown before the trims are restored is what is done, also at the top.
func TestTheTrimsDoWhatTheirPlanSays(t *testing.T) {
	u := speakerRig(t, true)
	at := func(address string, v float32) { u.s.TestFeed(address, []interface{}{v}) }
	u.act(`{"select":true,"set":"c"}`, 200)
	at("/output/0/volume", 5)
	at("/output/3/volume", 0)
	_, out := u.call(APISpeakerTrims, http.MethodGet, "")
	to := map[string]float64{}
	for _, one := range out["outputs"].([]interface{}) {
		row := one.(map[string]interface{})
		to[row["target"].(string)] = row["to"].(float64)
	}
	if to["ch:out/0"] != 4 || to["ch:out/3"] != 6 {
		t.Fatalf("the plan is %v", to)
	}
	u.act(`{"trims":true,"confirm":true,"plan":{"ch:out/0":5,"ch:out/3":7}}`, 409)
	u.want("/output/3/volume", 0)
	u.act(`{"trims":true,"confirm":true,"plan":{"ch:out/0":4,"ch:out/3":6}}`, 200)
	u.want("/output/0/volume", 4)
	u.want("/output/3/volume", 6)
}
