package watch

import (
	"github.com/n00bmax/RMEdiy/internal/config"
	"github.com/n00bmax/RMEdiy/internal/testkit"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/julienschmidt/httprouter"
	"github.com/n00bmax/RMEdiy/internal/store"
)

func TestAWatchSaysWhenOneSideStaysLouder(t *testing.T) {
	l := &watchList{list: []*watchState{{watch: LevelWatch{Name: "Main", Channel: []string{"out/6", "out/7"}, Kind: "balance", DB: 3, Seconds: 10}}}}
	now, s := time.Unix(1000, 0), l.list[0]
	run := func(seconds int, left, right float32) {
		for range seconds * 10 {
			now = now.Add(watchTick)
			l.look(now, true, map[string]float32{"out/6": 0, "out/7": 0}, map[string][2]float32{"out/6": {left, 0}, "out/7": {right, 0}})
		}
	}
	run(30, -20, -22)
	if s.active {
		t.Fatal("2 dB counted as more than 3")
	}
	run(14, -26, -20)
	if !s.active {
		t.Fatal("6 dB to the right went unnoticed")
	}
	run(14, -20, -20)
	if s.active {
		t.Fatal("it stayed on when both were equal")
	}
	run(14, -80, -95)
	if s.active {
		t.Error("a pause counted as one side being louder")
	}
	for _, bad := range []LevelWatch{{Name: "x", Channel: []string{"out/6"}, Kind: "balance", DB: 3, Seconds: 10},
		{Name: "x", Channel: []string{"out/6", "out/7"}, Kind: "balance", DB: -3, Seconds: 10}} {
		if bad.check() == nil {
			t.Errorf("%+v was accepted", bad)
		}
	}
}

func TestAWatchSaysWhenAChannelGoesSilent(t *testing.T) {
	l := &watchList{list: []*watchState{{watch: LevelWatch{Name: "TV", Channel: []string{"in/0", "in/1"}, Kind: "silent", DB: -60, Seconds: 5}}}}
	now := time.Unix(1000, 0)
	run := func(seconds int, online bool, left, right float32) {
		for range seconds * 10 {
			now = now.Add(watchTick)
			l.look(now, online, map[string]float32{"in/0": left, "in/1": right}, nil)
		}
	}
	s := l.list[0]
	run(20, true, -80, -20)
	if s.active {
		t.Fatal("silent while one side plays")
	}
	run(4, true, -80, -80)
	if s.active {
		t.Fatal("silent too early")
	}
	run(2, true, -80, -80)
	if !s.active {
		t.Fatal("not silent after its time")
	}
	run(1, false, -80, -80)
	if s.active || s.problem == "" {
		t.Error("a desk that does not answer counts as silent")
	}
	run(4, true, -80, -80)
	if s.active {
		t.Error("the time asleep counted as silence")
	}
	run(2, true, -80, -80)
	run(1, true, -20, -80)
	if s.active || len(l.events) != 4 {
		t.Errorf("active %v after %d events, want 4", s.active, len(l.events))
	}
}

func TestAWatchSaysWhenTheAverageStaysHigh(t *testing.T) {
	l := &watchList{list: []*watchState{{watch: LevelWatch{Name: "Main", Channel: []string{"out/6"}, Kind: "loud", DB: -20, Seconds: 10}}}}
	now, s := time.Unix(1000, 0), l.list[0]
	run := func(seconds int, db float32) {
		for range seconds * 10 {
			now = now.Add(watchTick)
			l.look(now, true, map[string]float32{"out/6": 0}, map[string][2]float32{"out/6": {db, 0}})
		}
	}
	run(2, -15) // a short loud passage
	run(20, -40)
	if s.active || len(l.events) > 0 {
		t.Fatal("two loud seconds counted as ten")
	}
	run(12, -15)
	if !s.active {
		t.Fatal("ten loud seconds went unnoticed")
	}
	run(30, -20.5)
	if !s.active {
		t.Error("it switched off just under the limit")
	}
	run(14, -30)
	if s.active {
		t.Error("it stayed on")
	}
	l.look(now, true, map[string]float32{"out/6": 0}, nil)
	if !strings.Contains(s.problem, "Network Remote") {
		t.Errorf("without an RMS the problem reads %q", s.problem)
	}
}

// A desk that went away is not a channel that got better.
func TestAWatchDoesNotRecoverByLosingTheDesk(t *testing.T) {
	l := &watchList{list: []*watchState{{watch: LevelWatch{Name: "x", Kind: "silent", Channel: []string{"in/0"}, DB: -60, Seconds: 1}}}}
	now := time.Unix(1000, 0)
	look := func(online bool, db float32) string {
		now = now.Add(600 * time.Millisecond)
		l.look(now, online, map[string]float32{"in/0": db}, nil)
		if len(l.events) == 0 {
			return ""
		}
		return l.events[len(l.events)-1].Text
	}
	for range 3 {
		look(true, -90)
	}
	if got := look(false, -90); !strings.Contains(got, "cannot be judged") {
		t.Errorf("the desk went away: %q", got)
	}
	look(true, -90)
	if l.list[0].active {
		t.Error("it was judged without looking for its whole time again")
	}
}

func TestWatchesAreSavedAndChecked(t *testing.T) {
	defer testkit.WithAuth(t, config.AuthConfig{Mode: config.AuthModeOpen}, "")()
	was, list := store.StatePath, All
	store.StatePath, All = filepath.Join(t.TempDir(), "state.json"), &watchList{}
	defer func() { store.StatePath, All = was, list }()
	post := func(body string) int {
		w := httptest.NewRecorder()
		r := httptest.NewRequest("POST", "http://127.0.0.1/api/watches", strings.NewReader(body))
		r.RemoteAddr = "127.0.0.1:1"
		APIWatchSave(w, r, nil)
		return w.Code
	}
	if code := post(`{"name":"TV","channels":["in/0"],"kind":"silent","db":-60,"seconds":30}`); code != 200 {
		t.Fatalf("saving gave %d", code)
	}
	for _, bad := range []string{`{"name":"","channels":["in/0"],"kind":"silent","db":-60,"seconds":30}`,
		`{"name":"x","channels":["../x"],"kind":"silent","db":-60,"seconds":30}`, `{"name":"x","channels":["in/0"],"kind":"loud","db":3,"seconds":30}`,
		`{"name":"x","channels":["in/0"],"kind":"loud","db":-3,"seconds":0}`, `{`} {
		if code := post(bad); code != 400 {
			t.Errorf("%s gave %d", bad, code)
		}
	}
	All = &watchList{}
	if err := All.load(); err != nil || len(All.list) != 1 {
		t.Fatalf("read back %d, %v", len(All.list), err)
	}
	w := httptest.NewRecorder()
	r := httptest.NewRequest("DELETE", "http://127.0.0.1/api/watches/x", nil)
	r.RemoteAddr = "127.0.0.1:1"
	APIWatchDelete(w, r, httprouter.Params{{Key: "id", Value: All.list[0].watch.ID}})
	if w.Code != 200 || len(All.list) != 0 {
		t.Errorf("deleting gave %d and left %d", w.Code, len(All.list))
	}
}
