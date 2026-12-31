package main

import (
	"fmt"
	"testing"
)

func TestTheTerminalKeepsTheLastMessages(t *testing.T) {
	var l logRing
	for i := range logKeep + 10 {
		fmt.Fprintf(&l, "line %d\n", i)
	}
	fmt.Fprint(&l, "half")
	got := l.lines()
	if len(got) != logKeep || got[0] != "line 10" || got[len(got)-1] != fmt.Sprintf("line %d", logKeep+9) {
		t.Errorf("%d lines from %q to %q", len(got), got[0], got[len(got)-1])
	}
}

func TestTheTerminalFindsItsOwnServer(t *testing.T) {
	for in, want := range map[string]string{"0.0.0.0": "http://127.0.0.1:3333", "": "http://127.0.0.1:3333", "::": "http://127.0.0.1:3333",
		"192.0.2.4": "http://192.0.2.4:3333", "::1": "http://[::1]:3333"} {
		if got := localAddress(in, "3333"); got != want {
			t.Errorf("%q gives %s, want %s", in, got, want)
		}
	}
}
