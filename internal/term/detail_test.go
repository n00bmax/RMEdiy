package term

import (
	"strings"
	"testing"
	"time"

	"github.com/gdamore/tcell/v2"
)

func TestDetailReadingsAndFallback(t *testing.T) {
	now := time.Now()
	v := example(now)
	s := newScreen(t, 80, 12)
	draw := func(at time.Time) string {
		v.draw(s, at)
		s.Show()
		return picture(s)
	}
	toggle := tcell.NewEventKey(tcell.KeyRune, 'v', tcell.ModNone)
	draw(now)
	v.key(toggle)
	v.feed.levels["pb/0"] = -18.1
	v.feed.levels["pb/1"] = -24.2
	got := draw(now.Add(50 * time.Millisecond))
	for _, part := range []string{"RMS   Peak   Hold", "-20.4  -18.1  -12.3", "-22.0  -24.2  -15.0", "v bridge"} {
		if !strings.Contains(got, part) {
			t.Fatalf("missing %q in\n%s", part, got)
		}
	}
	if got = draw(now.Add(stale)); strings.Contains(got, "-20.4") || !strings.Contains(got, "-18.1  -12.3") {
		t.Fatalf("stale RMS\n%s", got)
	}
	s.SetSize(59, 10)
	if got = draw(now); !strings.Contains(got, "detail needs") {
		t.Fatal(got)
	}
	s.SetSize(80, 12)
	if got = draw(now); !strings.Contains(got, "v bridge") {
		t.Fatal(got)
	}
	v.key(toggle) // the bridge
	v.key(toggle)
	if got = draw(now); !strings.Contains(got, "v detail") {
		t.Fatal(got)
	}
}

func TestDetailKeepsStereoTogether(t *testing.T) {
	list := []cell{{keys: []string{"a", "b"}}, {keys: []string{"c"}}, {keys: []string{"d", "e"}}, {keys: []string{"f", "g"}}}
	for lines := 2; lines <= 9; lines++ {
		for at := range list {
			for _, mixer := range []bool{true, false} {
				first, end := detailWindow(list, lines, at, mixer)
				count := 0
				for _, c := range list[first:end] {
					count += len(c.keys)
				}
				if count > lines || at < first || at >= end {
					t.Errorf("%d lines at %d, mixer %t shows [%d,%d) in %d lines", lines, at, mixer, first, end, count)
				}
			}
		}
	}
}

func TestDetailMixerSelectionAndRouting(t *testing.T) {
	now := time.Now()
	v, calls := desk(t, now)
	v.page, v.mixRow = pageMixer, 1
	v.key(tcell.NewEventKey(tcell.KeyRune, 'v', tcell.ModNone))
	v.feed.controls["/globalmute"] = 0
	shows(t, v, now, "Playback into Main", "-20.0", "Global Mute", "Send dB", "RMS   Peak   Hold")
	v.mix = 2
	shows(t, v, now, "into Phones", "off")
	v.mixRow = 2
	shows(t, v, now, "Gain dB", "M C", "Main")
	if len(calls()) != 0 {
		t.Error("changing the layout sent a mixer command")
	}
}
