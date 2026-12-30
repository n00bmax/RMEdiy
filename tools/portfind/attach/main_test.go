package main

import "testing"

func TestNearestSkipsFragments(t *testing.T) {
	full := []point{{0, 0}, {0, 100}, {100, 100}, {100, 0}}
	edge := []point{{0, 0}, {0, 100}, {10, 100}, {10, 0}}
	traces := []trace{
		{cx: 0.5, cy: 0.5, w: 0.1, h: 0.1, outline: edge},
		{cx: 0.5, cy: 0.5, w: 0.1, h: 0.01, outline: full},
		{cx: 0.51, cy: 0.5, w: 0.1, h: 0.1, outline: full},
	}
	if got := nearest(traces, 0.5, 0.5, 0.1, 0.1); got != &traces[2] {
		t.Fatalf("took %+v, want the whole outline", got)
	}
	if got := nearest(traces[:2], 0.5, 0.5, 0.1, 0.1); got != nil {
		t.Fatalf("took the fragment %+v", got)
	}
}
