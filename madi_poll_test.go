package main

import (
	"testing"
	"time"
)

// Each converter gets a turn of its own, and every one is asked once a second.
func TestMADIStatusTurnsAreSpreadOut(t *testing.T) {
	turn := madiStatusTurn{devs: []MADIDevice{{ModelID: 0x41}, {ModelID: 0x63}}, gap: 500 * time.Millisecond}
	start := time.Now()
	asked := map[int]int{}
	for ms := 0; ms < 4000; ms += 50 {
		if d, due := turn.next(start.Add(time.Duration(ms) * time.Millisecond)); due {
			asked[d.ModelID]++
		}
	}
	if asked[0x41] != 4 || asked[0x63] != 4 {
		t.Fatalf("in four seconds the units were asked %v times, want 4 each", asked)
	}
}

func TestMADIStatusWaitTakesTheRightAnswer(t *testing.T) {
	answered := make(chan string, 2)
	answered <- "99/0"
	answered <- "65/4"
	began := time.Now()
	if !waitForMADIStatus(answered, "65/4", nil) || time.Since(began) > 200*time.Millisecond {
		t.Fatal("the wait did not end with the answer")
	}
	if len(answered) != 0 {
		t.Fatal("another unit's answer ended the wait")
	}
	stop := make(chan struct{})
	close(stop)
	if waitForMADIStatus(answered, "65/4", stop) {
		t.Fatal("stop did not end the wait")
	}
}
