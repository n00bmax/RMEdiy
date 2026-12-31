package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/julienschmidt/httprouter"
	"github.com/n00bmax/RMEdiy/internal/adi"
	"github.com/n00bmax/RMEdiy/internal/config"
	"github.com/n00bmax/RMEdiy/internal/totalmix"
)

type undoRig struct {
	t *testing.T
	s *totalmix.Service
}

func (u undoRig) call(h httprouter.Handle, method, body string, headers ...string) (int, map[string]interface{}) {
	u.t.Helper()
	r := httptest.NewRequest(method, "http://127.0.0.1/", strings.NewReader(body))
	r.Header.Set("X-RMEdiy-Key", "a-key")
	r.Header.Set(undoPageHeader, "page-1")
	for i := 0; i+1 < len(headers); i += 2 {
		r.Header.Set(headers[i], headers[i+1])
	}
	w := httptest.NewRecorder()
	h(w, r, nil)
	out := map[string]interface{}{}
	json.Unmarshal(w.Body.Bytes(), &out)
	return w.Code, out
}

func (u undoRig) set(address, value string, headers ...string) {
	u.t.Helper()
	if code, out := u.call(APITotalMixSetControl, http.MethodPost, `{"address":"`+address+`","value":`+value+`}`, headers...); code != 200 {
		u.t.Fatalf("writing %s: %d %v", address, code, out)
	}
}

func (u undoRig) lists(page string) (undo, redo []interface{}) {
	_, out := u.call(APIUndoList, http.MethodGet, "", undoPageHeader, page)
	return out["undo"].([]interface{}), out["redo"].([]interface{})
}

// press takes back or repeats the step that is next.
func (u undoRig) press(redo, confirm bool) map[string]interface{} {
	u.t.Helper()
	undo, again := u.lists("page-1")
	if redo {
		undo = again
	}
	if len(undo) == 0 {
		u.t.Fatal("nothing to take back")
	}
	body, _ := json.Marshal(map[string]interface{}{"step": undo[0].(map[string]interface{})["id"], "redo": redo, "confirm": confirm})
	code, out := u.call(APIUndo, http.MethodPost, string(body))
	if code != 200 {
		u.t.Fatalf("undo: %d %v", code, out)
	}
	return out
}

func (u undoRig) want(address string, want float64) {
	u.t.Helper()
	if got, _ := u.s.ValueOf(address); got < want-0.01 || got > want+0.01 {
		u.t.Errorf("%s is %v, want %v", address, got, want)
	}
}

func newUndoRig(t *testing.T) undoRig {
	s, _ := mcpRig(t)
	consoleUndo.mu.Lock()
	consoleUndo.pages = nil
	consoleUndo.mu.Unlock()
	return undoRig{t, s}
}

func TestUndoTakesBackADragAsOneAndRedoRepeatsIt(t *testing.T) {
	u := newUndoRig(t)
	for _, v := range []string{"-21", "-22", "-23"} {
		u.set("/output/0/volume", v)
	}
	u.set("/controlroom/dim", "1")
	if undo, _ := u.lists("page-1"); len(undo) != 2 {
		t.Fatalf("%d steps, want the drag and the switch", len(undo))
	}
	u.press(false, false)
	u.want("/controlroom/dim", 0)
	u.want("/output/0/volume", -23)
	u.press(false, false)
	u.want("/output/0/volume", -20)
	u.press(true, false)
	u.want("/output/0/volume", -23)
	u.press(true, false)
	u.want("/controlroom/dim", 1)
	// A new change ends what could be repeated.
	u.press(false, false)
	u.set("/output/1/volume", "-31")
	if _, redo := u.lists("page-1"); len(redo) != 0 {
		t.Error("redo is still offered after a new change")
	}
}

// Two quick presses of a switch are two changes, unlike a drag.
func TestUndoKeepsQuickSwitchPressesApart(t *testing.T) {
	u := newUndoRig(t)
	u.set("/controlroom/dim", "1")
	u.set("/controlroom/dim", "0")
	if undo, _ := u.lists("page-1"); len(undo) != 2 {
		t.Errorf("%d steps, want 2", len(undo))
	}
}

func TestUndoLeavesOtherPeoplesChangesAlone(t *testing.T) {
	u := newUndoRig(t)
	u.set("/output/0/volume", "-25", undoPageHeader, "")
	u.set("/output/1/volume", "-35", undoPageHeader, "page-2")
	u.s.TestFeed("/controlroom/dim", []interface{}{float32(1)})
	if undo, _ := u.lists("page-1"); len(undo) != 0 {
		t.Errorf("another client's change is offered: %v", undo)
	}
	if undo, _ := u.lists("page-2"); len(undo) != 1 {
		t.Errorf("page 2 has %d steps, want its own one", len(undo))
	}
}

func TestUndoAsksBeforeItSurprises(t *testing.T) {
	why := func(out map[string]interface{}) string {
		if out["ok"] == true {
			return "done"
		}
		return out["confirm"].([]interface{})[0].(map[string]interface{})["why"].(string)
	}
	u := newUndoRig(t)
	// Moved in TotalMix since.
	u.set("/output/0/volume", "-25")
	u.s.TestFeed("/output/0/volume", []interface{}{float32(-27)})
	if got := why(u.press(false, false)); got != "changed" {
		t.Errorf("a value changed since: %s", got)
	}
	u.want("/output/0/volume", -27)
	if got := why(u.press(false, true)); got != "done" {
		t.Errorf("confirmed: %s", got)
	}
	u.want("/output/0/volume", -20)
	// Phantom power.
	u.s.TestFeed("/input/0/48v", []interface{}{float32(1)})
	u.set("/input/0/48v", "0")
	if got := why(u.press(false, false)); got != "phantom" {
		t.Errorf("48 V: %s", got)
	}
	u.want("/input/0/48v", 0)
	// A large rise.
	u.set("/output/1/volume", "-60")
	if got := why(u.press(false, false)); got != "rise" {
		t.Errorf("30 dB louder: %s", got)
	}
	u.want("/output/1/volume", -60)
	// After a snapshot the mirror cannot be relied on.
	u.set("/controlroom/dim", "1")
	u.s.TestUncertain(true)
	if got := why(u.press(false, false)); got != "snapshot" {
		t.Errorf("after a snapshot: %s", got)
	}
}

func TestUndoTakesNamedWritesTogetherWithLevelsLast(t *testing.T) {
	u := newUndoRig(t)
	step := []string{undoStepHeader, "s1", undoLabelHeader, "Scene%20A"}
	u.set("/output/0/volume", "-26", step...)
	u.set("/controlroom/dim", "1", step...)
	u.set("/output/0/volume", "-28", step...)
	undo, _ := u.lists("page-1")
	if len(undo) != 1 {
		t.Fatalf("%d steps, want 1", len(undo))
	}
	first := undo[0].(map[string]interface{})
	if first["label"] != "Scene A" || first["count"] != 2.0 {
		t.Errorf("step reads %v", first)
	}
	writes, _, err := consoleUndo.top("page-1", false).plan(false)
	if err != nil || len(writes) != 2 || writes[1].entry.Address != "/output/0/volume" {
		t.Errorf("writes in the wrong order: %v %v", writes, err)
	}
	u.press(false, false)
	u.want("/output/0/volume", -20)
	u.want("/controlroom/dim", 0)
}

func TestUndoRefusesAStepThatIsNotNext(t *testing.T) {
	u := newUndoRig(t)
	u.set("/output/0/volume", "-25")
	if code, _ := u.call(APIUndo, http.MethodPost, `{"step":"other"}`); code != http.StatusConflict {
		t.Errorf("another step was accepted with %d", code)
	}
	if code, _ := u.call(APIUndo, http.MethodPost, `{"step":"a1"}`, "X-RMEdiy-Key", "wrong"); code != http.StatusUnauthorized && code != http.StatusForbidden {
		t.Errorf("no key: %d", code)
	}
	u.want("/output/0/volume", -25)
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
