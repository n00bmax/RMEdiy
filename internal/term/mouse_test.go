package term

import (
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/gdamore/tcell/v2"
)

// at finds a text on the screen, and acts on its first letter.
type hand struct {
	t *testing.T
	v *view
	s tcell.SimulationScreen
}

func newHand(t *testing.T, v *view) hand { return hand{t, v, newScreen(t, 120, 30)} }

func (h hand) see() string {
	h.v.draw(h.s, time.Now())
	h.s.Show()
	return picture(h.s)
}

func (h hand) at(what string) (int, int) {
	h.t.Helper()
	for y, line := range strings.Split(h.see(), "\n") {
		if i := strings.Index(line, what); i >= 0 {
			return len([]rune(line[:i])), y
		}
	}
	h.t.Fatalf("no %q in\n%s", what, picture(h.s))
	return 0, 0
}

func (h hand) click(what string) {
	h.t.Helper()
	x, y := h.at(what)
	h.v.mouse(tcell.NewEventMouse(x, y, tcell.Button1, 0))
	h.v.mouse(tcell.NewEventMouse(x+1, y, tcell.Button1, 0)) // still down: a drag, no second click
	h.v.mouse(tcell.NewEventMouse(x, y, tcell.ButtonNone, 0))
}

func (h hand) wheel(what string, way tcell.ButtonMask) {
	h.t.Helper()
	x, y := h.at(what)
	h.v.mouse(tcell.NewEventMouse(x, y, way, 0))
}

func TestTheMouseOnTheMixer(t *testing.T) {
	for _, detail := range []bool{false, true} {
		v, calls := desk(t, time.Now())
		v.detail = detail
		h := newHand(t, v)
		h.click("3 Mixer")
		if v.page != pageMixer {
			t.Fatal("a click on a tab does nothing")
		}
		v.mixRow = 2
		h.wheel("-30.0", tcell.WheelUp) // Phones is not the selected one: this moves the selection only
		h.click("Phones")
		if got := calls(); len(got) != 0 || v.mixID[2] != "out/2" {
			t.Fatalf("selecting sent %v, selected %q", got, v.mixID[2])
		}
		h.wheel("-30.0", tcell.WheelUp)
		if got := calls(); len(got) != 1 || !strings.Contains(got[0], `/channel/9/level {"value":-29}`) {
			t.Errorf("the wheel on the level sent %v", got)
		}
		h.click("-29.0")
		if v.asking == nil {
			t.Fatal("a click on the level does not ask for one")
		}
		h.see()
		v.mouse(tcell.NewEventMouse(0, 29, tcell.Button1, 0)) // beside it
		v.mouse(tcell.NewEventMouse(0, 29, tcell.ButtonNone, 0))
		if v.asking != nil || len(calls()) != 0 {
			t.Error("a click beside the question does not close it")
		}
		x, y := h.at("-10.0") // Main, which is muted: its M is drawn in both layouts
		for ; !strings.Contains("M", string(func() rune { r, _, _, _ := h.s.GetContent(x, y); return r }())); x++ {
		}
		v.mouse(tcell.NewEventMouse(x, y, tcell.Button1, 0))
		v.mouse(tcell.NewEventMouse(x, y, tcell.ButtonNone, 0))
		if got := calls(); len(got) != 1 || !strings.Contains(got[0], `/channel/7/mute {"mute":false}`) {
			t.Errorf("the click on M sent %v", got)
		}
	}
}

func TestTheMouseOnTheAnalyserAndLists(t *testing.T) {
	v := example(time.Now())
	v.feed.audio.Channels = append(v.feed.audio.Channels, "out/0")
	v.page = pageAnalyser
	h := newHand(t, v)
	h.click("Phase correlation") // anywhere opens the list
	h.click("Main")
	if h.see(); v.chosen != "out/0" {
		t.Errorf("shows %q", v.chosen)
	}
	v.listed = time.Time{}
	x, y := h.at("10k")
	again := func() {
		h.see()
		v.mouse(tcell.NewEventMouse(x, y, tcell.Button1, 0))
		v.mouse(tcell.NewEventMouse(x, y, tcell.ButtonNone, 0))
	}
	again()
	if v.cursor != 2 {
		t.Errorf("the cursor is on %d", v.cursor)
	}
	again()
	if v.cursor != -1 {
		t.Error("a second click does not take the cursor away")
	}
	v.page = pageMeters
	h.click("Outputs")
	if v.busOf != slices.Index(buses, "out") {
		t.Error("a click on a row's name does nothing")
	}
	press(v, "?")
	h.click("Keys")
	if v.helping {
		t.Error("a click does not close the keys")
	}
}

// Another set plays on the second click only.
func TestTheMouseOnSpeakersAndSettings(t *testing.T) {
	v, calls := desk(t, time.Now())
	v.page = pageSpeakers
	v.feed.take([]byte(`{"type":"speakers","data":{"selected":"a","sets":[
		{"id":"a","name":"Desk","speakers":[{"target":"ch:out/0","trim":0}]},{"id":"b","name":"Line","speakers":[{"target":"adi:3","trim":0}]}]}}`), time.Now())
	h := newHand(t, v)
	h.click("Line")
	if got := calls(); len(got) != 0 {
		t.Errorf("one click sent %v", got)
	}
	h.click("Line")
	if got := calls(); len(got) != 1 || !strings.Contains(got[0], `"set":"b"`) {
		t.Errorf("the second click sent %v", got)
	}
	v.page = pageADI
	h.click("Mono")
	if got := calls(); len(got) != 0 || v.adiAt != 1 {
		t.Errorf("one click on a setting sent %v", got)
	}
	h.click("Mono")
	if got := calls(); len(got) != 1 {
		t.Errorf("the second click on a setting sent %v", got)
	}
}
