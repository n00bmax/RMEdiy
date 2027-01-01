package term

import (
	"strings"
	"testing"
	"time"

	"github.com/gdamore/tcell/v2"
)

const twoSets = `{"type":"speakers","data":{"selected":"SEL","sets":[
	{"id":"a","name":"Desk","speakers":[{"target":"ch:out/0","trim":0}]},{"id":"b","name":"Line","speakers":[{"target":"adi:3","trim":0}]}]}}`

// An ADI-2 goes far below the bottom of a TotalMix fader. From there "quieter" asked for
// the fader's bottom, which was 25 dB louder.
func TestQuieterNeverAsksForMore(t *testing.T) {
	now := time.Now()
	v, calls := desk(t, now)
	v.page = pageSpeakers
	v.feed.take([]byte(strings.Replace(twoSets, "SEL", "b", 1)), now)
	set := func(db float64) {
		v.feed.adi["3"]["12"] = db * 10
		v.sent = map[string]sent{}
	}
	set(-90)
	press(v, "-")
	if got := calls(); len(got) != 1 || !strings.Contains(got[0], `"level":-91`) {
		t.Errorf("from -90 a step down sent %v", got)
	}
	set(-90)
	press(v, "l", "-", "9", "5", tcell.KeyEnter)
	if got := calls(); len(got) != 1 || !strings.Contains(got[0], `"level":-95`) {
		t.Errorf("-95 typed sent %v", got)
	}
	set(-114)
	press(v, "-", "-")
	if got := calls(); len(got) != 0 {
		t.Errorf("at the bottom a step down sent %v", got)
	}
}

// The keys stay with the set that plays, so the page says which one that is.
func TestTheControlledSetIsNamed(t *testing.T) {
	now := time.Now()
	v, _ := desk(t, now)
	v.page = pageSpeakers
	v.feed.take([]byte(strings.Replace(twoSets, "SEL", "b", 1)), now)
	v.feed.adiOn = true
	v.feed.adi["3"]["12"] = -900
	s := newScreen(t, 80, 12)
	v.setAt = 1
	v.draw(s, now)
	s.Show()
	if got := picture(s); strings.Contains(got, "Keys control") || strings.Count(got, "-90.0 dB") != 2 {
		t.Errorf("-90 dB of an ADI-2 is a level:\n%s", got)
	}
	press(v, tcell.KeyUp)
	v.draw(s, now)
	s.Show()
	if got := picture(s); !strings.Contains(got, "Keys control Line. Shown below: Desk.") {
		t.Errorf("not said which set the keys work on:\n%s", got)
	}
	press(v, "?")
	v.draw(s, now)
	s.Show()
	top := picture(s)
	press(v, tcell.KeyDown, tcell.KeyDown)
	v.draw(s, now)
	s.Show()
	if got := picture(s); !v.helping || got == top || !strings.Contains(got, "3 to 12 of") {
		t.Errorf("the help does not scroll:\n%s", got)
	}
}

// What was sent to one set says nothing of another.
func TestASentLevelBelongsToItsSet(t *testing.T) {
	now := time.Now()
	v, calls := desk(t, now)
	v.page = pageSpeakers
	v.feed.take([]byte(strings.Replace(twoSets, "SEL", "a", 1)), now)
	press(v, "+")
	first := calls()
	v.feed.take([]byte(strings.Replace(twoSets, "SEL", "b", 1)), now)
	v.feed.adi["3"]["12"] = -300
	press(v, "-")
	if got := calls(); len(first) != 1 || len(got) != 1 || !strings.Contains(got[0], `"level":-31`) {
		t.Errorf("sent %v and then %v", first, got)
	}
}

// The answer of a switch comes when something else may be going on.
func TestALouderSwitchIsAskedOnlyWhileItCounts(t *testing.T) {
	now := time.Now()
	v, calls := desk(t, now)
	v.page = pageSpeakers
	v.feed.take([]byte(strings.Replace(twoSets, "SEL", "a", 1)), now)
	q := louder{id: "b", name: "Line", rise: 20, playing: "a", asked: 1}
	v.switches = 2
	if v.askLouder(q); v.asking != nil {
		t.Error("asked for a switch that another one followed")
	}
	v.switches = 1
	if v.askLouder(q); v.asking == nil || !strings.Contains(v.asking.title, "Line") {
		t.Fatal("not asked, or without the set's name")
	}
	v.feed.take([]byte(strings.Replace(twoSets, "SEL", "b", 1)), now)
	press(v, tcell.KeyDown, tcell.KeyEnter)
	if got := calls(); len(got) != 0 {
		t.Errorf("confirmed after the sets had changed: %v", got)
	}
	v.feed.take([]byte(strings.Replace(twoSets, "SEL", "a", 1)), now)
	mine := &sheet{title: "typing"}
	v.asking = mine
	if v.askLouder(q); v.asking != mine {
		t.Error("it took the place of another question")
	}
}

func TestAnEmptyMixCanBeLeft(t *testing.T) {
	now := time.Now()
	v, _ := desk(t, now)
	v.page, v.query = pageMixer, "no such channel"
	v.mixID = [3]string{}
	if len(v.mixerList()) != 0 {
		t.Fatal("the list is not empty")
	}
	press(v, "o")
	if v.asking == nil {
		t.Error("another output cannot be chosen")
	}
}
