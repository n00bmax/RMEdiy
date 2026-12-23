package main

import "testing"

// A bus TotalMix numbers from 0 cannot have a hole in it, so a channel
// arriving at index 11 proves 0..10 are there whether or not anything has
// been said about them. Before this the mixer showed outputs 1-8 and then
// 15-24, which reads as RMEdiy losing channels rather than as a desk with
// nothing routed through six of them.
func TestAChannelFillsTheGapBelowIt(t *testing.T) {
	s := testService("global")
	if _, created := s.ensureCreated("out", 11); !created {
		t.Fatal("out/11 should have been created")
	}
	for i := 0; i <= 11; i++ {
		id, err := channelIDFor("out", i)
		if err != nil {
			t.Fatalf("channelIDFor(out, %d): %v", i, err)
		}
		if _, ok := s.channels[id]; !ok {
			t.Fatalf("out/%d is missing: a bus numbered from 0 has no holes", i)
		}
	}
	// Only that bus, and only below. An output at 11 says nothing about
	// the inputs, and nothing about output 12 either.
	id, err := channelIDFor("out", 12)
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := s.channels[id]; ok {
		t.Fatal("out/12 was invented: nothing has mentioned it")
	}
}

// The fill must not overwrite a channel that already carries a real name,
// which is the trap Restore hit: a generated name that wins permanently.
func TestTheGapFillLeavesAnExistingChannelAlone(t *testing.T) {
	s := testService("global")
	ch, _ := s.ensureCreated("out", 3)
	ch.Name = "Main"
	s.ensureCreated("out", 9)
	id, _ := channelIDFor("out", 3)
	if got := s.channels[id].Name; got != "Main" {
		t.Fatalf("out/3 is now %q, want it left as Main", got)
	}
}
