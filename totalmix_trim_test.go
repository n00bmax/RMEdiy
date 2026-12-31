package main

import (
	"context"
	"github.com/n00bmax/RMEdiy/internal/testkit"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/n00bmax/RMEdiy/internal/config"
	"github.com/n00bmax/RMEdiy/internal/tmremote"
	"github.com/n00bmax/RMEdiy/internal/totalmix"
)

func TestTrimGoesIntoTheMirrorAndUndo(t *testing.T) {
	s := totalmix.NewTest(config.TotalMixModeGlobal)
	for address, db := range map[string]float32{"/mix/pb/62/0/fader": -4, "/mix/pb/62/2/fader": -10, "/mix/pb/62/4/fader": 0} {
		s.TestFeed(address, []interface{}{db})
	}
	store := &undoStore{}
	rec := &undoRecorder{store: store, page: "p", step: "drag", label: "Trim Spotify"}
	// Output 5 is the right side of a pair, output 4 is set to No Trim.
	shown := s.Recorded(rec).KeepTrimmed("pb", 62, map[int]float32{0: -6, 2: -12, 4: 0, 5: -6})
	if len(shown) != 3 || shown[0] != -6 {
		t.Errorf("shown %v", shown)
	}
	if len(s.Numbers(func(a string) bool { return a == "/mix/pb/62/5/fader" })) > 0 {
		t.Error("an address TotalMix never sent was added")
	}
	s.Recorded(rec).KeepTrimmed("pb", 62, map[int]float32{0: -9, 2: -15, 4: 0})
	steps := store.pages["p"].undo
	if len(steps) != 1 || len(steps[0].changed()) != 2 {
		t.Fatalf("a drag gave %d steps", len(steps))
	}
	for _, e := range steps[0].changed() {
		if e.From != map[string]float64{"/mix/pb/62/0/fader": -4, "/mix/pb/62/2/fader": -10}[e.Address] || e.To != e.From-5 {
			t.Errorf("undo of %s goes from %v back to %v", e.Address, e.To, e.From)
		}
	}
}

func TestTrimIsRefusedWithoutADesk(t *testing.T) {
	s := totalmix.NewTest(config.TotalMixModeGlobal)
	if _, err := s.Trim(context.Background(), "pb/62", -2, ""); err != totalmix.ErrAway {
		t.Errorf("a sleeping desk: %v", err)
	}
	s.TestOnline(true)
	if _, err := s.Trim(context.Background(), "out/6", -2, ""); err == nil {
		t.Error("an output was trimmed")
	}
	if _, err := s.Trim(context.Background(), "pb/62", -2, ""); err != tmremote.ErrNoSession {
		t.Errorf("without the Network Remote: %v", err)
	}
	defer testkit.WithAuth(t, config.AuthConfig{Mode: config.AuthModeAPIKey}, "a-key")()
	w := httptest.NewRecorder()
	APITotalMixTrim(w, httptest.NewRequest(http.MethodPost, "/api/totalmix/trim", strings.NewReader(`{"channel":"pb/0","by":-1}`)), nil)
	if w.Code != http.StatusUnauthorized && w.Code != http.StatusForbidden {
		t.Errorf("without a key: %d", w.Code)
	}
}
