package main

import (
	"testing"
	"time"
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
