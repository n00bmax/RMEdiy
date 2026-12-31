package main

import (
	"errors"
	"github.com/n00bmax/RMEdiy/internal/testkit"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/n00bmax/RMEdiy/internal/auth"
	"github.com/n00bmax/RMEdiy/internal/config"
)

// A login server that is late does not end logins for good, and does not change the mode
// that Setup would save.
func TestALateLoginServerIsTriedAgain(t *testing.T) {
	defer testkit.WithAuth(t, config.AuthConfig{Mode: config.AuthModeOIDC}, "")()
	defer auth.OidcClient.Store(auth.OidcClient.Swap(nil))

	w := httptest.NewRecorder()
	auth.Login(w, httptest.NewRequest(http.MethodGet, "/auth/login", nil), nil)
	if w.Code != http.StatusServiceUnavailable || !strings.Contains(w.Body.String(), "keeps trying") {
		t.Errorf("before the provider answers: %d %s", w.Code, w.Body)
	}
	tries := 0
	auth.KeepStartingOIDC(func() error {
		if tries++; tries < 3 {
			return errors.New("no route to host")
		}
		return nil
	}, time.Millisecond)
	if mode := config.Current().Auth.Mode; tries != 3 || mode != config.AuthModeOIDC {
		t.Errorf("%d tries, mode %q", tries, mode)
	}
}

// TotalMix moves the members of a fader group together, so a level or a dim that needs
// them to move apart cannot end where it should.
func TestALevelOrDimIsRefusedWhenAGroupWouldPullItApart(t *testing.T) {
	u := speakerRig(t, false)
	u.act(`{"select":true,"set":"c"}`, 200)
	for address, v := range map[string]float32{
		"/fadergroup/1": 1, "/output/0/groupflags": 1 << 12, "/output/3/groupflags": 1 << 12} {
		u.s.recordOSC(address, []interface{}{v})
	}
	u.act(`{"level":-15}`, 409) // C is not on its trims: its outputs move by 15 and 7 dB
	u.want("/output/0/volume", -30)
	u.act(`{"dim":true}`, 200) // both by 20
	u.want("/output/0/volume", -50)
	u.want("/output/3/volume", -40)
	u.act(`{"dim":false}`, 200)
	u.s.recordOSC("/output/3/volume", []interface{}{float32(-60)}) // 5 dB from its bottom
	u.act(`{"dim":true}`, 409)
	if speakerDims[u.s.cfg.ID] != nil {
		t.Error("a dim that was refused counts as on")
	}
	u.s.recordOSC("/fadergroup/1", []interface{}{float32(0)})
	u.act(`{"dim":true}`, 200)
}

// The preview is a picture of the user's screen, not a level.
func TestAPictureOfTheScreenNeedsTheKey(t *testing.T) {
	before := config.Current()
	t.Cleanup(func() { config.Set(before) })
	cfg := before
	cfg.Auth.Mode, cfg.Auth.RequireAuthForReads, cfg.Rmediator.APIKey = config.AuthModeAPIKey, false, "secret"
	config.Set(cfg)
	r := httptest.NewRequest(http.MethodGet, "/api/displays/preview", nil)
	r.RemoteAddr = "203.0.113.9:1000"
	w := httptest.NewRecorder()
	APIDisplayPreview(w, r, nil)
	if w.Code != http.StatusUnauthorized && w.Code != http.StatusForbidden {
		t.Errorf("somebody without a key got %d", w.Code)
	}
}
