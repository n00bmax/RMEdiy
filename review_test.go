package main

import (
	"github.com/n00bmax/RMEdiy/internal/testkit"
	"math"
	"net/http"
	"net/http/httptest"

	"testing"

	"github.com/n00bmax/RMEdiy/internal/auth"
	"github.com/n00bmax/RMEdiy/internal/config"
	"github.com/n00bmax/RMEdiy/internal/httpjson"
	"github.com/n00bmax/RMEdiy/internal/osc"
)

func TestOSCRefusesWhatIsNotANumber(t *testing.T) {
	for _, v := range []float32{float32(math.NaN()), float32(math.Inf(1))} {
		if _, err := osc.Marshal("/output/0/volume", v); err == nil {
			t.Errorf("%v was sent", v)
		}
	}
	if _, err := httpjson.AsNumber("NaN", "value"); err == nil {
		t.Error("NaN was read as a number")
	}
}

func TestTrustedAddressNeedsOurOwnName(t *testing.T) {
	defer testkit.WithAuth(t, config.AuthConfig{
		Mode:            config.AuthModeAPIKey,
		TrustedNetworks: []string{"127.0.0.1"},
		TrustedHosts:    []string{"desk.example.org"},
	}, "k")()
	for host, want := range map[string]bool{
		"localhost:3333": true, "127.0.0.1:3333": true, "[::1]:3333": true, "studio:3333": true,
		"studio.local:3333": true, "desk.example.org": true,
		"evil.test:3333": false, "127.0.0.1.evil.test": false,
	} {
		r := httptest.NewRequest(http.MethodPost, "/api/adi/set", nil)
		r.RemoteAddr, r.Host = "127.0.0.1:5000", host
		if got := auth.Identify(r).CanWrite(); got != want {
			t.Errorf("host %s: write = %v, want %v", host, got, want)
		}
	}
}

func TestWritesFromAnotherOriginAreRefused(t *testing.T) {
	h := auth.SameSiteWrites(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))
	for origin, want := range map[string]int{"": 200, "http://192.168.1.5:3333": 200, "http://evil.test": 403, "null": 403} {
		r := httptest.NewRequest(http.MethodPost, "/api/adi/set", nil)
		r.Host = "192.168.1.5:3333"
		if origin != "" {
			r.Header.Set("Origin", origin)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != want {
			t.Errorf("origin %q = %d, want %d", origin, w.Code, want)
		}
	}
}
