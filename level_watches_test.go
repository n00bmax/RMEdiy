package main

import (
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/julienschmidt/httprouter"
	"github.com/n00bmax/RMEdiy/internal/store"
)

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
	was, list := store.StatePath, levelWatches
	store.StatePath, levelWatches = filepath.Join(t.TempDir(), "state.json"), &watchList{}
	defer func() { store.StatePath, levelWatches = was, list }()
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
	levelWatches = &watchList{}
	if err := levelWatches.load(); err != nil || len(levelWatches.list) != 1 {
		t.Fatalf("read back %d, %v", len(levelWatches.list), err)
	}
	w := httptest.NewRecorder()
	r := httptest.NewRequest("DELETE", "http://127.0.0.1/api/watches/x", nil)
	r.RemoteAddr = "127.0.0.1:1"
	APIWatchDelete(w, r, httprouter.Params{{Key: "id", Value: levelWatches.list[0].watch.ID}})
	if w.Code != 200 || len(levelWatches.list) != 0 {
		t.Errorf("deleting gave %d and left %d", w.Code, len(levelWatches.list))
	}
}
