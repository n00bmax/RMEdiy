package audio

import (
	"testing"
	"time"
)

func TestASIOInputsAreNamedForTheUnitTotalMixShows(t *testing.T) {
	b, ok := asioBlock("Fireface UFX+ (2)")
	if !ok || len(b.ASIO) != 94 || b.count != 94 || b.side != "in" {
		t.Fatalf("got %d channels, %v", len(b.ASIO), ok)
	}
	for at, want := range map[int]string{0: "Analog 1 (2)", 11: "Analog 12 (2)", 12: "AES 1 (2)", 14: "ADAT 1 (2)", 29: "ADAT 16 (2)", 30: "MADI 1 (2)", 93: "MADI 64 (2)"} {
		if b.ASIO[at] != want {
			t.Errorf("channel %d is %q, want %q", at, b.ASIO[at], want)
		}
	}
	for _, device := range []string{"", "Fireface UFX+", "Fireface UCX II (1)"} {
		if _, ok := asioBlock(device); ok {
			t.Errorf("%q was taken", device)
		}
	}
}

func TestInputsAreMeasuredOnce(t *testing.T) {
	asio, _ := asioBlock("Fireface UFX+ (1)")
	win := audioBlock{side: "in"}
	win.ID = "win"
	play := audioBlock{side: "pb"}
	play.ID = "play"
	all, now := []audioBlock{play, win, asio}, time.Now()
	ids := func(list []audioBlock) (out string) {
		for _, b := range list {
			out += b.ID + " "
		}
		return out
	}
	if got := ids(insteadOf(all, nil, now)); got != "play "+asio.ID+" " {
		t.Errorf("with ASIO: %s", got)
	}
	failed := map[string]time.Time{asio.ID: now.Add(time.Second)}
	if got := ids(insteadOf(all, failed, now)); got != "play win " {
		t.Errorf("after ASIO failed: %s", got)
	}
	if len(all) != 3 {
		t.Error("the list itself was changed")
	}
}
