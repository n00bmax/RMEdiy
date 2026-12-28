package main

import "testing"

func TestTheReceivedListLeavesOutLevels(t *testing.T) {
	got := withoutLevels([]OSCLogEntry{{Address: "/level/in/3"}, {Address: "/"}, {Address: "/1/level4Left"},
		{Address: "/output/2/volume"}, {Address: "/input/0/autolevel/enable"}})
	if len(got) != 2 || got[0].Address != "/output/2/volume" || got[1].Address != "/input/0/autolevel/enable" {
		t.Errorf("kept %v", got)
	}
}
