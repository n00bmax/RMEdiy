package audio

import (
	"fmt"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/n00bmax/RMEdiy/audiocap"
	"github.com/n00bmax/RMEdiy/internal/config"
	"github.com/n00bmax/RMEdiy/internal/hub"
	"github.com/n00bmax/RMEdiy/internal/measure"
	"github.com/n00bmax/RMEdiy/internal/testkit"
	"github.com/n00bmax/RMEdiy/internal/totalmix"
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
		APILoopbacksSave(w, r, nil)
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

func ep(wave, name, device string, render, active bool) audiocap.Endpoint {
	return audiocap.Endpoint{ID: wave + name + device, Name: name, Device: device, Render: render, Active: active,
		Path: `{2}.\\?\usb#x\mfacewave` + wave}
}

func TestAudioBlocksFindTheChannelsOfARenamedDevice(t *testing.T) {
	const ufx, adi = "RME UFX+ USB 3.0", "RME ADI-2 Pro"
	all := []audiocap.Endpoint{
		ep("005_48", "Speakers", ufx, true, true), ep("005_44", "MADI (33-40)", ufx, true, false),
		ep("029_48", "Analog (9+10)", ufx, true, true),
		ep("027_48", "AES", adi, true, true), ep("027_44", "AES", ufx, true, false),
		ep("028_48", "Speakers", ufx, true, true), // nothing says what this carries
		ep("031_48", "ADAT (1-8)", ufx, false, true),
		ep("007_48", "MADI (1-8)", ufx, true, true), ep("007_44", "MADI (49-56)", ufx, true, false), // two answers
	}
	s := totalmix.New(config.TotalMixConfig{Enabled: true})
	s.TestFeed("/output/14/loopback", []interface{}{float32(0)})
	got := map[string]int{}
	for _, b := range audioBlocks(all, "Fireface UFX+", true) {
		got[b.key(0, s)] = b.count
	}
	want := map[string]int{"pb/62": 8, "pb/8": 2, "in/14": 8}
	if len(got) != len(want) {
		t.Fatalf("got %v, want %v", got, want)
	}
	for k, n := range want {
		if got[k] != n {
			t.Errorf("%s: got %d channels, want %d", k, got[k], n)
		}
	}
	for _, b := range audioBlocks(all, "Fireface UFX+", false) {
		if b.side == "in" {
			t.Error("an input was offered with inputs switched off")
		}
	}
	if n := len(audioBlocks(all, "Fireface UCX II", true)); n != 0 {
		t.Errorf("a device whose layout is not known got %d blocks", n)
	}
}

func TestAPageGetsOnlyTheAudioItShows(t *testing.T) {
	h := hub.New(0)
	bands, phase, same, none := h.Join(hub.Options{}), h.Join(hub.Options{}), h.Join(hub.Options{}), h.Join(hub.Options{})
	bands.Show(hub.Shown{Cells: measure.Cells{Bands: []string{"pb/0"}}})
	phase.Show(hub.Shown{Cells: measure.Cells{Phase: []string{"pb/2,pb/3"}}})
	same.Show(hub.Shown{Cells: measure.Cells{Phase: []string{"pb/2,pb/3"}}})
	f := audioFrame{Reading: measure.Reading{Bands: map[string][]float64{"pb/0": {-20}}, Phase: map[string]measure.PhaseReading{"pb/2,pb/3": {Points: []int{77, 78}}}}}
	h.Feed(hub.Feed{Name: hub.Audio, PerPage: true, Wants: func(_ hub.Options, s hub.Shown) bool { return s.Any() },
		Data: func(r hub.Shown) interface{} { return f.Only(r) }})
	h.Invalidate(hub.Audio)
	h.Flush(time.Now())
	if len(none.Frames()) != 0 {
		t.Error("a page that shows no audio was sent some")
	}
	got := func(c *hub.Client) string {
		select {
		case b := <-c.Frames():
			return string(b)
		default:
			return ""
		}
	}
	if s := got(bands); !strings.Contains(s, `"pb/0":[-20]`) || strings.Contains(s, "pb/2") {
		t.Errorf("the spectrum page got %s", s)
	}
	one, two := got(phase), got(same)
	if !strings.Contains(one, "[77,78]") || strings.Contains(one, "pb/0") || one != two {
		t.Errorf("the phase pages got %s and %s", one, two)
	}
}

func TestWhatIsMeasuredStaysWhenMoreIsAsked(t *testing.T) {
	list := func(from, n int) (out []string) {
		for i := range n {
			out = append(out, fmt.Sprintf("pb/%d", from+i))
		}
		return out
	}
	had, left := admit(hub.Shown{}, hub.Shown{Cells: measure.Cells{Bands: list(10, 6)}})
	if len(had.Bands) != 6 || left != nil {
		t.Fatalf("%v, left out %v", had.Bands, left)
	}
	now, left := admit(had, hub.Shown{Cells: measure.Cells{Bands: append(list(0, 5), list(10, 6)...)}})
	if !slices.Equal(now.Bands[:6], had.Bands) || len(now.Bands) != audioMaxBands || !slices.Equal(left, []string{"pb/2", "pb/3", "pb/4"}) {
		t.Errorf("%v, left out %v", now.Bands, left)
	}
	if now, _ = admit(now, hub.Shown{Cells: measure.Cells{Bands: list(0, 5)}}); len(now.Bands) != 5 {
		t.Errorf("after the first page closed: %v", now.Bands)
	}
}

func TestAPairNeedsTwoChannelsOfOneDevice(t *testing.T) {
	cell := loopbackMap{"out/0": "out/14"}.cell("out/0,out/14")
	if at := measure.CellChannels(cell, []string{"out/14", "out/15"}); at != nil {
		t.Errorf("two outputs measured on one channel became the pair %v", at)
	}
	if at := measure.CellChannels("out/14,out/15", []string{"out/14", "out/15"}); len(at) != 2 {
		t.Errorf("a real pair gave %v", at)
	}
	// Nothing is known about loopback on the first inputs, so that device has no channels yet.
	s := totalmix.New(config.TotalMixConfig{Enabled: true})
	got := audioDevices([]audioBlock{{side: "in", first: 0, count: 2}, {side: "pb", first: 8, count: 2}}, s)
	if len(got) != 1 || len(got[0]) != 2 {
		t.Errorf("devices: %v", got)
	}
}

func TestAMacHasTheWholeInterfaceInOneDevice(t *testing.T) {
	mac := func(uid, name string, render bool, first, count, total int) audiocap.Endpoint {
		return audiocap.Endpoint{ID: fmt.Sprint(uid, render, first), Path: uid, Device: name, Render: render, Active: true, First: first, Count: count, Total: total}
	}
	const ufx = "Fireface UFX+ (23812345)"
	one := []audiocap.Endpoint{
		mac("built-in", "MacBook Pro Speakers", true, 0, 2, 2),
		mac("a", ufx, false, 0, 94, 94), mac("a", ufx, true, 0, 30, 94), mac("a", ufx, true, 30, 64, 94),
	}
	got := audioBlocks(one, "Fireface UFX+", true)
	if len(got) != 3 || got[0].side != "in" || got[0].count != 94 || got[2].side != "pb" || got[2].first != 30 || got[2].count != 64 {
		t.Fatalf("got %+v", got)
	}
	if got[2].key(2, nil) != "pb/32" {
		t.Errorf("the third MADI channel is %q", got[2].key(2, nil))
	}
	for _, b := range audioBlocks(one, "Fireface UFX+", false) {
		if b.side != "pb" {
			t.Error("an input was offered with inputs switched off")
		}
	}
	for what, all := range map[string][]audiocap.Endpoint{
		"another number of channels": {mac("a", ufx, true, 0, 24, 24)},
		"two interfaces":             {mac("a", ufx, true, 0, 94, 94), mac("b", "Fireface UFX+ (2)", true, 0, 94, 94)},
	} {
		if n := len(audioBlocks(all, "Fireface UFX+", true)); n != 0 {
			t.Errorf("%s: %d blocks, want none", what, n)
		}
	}
}
