package main

import (
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/n00bmax/RMEdiy/internal/osc"
)

// The lowest output is the usual main destination, and it is number 0.
func TestMixAddressWhenTheMainDestinationIsOutputZero(t *testing.T) {
	s := testService(TotalMixModeGlobal)
	s.applyOSC("/mix/in/2/0/fader", []interface{}{float32(-6)})
	var ch TotalMixChannel
	for _, c := range s.Channels() {
		if c.Bus == busInput && c.Index == 2 {
			ch = *c
		}
	}
	address, ok := s.mixAddress(ch, "fader")
	if !ok || address != "/mix/in/2/0/fader" {
		t.Errorf("mixAddress = %q %v, want /mix/in/2/0/fader", address, ok)
	}
}

func TestCueIsTheSoloOfAnOutput(t *testing.T) {
	s := testService(TotalMixModeGlobal)
	s.applyOSC(cueAddress, []interface{}{float32(2)})
	for _, ch := range s.Channels() {
		if ch.Bus == busOutput && ch.Solo != (ch.Index == 2) {
			t.Errorf("output %d solo = %v", ch.Index, ch.Solo)
		}
	}
	s.applyOSC(cueAddress, []interface{}{float32(-1)})
	for _, ch := range s.Channels() {
		if ch.Solo {
			t.Errorf("%s %d still soloed after cue ended", ch.Bus, ch.Index)
		}
	}
}

func TestOSCRefusesWhatIsNotANumber(t *testing.T) {
	for _, v := range []float32{float32(math.NaN()), float32(math.Inf(1))} {
		if _, err := osc.Marshal("/output/0/volume", v); err == nil {
			t.Errorf("%v was sent", v)
		}
	}
	if _, err := valueAsNumber("NaN", "value"); err == nil {
		t.Error("NaN was read as a number")
	}
}

func TestSendsAreBounded(t *testing.T) {
	s := testService(TotalMixModeGlobal)
	if _, ok := s.applyMixSend("/mix/in/900000/0/fader", -6); ok {
		t.Error("a send from a channel that cannot exist was kept")
	}
}

func TestTrustedAddressNeedsOurOwnName(t *testing.T) {
	defer withAuth(t, AuthConfig{
		Mode:            AuthModeAPIKey,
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
		if got := identify(r).CanWrite(); got != want {
			t.Errorf("host %s: write = %v, want %v", host, got, want)
		}
	}
}

func TestWritesFromAnotherOriginAreRefused(t *testing.T) {
	h := sameSiteWrites(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))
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

func TestSavingKeepsFileSecretsOutOfTheConfig(t *testing.T) {
	path := filepath.Join(t.TempDir(), "config.yaml")
	var c Config
	c.Auth.OIDC.ClientSecret, c.Auth.OIDC.ClientSecretFile = "from-the-file", "/run/secret"
	c.Auth.OIDC.CookieSecret = "typed-in"
	if err := saveConfig(path, c); err != nil {
		t.Fatal(err)
	}
	raw, _ := os.ReadFile(path)
	if strings.Contains(string(raw), "from-the-file") {
		t.Error("a secret read from its own file was written to the config")
	}
	if !strings.Contains(string(raw), "typed-in") {
		t.Error("a secret set in the config was lost")
	}
}

func TestSendCommandReportsABadParameter(t *testing.T) {
	if err := SendCommand(99, 1, 1); err == nil {
		t.Error("address 99 does not exist and no error came back")
	}
}
