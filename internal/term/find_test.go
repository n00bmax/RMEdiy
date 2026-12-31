package term

import (
	"strings"
	"testing"
	"time"

	"github.com/gdamore/tcell/v2"
)

func TestASearchFindsAChannelAndLettersDoNothingElse(t *testing.T) {
	now := time.Now()
	v, calls := desk(t, now)
	v.page, v.mixRow = pageMixer, 2
	press(v, "/ph m") // m would mute, were it a key now
	if v.query != "ph m" || len(calls()) != 0 {
		t.Fatalf("query %q", v.query)
	}
	press(v, tcell.KeyBackspace, tcell.KeyBackspace, tcell.KeyEnter)
	if got := shows(t, v, now, "Phones", `Searching "ph"`); strings.Contains(got, "-10.0 dB  M") {
		t.Errorf("the list was not cut\n%s", got)
	}
	press(v, "m") // mutes the one that was found
	if got := calls(); len(got) != 1 || !strings.Contains(got[0], "/channel/9/mute") {
		t.Errorf("muted %v", got)
	}
	press(v, tcell.KeyEscape)
	shows(t, v, now, "▶ Phones") // still the same channel in the whole list
	press(v, "/x", tcell.KeyTab)
	if v.query != "" || v.finding {
		t.Error("a search went along to another page")
	}
}

// A channel that falls silent or loses its send must not hand its place to another.
func TestAListThatGetsShorterKeepsTheSelectedChannel(t *testing.T) {
	now := time.Now()
	v, calls := desk(t, now)
	v.page = pageMixer
	v.mixRow = 2
	shows(t, v, now, "▶ Main")
	press(v, tcell.KeyDown, "aa") // Phones, then only what is routed
	v.feed.take([]byte(`{"type":"channels","data":[{"id":7,"key":"out/0","name":"Main","bus":"out","index":0,"level":-10},{"id":9,"key":"out/2","name":"Phones","bus":"out","index":2,"level":-300}]}`), now)
	shows(t, v, now, "▶ Phones", "a routed")
	v.feed.take([]byte(`{"type":"channels","data":[{"id":5,"key":"out/1","name":"New","bus":"out","index":1,"level":-10},{"id":7,"key":"out/0","name":"Main","bus":"out","index":0,"level":-10},{"id":9,"key":"out/2","name":"Phones","bus":"out","index":2,"level":-300}]}`), now)
	press(v, "m")
	if got := calls(); len(got) != 1 || !strings.Contains(got[0], "/channel/9/") {
		t.Errorf("the key went to %v", got)
	}
}

func TestTheSpectrumCanBeReadAndHeld(t *testing.T) {
	now, s := time.Now(), newScreen(t, 120, 30)
	v := example(now)
	v.page = pageAnalyser
	at := now
	draw := func() string {
		for range 60 {
			at = at.Add(5 * time.Millisecond)
			v.feed.heard["bands pb/0"], v.feed.heard["bands pb/1"] = at, at
			v.draw(s, at)
		}
		s.Show()
		return picture(s)
	}
	draw()
	press(v, tcell.KeyRight)
	if got := draw(); !strings.Contains(got, "100 Hz -1") { // the loudest band, heading for -10
		t.Errorf("the cursor is not on the loudest band\n%s", got)
	}
	press(v, tcell.KeyRight)
	if got := draw(); !strings.Contains(got, "1k Hz") {
		t.Errorf("the cursor did not move\n%s", got)
	}
	press(v, " ")
	was := v.bands["pb/0,pb/1"][0]
	v.feed.frame.Bands["pb/0"], v.feed.frame.Bands["pb/1"] = []float64{-90, -90, -90}, []float64{-90, -90, -90}
	if got := draw(); v.bands["pb/0,pb/1"][0] != was || !strings.Contains(got, "frozen") {
		t.Error("a frozen spectrum moved")
	}
	press(v, " ", "p")
	draw()
	at = at.Add(10 * time.Second)
	draw()
	if top := v.most["pb/0,pb/1"][0]; top < -40 {
		t.Errorf("a peak that should stay fell to %.1f", top)
	}
	press(v, "r")
	draw()
	if top := v.most["pb/0,pb/1"][0]; top > -30 {
		t.Errorf("a reset left the peak at %.1f", top)
	}
}

// The bands use the whole width, also when it is no multiple of their number.
func TestTheSpectrumFillsItsWidth(t *testing.T) {
	now := time.Now()
	for _, w := range []int{60, 97, 120, 133} {
		s, v := newScreen(t, w, 20), example(now)
		v.feed.audio.Bands = make([]float64, 31)
		v.spectrum(s, area{0, 0, w, 10}, cell{keys: []string{"pb/0"}}, true, now, 1)
		if _, _, style, _ := s.GetContent(w-2, 5); style == plain {
			t.Errorf("%d columns: nothing at the right edge", w)
		}
		if _, _, style, _ := s.GetContent(w, 5); style != plain && w < 133 {
			t.Errorf("%d columns: drawn past the edge", w)
		}
	}
}

func TestTheListOfChannelsClosesByItself(t *testing.T) {
	now := time.Now()
	v := example(now)
	v.page = pageAnalyser
	if got := shows(t, v, now); strings.Contains(got, "Channel 1 of") {
		t.Fatalf("open without a key\n%s", got)
	}
	press(v, tcell.KeyDown)
	shows(t, v, time.Now(), "Channel 1 of 1", "Music", "playback")
	if got := shows(t, v, time.Now().Add(listFor)); strings.Contains(got, "Channel 1 of") {
		t.Errorf("still open\n%s", got)
	}
}

func TestPeaksAndLoudnessAreResetApart(t *testing.T) {
	v := example(time.Now())
	v.feed.loudness["pb/0,pb/1"] = &loudness{begun: true}
	v.peaks["x"] = held{}
	press(v, "r")
	if len(v.peaks) != 0 || len(v.feed.loudness) != 1 {
		t.Error("r did not reset the peaks alone")
	}
	press(v, "R")
	if len(v.feed.loudness) != 0 {
		t.Error("R did not begin the loudness again")
	}
}

func TestKeysAndMainAreShown(t *testing.T) {
	now := time.Now()
	v, calls := desk(t, now)
	v.page = pageMixer
	v.feed.controls["/controlroom/mainout"], v.feed.controls["/controlroom/dim"] = 0, 1
	shows(t, v, now, "Main -10.0 dB DIM MUTE")
	v.mixRow, v.feed.controls["/controlroom/mainout"] = 1, 2
	shows(t, v, now, "into Phones")
	press(v, "?")
	shows(t, v, now, "Keys · Mixer", "search a channel")
	press(v, "m")
	if v.helping || len(calls()) != 0 {
		t.Error("the key that closes the overview did something else as well")
	}
}

func TestTheSpeakersPage(t *testing.T) {
	now := time.Now()
	v, calls := desk(t, now)
	v.page = pageSpeakers
	shows(t, v, now, "No speaker sets yet")
	v.feed.take([]byte(`{"type":"speakers","data":{"selected":"a","dim":null,"sets":[
		{"id":"a","name":"Desk","layout":"2.1","speakers":[{"target":"ch:out/2","role":"LFE","trim":0},{"target":"ch:out/0","role":"L","trim":-2}]},
		{"id":"b","name":"Line","speakers":[{"target":"adi:3","trim":0}]}]}}`), now)
	// Read from Main and its trim, not from the subwoofer.
	shows(t, v, now, "Desk", "-8.0 dB", "chosen  MUTE", "LFE", "Phones", "+22.0", "Line", "-24.5 dB")
	press(v, "+", "+")
	if got := calls(); len(got) != 1 || !strings.Contains(got[0], `"level":-6`) || !strings.Contains(got[0], `"set":"a"`) {
		t.Errorf("two steps sent %v", got)
	}
	press(v, tcell.KeyDown, "m", "s", "d", tcell.KeyEnter)
	got := strings.Join(calls(), "\n")
	for _, want := range []string{`{"mute":false,"set":"a"}`, `{"set":"a","sub":false}`, `{"dim":true,"set":"a"}`, `{"select":true,"set":"b"}`} {
		if !strings.Contains(got, want) {
			t.Errorf("no %s in\n%s", want, got)
		}
	}
}
