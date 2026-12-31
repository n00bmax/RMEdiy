package main

import (
	"github.com/n00bmax/RMEdiy/internal/hub"
	"github.com/n00bmax/RMEdiy/internal/testkit"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/n00bmax/RMEdiy/internal/config"
	"github.com/n00bmax/RMEdiy/internal/measure"
)

func TestAnOutputIsMeasuredWhereItIsAssigned(t *testing.T) {
	l := loopbackMap{"out/0": "out/30", "out/1": "out/31", "out/9": "in/99"}
	shown := hub.Shown{Cells: measure.Cells{Bands: []string{"out/0", "out/30"}, Sides: []string{"out/0,out/1", "pb/0,pb/1"}}}
	want := l.sources(shown)
	if !slices.Equal(want.Bands, []string{"out/30"}) || !slices.Equal(want.Sides, []string{"out/30,out/31", "pb/0,pb/1"}) {
		t.Errorf("measures %v", want)
	}
	f := l.name(audioFrame{Reading: measure.Reading{Bands: map[string][]float64{"out/30": {-20}},
		Sides: map[string]measure.SidesReading{"out/30,out/31": {LL: 1}}}}, shown)
	if len(f.Bands) != 2 || f.Bands["out/0"][0] != -20 || f.Sides["out/0,out/1"].LL != 1 || len(f.Sides) != 1 {
		t.Errorf("named %+v", f)
	}
	// in/99 cannot be measured, so neither can out/9.
	if got := l.keys([]string{"out/30", "out/31", "out/9"}); !slices.Equal(got, []string{"out/0", "out/1", "out/30", "out/31"}) {
		t.Errorf("offers %v", got)
	}
	if got := loopbackMap(nil).sources(shown); len(got.Bands) != 2 {
		t.Errorf("with nothing assigned: %v", got)
	}
}

func TestAssignedLoopbacksAreKeptAndChecked(t *testing.T) {
	defer testkit.WithAuth(t, config.AuthConfig{Mode: config.AuthModeAPIKey}, "a-key")()
	defer testkit.WithStateFile(t)()
	defer func() { loopbacks = nil }()
	put := func(body, key string, want int) {
		t.Helper()
		r := httptest.NewRequest("PUT", "/api/audio/loopbacks", strings.NewReader(body))
		if key != "" {
			r.Header.Set("X-RMEdiy-Key", key)
		}
		w := httptest.NewRecorder()
		APIAudioLoopbacksSave(w, r, nil)
		if w.Code != want {
			t.Errorf("%s gave %d, want %d: %s", body, w.Code, want, w.Body)
		}
	}
	one := func(output, source string) string {
		return `{"loopbacks":[{"output":"` + output + `","source":"` + source + `"}]}`
	}
	put(one("out/0", "out/30"), "", 401)
	put(one("out/0", "out/30"), "a-key", 200)
	for _, bad := range []string{`{}`, one("in/0", "out/30"), one("out/0", "out/0"), one("out/0", "pb/3"), one("out/0", "out/x"),
		`{"loopbacks":[{"output":"out/0","source":"out/30"},{"output":"out/30","source":"out/14"}]}`,
		`{"loopbacks":[{"output":"out/0","source":"out/30"},{"output":"out/0","source":"out/14"}]}`} {
		put(bad, "a-key", 400)
	}
	loopbacks = nil
	loadLoopbacks()
	if currentLoopbacks()["out/0"] != "out/30" {
		t.Errorf("after a restart: %v", currentLoopbacks())
	}
}
