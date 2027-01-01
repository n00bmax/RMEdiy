package term

import (
	"strings"
	"testing"
	"time"
)

func TestTheBridgeStandsUpright(t *testing.T) {
	now, s := time.Now(), newScreen(t, 80, 20)
	v := example(now)
	press(v, "vv")
	v.draw(s, now)
	s.Show()
	got := picture(s)
	for _, want := range []string{"1–1 of 1", "-12.3", "-20.4", "Music", "v compact", "-60"} {
		if !strings.Contains(got, want) {
			t.Errorf("no %q in\n%s", want, got)
		}
	}
	// Too small for it: the rows, and a word why.
	s.SetSize(80, 9)
	v.draw(s, now)
	s.Show()
	if got := picture(s); !strings.Contains(got, "more room") || !strings.Contains(got, "Music") {
		t.Errorf("%s", got)
	}
	press(v, "v")
	if v.tall || v.detail {
		t.Error("the third press should lead back to the rows")
	}
}

func TestAStereoOutputStandsAtBothPlaces(t *testing.T) {
	pair := &cell{keys: []string{"out/4", "out/5"}}
	at := func(list []speaker) map[string]string {
		got := map[string]string{}
		for _, o := range bothSides(list) {
			got[o.role] = strings.Join(o.cell.keys, ",")
		}
		return got
	}
	if got := at([]speaker{{role: "SL", cell: pair}}); got["SL"] != "out/4" || got["SR"] != "out/5" {
		t.Errorf("%v", got)
	}
	if got := at([]speaker{{role: "SL", cell: pair, swap: true}}); got["SL"] != "out/5" || got["SR"] != "out/4" {
		t.Errorf("swapped: %v", got)
	}
	mono := &cell{keys: []string{"out/9"}}
	if got := at([]speaker{{role: "L", cell: pair}, {role: "R", cell: mono}}); got["L"] != "out/4" || got["R"] != "out/9" || len(got) != 2 {
		t.Errorf("another output is the right speaker: %v", got)
	}
}

func TestTheChosenChannelFillsTheAnalyser(t *testing.T) {
	now, s := time.Now(), newScreen(t, 100, 30)
	v := example(now)
	v.feed.take([]byte(`{"type":"audio","data":{"loud":{"pb/0,pb/1":{"run":1,"n":4,"b":[-23,-23,-23,-23],"p":[-6,-6,-6,-6]}}}}`), now)
	v.page, v.mixRow = pageMixer, 1
	v.draw(s, now)
	press(v, "i")
	if v.page != pageAnalyser || v.chosen != "pb/0,pb/1" {
		t.Fatalf("page %d, %q", v.page, v.chosen)
	}
	press(v, "v")
	v.draw(s, now)
	s.Show()
	if got := picture(s); strings.Contains(got, "Momentary") || !strings.Contains(got, "LUFS") || !strings.Contains(got, "Spectrum · Music") {
		t.Errorf("%s", got)
	}
	// An output that nobody measures is not exchanged for another channel.
	v.page, v.mixRow = pageMixer, 2
	v.draw(s, now)
	press(v, "i")
	if v.page != pageMixer {
		t.Error("it should have stayed, with a word why")
	}
}

func TestNamesBreakWhereTheyCan(t *testing.T) {
	for name, want := range map[string][2]string{"Main": {"Main", ""}, "Front(AV) L": {"Front", "(AV) L"}, "Subwoofer": {"Subwoofe", "r"}} {
		if a, b := twoLines(name, 8); a != want[0] || b != want[1] {
			t.Errorf("%s: %q %q", name, a, b)
		}
	}
}
