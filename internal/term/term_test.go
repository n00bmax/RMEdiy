package term

import (
	"math"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/gdamore/tcell/v2"
)

func picture(s tcell.SimulationScreen) string {
	cells, w, h := s.GetContents()
	var b strings.Builder
	for y := range h {
		line := ""
		for x := range w {
			line += string(cells[y*w+x].Runes)
		}
		b.WriteString(strings.TrimRight(line, " ") + "\n")
	}
	return b.String()
}

func newScreen(t *testing.T, w, h int) tcell.SimulationScreen {
	t.Helper()
	s := tcell.NewSimulationScreen("UTF-8")
	if err := s.Init(); err != nil {
		t.Fatal(err)
	}
	s.SetSize(w, h)
	t.Cleanup(s.Fini)
	return s
}

func example(now time.Time) *view {
	f := newFeed()
	for _, m := range []string{
		`{"type":"status","data":{"totalmix":{"online":true,"device":"Fireface UFX+"},"audio":{"built":true,"enabled":true,"channels":["pb/0","pb/1"],"devices":[["pb/0","pb/1"]],"bands":[100,1000,10000]}}}`,
		`{"type":"channels","data":[{"key":"pb/0","name":"Music","bus":"pb","index":0},{"key":"pb/1","name":"Playback 2","bus":"pb","index":1},{"key":"out/0","name":"Main","bus":"out","index":0}]}`,
		`{"type":"controls","data":[{"address":"/playback/0/stereo","value":1},{"address":"/status/device","value":0}]}`,
		`{"type":"meters","data":{"pb/0":-12.3,"pb/1":-15,"out/0":-120}}`,
		`{"type":"rms","data":{"pb/0":[-20.4,-12.3],"pb/1":[-22,-15]}}`,
		`{"type":"audio","data":{"bands":{"pb/0":[-30,-20,-60],"pb/1":[-10,-40,-60]},"sides":{"pb/0,pb/1":{"ll":0.01,"rr":0.01,"lr":0.005}}}}`,
	} {
		f.take([]byte(m), now)
	}
	f.trouble = ""
	return newView(f)
}

func TestAPairIsOneRowAndSilenceIsLeftOut(t *testing.T) {
	now, s := time.Now(), newScreen(t, 100, 12)
	v := example(now)
	v.draw(s, now)
	s.Show()
	got := picture(s)
	for _, want := range []string{"Fireface UFX+", "Music", "-20.4  -12.3"} {
		if !strings.Contains(got, want) {
			t.Errorf("no %q in\n%s", want, got)
		}
	}
	for _, not := range []string{"Playback 2", "Main"} {
		if strings.Contains(got, not) {
			t.Errorf("%q should not be there:\n%s", not, got)
		}
	}
}

func TestTheAnalyserAsksOnlyForWhatItShows(t *testing.T) {
	now, s := time.Now(), newScreen(t, 100, 30)
	v := example(now)
	v.draw(s, now)
	if len(v.feed.want.Bands) != 0 {
		t.Errorf("the meters ask for a spectrum: %v", v.feed.want)
	}
	v.page = 1
	for i := range 60 {
		v.draw(s, now.Add(time.Duration(i)*5*time.Millisecond))
	}
	s.Show()
	if w := v.feed.want; strings.Join(w.Bands, " ") != "pb/0 pb/1" || strings.Join(w.Sides, " ") != "pb/0,pb/1" {
		t.Errorf("asked for %+v", w)
	}
	got := picture(s)
	for _, want := range []string{"Spectrum · Music (playback)", "+0.5", "centre", "10k"} {
		if !strings.Contains(got, want) {
			t.Errorf("no %q in\n%s", want, got)
		}
	}
	if low := decibels(v.bands["pb/0,pb/1"][0]); math.Abs(low+10) > 1 {
		t.Errorf("the lowest band shows %.1f, want the louder side's -10", low)
	}
}

// Each measurement has its own clock, and no two bands share a held peak.
func TestAnalyserForgetsWhatStopped(t *testing.T) {
	now, s := time.Now(), newScreen(t, 100, 30)
	v := example(now)
	v.page = 1
	v.draw(s, now)
	now = now.Add(2 * time.Second)
	v.feed.take([]byte(`{"type":"audio","data":{"bands":{"pb/0":[-30,-20,-60],"pb/1":[-10,-40,-60]}}}`), now)
	v.draw(s, now)
	s.Show()
	if got := picture(s); strings.Contains(got, "+0.5") || !strings.Contains(got, "Not measured now.") {
		t.Errorf("a correlation from two seconds ago:\n%s", got)
	}
	v.feed.audio.Devices = [][]string{{"pb/0"}, {"pb/1"}}
	v.draw(s, now)
	if w := v.feed.want; len(w.Sides) != 0 || len(w.Loud) != 0 {
		t.Errorf("two devices are compared: %+v", w)
	}
	v.feed.audio.Bands = make([]float64, 31)
	v.feed.frame.Bands = map[string][]float64{"pb/12": append([]float64{0}, make([]float64, 30)...), "pb/1": make([]float64, 31)}
	for i := range 31 {
		v.feed.frame.Bands["pb/1"][i] = -60
	}
	for _, key := range []string{"pb/12", "pb/1"} {
		v.spectrum(s, area{0, 0, 100, 12}, cell{keys: []string{key}}, true, now, 1)
	}
	if top := v.peaks["pb/1 band 20"].db; top > -50 {
		t.Errorf("a quiet band holds another one's peak of %.1f", top)
	}
}

func TestItDrawsInAnySize(t *testing.T) {
	now := time.Now()
	for _, size := range [][2]int{{1, 1}, {10, 3}, {30, 6}, {60, 12}, {300, 90}} {
		s, v := newScreen(t, size[0], size[1]), example(now)
		for v.page = range pages {
			v.draw(s, now)
		}
	}
}

func TestLoudnessCountsEachTenthOnce(t *testing.T) {
	l := &loudness{}
	l.add(loud{Run: 1, N: 5, Blocks: []float64{0, 0, 0, 0, 0}, Peaks: []float64{0, 0, 0, 0, 0}})
	for n := 6; n < 60; n++ {
		r := loud{Run: 1, N: n, Blocks: []float64{-23, -23, -23, -23, -23}, Peaks: []float64{-9, -9, -9, -9, -9}}
		if n == 6 { // four of the five were there before
			r.Blocks, r.Peaks = []float64{0, 0, 0, 0, -23}, []float64{0, 0, 0, 0, -9}
		}
		l.add(r)
		l.add(r)
	}
	if got := l.integrated(); math.Abs(got+23) > 0.01 || l.peak != -9 || l.blocks.count() != 51 {
		t.Errorf("%.2f LUFS, peak %.1f, %d blocks", got, l.peak, l.blocks.count())
	}
}

func TestAnAddress(t *testing.T) {
	for in, want := range map[string]string{
		"192.0.2.10":                 "ws://192.0.2.10:3333/ws?delta=1",
		"http://192.0.2.10:4000/x":   "ws://192.0.2.10:4000/ws?delta=1",
		"https://rmediy.example.org": "wss://rmediy.example.org/ws?delta=1",
	} {
		if got, err := socketURL(in); err != nil || got != want {
			t.Errorf("%s: %s, %v", in, got, err)
		}
	}
	if _, err := socketURL("ftp://x"); err == nil {
		t.Error("ftp was taken")
	}
}

// With RMEDIY_LOOK set to an address this prints what the terminal shows of it.
func TestLook(t *testing.T) {
	at := os.Getenv("RMEDIY_LOOK")
	if at == "" {
		t.Skip("RMEDIY_LOOK is not set")
	}
	address, err := socketURL(at)
	if err != nil {
		t.Fatal(err)
	}
	s, v := newScreen(t, 130, 36), newView(newFeed())
	v.client = newClient(address, "")
	v.mixRow = 1
	go v.feed.run(address, "", make(chan struct{}))
	for v.page = range v.pageCount() {
		for range 90 {
			v.draw(s, time.Now())
			time.Sleep(33 * time.Millisecond)
		}
		s.Show()
		t.Log("\n" + picture(s))
	}
}
