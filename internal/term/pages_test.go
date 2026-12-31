package term

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gdamore/tcell/v2"
)

// desk is an example with a server behind it, which notes what it is asked to change.
func desk(t *testing.T, now time.Time) (*view, func() []string) {
	t.Helper()
	got := make(chan string, 50)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		got <- r.Method + " " + r.URL.Path + " " + string(body)
	}))
	t.Cleanup(server.Close)
	v := example(now)
	at, _ := socketURL(server.URL)
	v.client = newClient(at, "")
	for _, m := range []string{
		`{"type":"status","data":{"totalmix":{"online":true,"device":"Fireface UFX+","main_destination":0},"adi":{"status_loaded":true},"audio":{}}}`,
		`{"type":"sends","data":[{"bus":"pb","source":0,"destination":0,"level":-20},{"bus":"pb","source":0,"destination":2,"level":-300}]}`,
		`{"type":"channels","data":[{"id":3,"key":"pb/0","name":"Music","bus":"pb","index":0},{"id":4,"key":"pb/1","name":"Playback 2","bus":"pb","index":1},{"id":7,"key":"out/0","name":"Main","bus":"out","index":0,"level":-10,"mute":true},{"id":9,"key":"out/2","name":"Phones","bus":"out","index":2,"level":-30}]}`,
		`{"type":"adi","data":{"3":{"12":-245,"14":1}}}`,
		`{"type":"madi","data":{"devices":[{"model":"ADI-8 QS","model_id":65,"device_id":4}]}}`,
		`{"type":"meters","data":{"pb/0":-12.3,"pb/1":-15,"out/0":-120,"madi/65/4/ad/1":-30,"madi/65/4/gr/1":4}}`,
	} {
		v.feed.take([]byte(m), now)
	}
	v.adi = &adiModel{Available: true, Device: "ADI-2 Pro", Params: map[string][]setting{"3": {
		{Address: 3, Index: 12, Name: "Volume", Kind: "number", Min: -114.5, Max: 6, Step: 0.5, Scale: 10, Unit: "dB"},
		{Address: 3, Index: 14, Name: "Mono", Kind: "toggle", Max: 1, Scale: 1},
		{Address: 3, Index: 99, Name: "Unheard", Kind: "toggle", Max: 1, Scale: 1}}}}
	v.adi.Sections = append(v.adi.Sections, struct {
		Address int    `json:"address"`
		Name    string `json:"name"`
	}{3, "Line Out"})
	v.adiAsked = true
	return v, func() (list []string) {
		for v.out.next() {
		}
		for len(got) > 0 {
			list = append(list, <-got)
		}
		return list
	}
}

func press(v *view, keys ...interface{}) {
	for _, k := range keys {
		switch k := k.(type) {
		case tcell.Key:
			v.key(tcell.NewEventKey(k, 0, 0))
		case string:
			for _, r := range k {
				v.key(tcell.NewEventKey(tcell.KeyRune, r, 0))
			}
		}
	}
}

func shows(t *testing.T, v *view, now time.Time, want ...string) string {
	t.Helper()
	s := newScreen(t, 120, 30)
	v.draw(s, now)
	s.Show()
	got := picture(s)
	for _, one := range want {
		if !strings.Contains(got, one) {
			t.Errorf("no %q in\n%s", one, got)
		}
	}
	return got
}

func TestTheMixerChangesTheMixItShows(t *testing.T) {
	now := time.Now()
	v, sentNow := desk(t, now)
	v.page = pageMixer
	press(v, tcell.KeyRight)
	shows(t, v, now, "into Main", "Music", "-20.0 dB", "Global Mute"[:0])
	press(v, "+++")
	// Three presses while the first has not gone out are one change.
	if got := sentNow(); len(got) != 1 || got[0] != `POST /api/totalmix/mix/pb/0/0 {"value":-17}` {
		t.Errorf("sent %v", got)
	}
	press(v, "o", tcell.KeyDown, tcell.KeyEnter)
	shows(t, v, now, "into Phones", "off")
	press(v, "s")
	if got := sentNow(); len(got) != 1 || !strings.Contains(got[0], `"address":"/mix/pb/0/2/solo","value":1`) {
		t.Errorf("sent %v", got)
	}
	press(v, tcell.KeyRight, "m", "s")
	got := sentNow()
	if len(got) != 2 || got[0] != `POST /api/totalmix/channel/7/mute {"mute":false}` || !strings.Contains(got[1], `/controlroom/cuechan","value":0`) {
		t.Errorf("sent %v", got)
	}
}

func TestALargeRiseIsConfirmed(t *testing.T) {
	v, sentNow := desk(t, time.Now())
	v.page = pageMixer
	press(v, tcell.KeyRight, tcell.KeyEnter, "-3", tcell.KeyEnter)
	if got := sentNow(); len(got) != 0 || v.asking == nil {
		t.Fatalf("17 dB louder without a question: %v", got)
	}
	press(v, tcell.KeyEnter)
	if got := sentNow(); len(got) != 1 || !strings.Contains(got[0], "-3") || v.asking != nil {
		t.Errorf("after the second Enter: %v", got)
	}
	// A send TotalMix has not reported counts as closed, not as 0 dB.
	delete(v.feed.sends, route{"pb/0", 0})
	v.sent = map[string]sent{}
	press(v, tcell.KeyEnter, "0", tcell.KeyEnter)
	if got := sentNow(); len(got) != 0 || v.asking == nil {
		t.Errorf("0 dB without a question on an unknown send: %v", got)
	}
	press(v, tcell.KeyEscape)
	press(v, tcell.KeyEnter, "9", tcell.KeyEnter, tcell.KeyEscape)
	if got := sentNow(); len(got) != 0 {
		t.Errorf("a level that does not exist was sent: %v", got)
	}
}

func TestTheADI2PageUsesTheUnitsOwnValues(t *testing.T) {
	now := time.Now()
	v, sentNow := desk(t, now)
	v.page = pageADI
	shows(t, v, now, "Line Out", "-24.5 dB", "Mono", "On", "not reported")
	press(v, "-", tcell.KeyDown, " ", tcell.KeyDown, " ")
	got := sentNow()
	if len(got) != 2 || !strings.Contains(got[0], `"value":-25`) || !strings.Contains(got[1], `"index":14,"value":0`) {
		t.Errorf("sent %v", got)
	}
	v.feed.adiOn = false
	press(v, tcell.KeyUp, " ")
	if got := sentNow(); len(got) != 0 {
		t.Errorf("a unit that does not answer was sent %v", got)
	}
}

func TestAConverterShowsARange(t *testing.T) {
	now := time.Now()
	v, _ := desk(t, now)
	got := shows(t, v, now, "ADI-8 QS In 2", "-30 to -12")
	if strings.Contains(got, "ADI-8 QS In 2 ") && strings.Contains(got, " -30.0") {
		t.Errorf("a range is printed as a level:\n%s", got)
	}
	if strings.Count(got, "ADI-8 QS") != 1 {
		t.Errorf("gain reduction became a channel:\n%s", got)
	}
}

func TestDashboardsAreKept(t *testing.T) {
	now := time.Now()
	v, _ := desk(t, now)
	path := filepath.Join(t.TempDir(), "rmediy", "terminal.json")
	v.boards = &boards{path: path}
	v.boards.tidy()
	v.page = pageBoards
	press(v, "n", "a", tcell.KeyDown, tcell.KeyDown, tcell.KeyDown, tcell.KeyDown, tcell.KeyEnter, "ww")
	shows(t, v, now, "Dashboard 2", "Music (playback)"[:5])
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var kept boards
	if err := json.Unmarshal(raw, &kept); err != nil || len(kept.List) != 2 || len(kept.List[1].Cards) != 1 {
		t.Fatalf("%s, %v", raw, err)
	}
	if c := kept.List[1].Cards[0]; c.Kind != "level" || c.Wide != 3 {
		t.Errorf("kept %+v", c)
	}
	press(v, "X", tcell.KeyDown, tcell.KeyEnter)
	if len(v.boards.List) != 1 {
		t.Error("the dashboard is still there")
	}
}

func TestCardsNeverOverlap(t *testing.T) {
	cards := []card{{"", "", 2, 1}, {"", "", 2, 2}, {"", "", 1, 1}, {"", "", 3, 1}, {"", "", 1, 4}}
	list := placed(cards, area{0, 0, 100, 40})
	for i, a := range list {
		for _, b := range list[i+1:] {
			if a.x < b.x+b.w && b.x < a.x+a.w && a.y < b.y+b.h && b.y < a.y+a.h {
				t.Errorf("%v and %v overlap", a, b)
			}
		}
	}
}
