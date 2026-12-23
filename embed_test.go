package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// embedConfig is a config with OIDC auth and nothing else set, so each test
// only has to say what it is changing.
func embedConfig() Config {
	cfg := Config{}
	cfg.Auth.Mode = AuthModeOIDC
	cfg.Auth.OIDC.CookieName = "rmediy_session"
	return cfg
}

// swapConfigForTest installs cfg and gives back the restore. The running
// config is package state, so a test that left it behind would change what
// every later test in the package sees.
func swapConfigForTest(t *testing.T, cfg Config) func() {
	t.Helper()
	previous := currentConfig()
	setConfig(cfg)
	return func() { setConfig(previous) }
}

func TestCrossSiteCookieNeedsFrameAncestors(t *testing.T) {
	cfg := embedConfig()
	cfg.Auth.OIDC.CrossSiteCookie = true

	if got := cookieSameSite(cfg); got != http.SameSiteLaxMode {
		t.Fatalf("SameSite with no frame_ancestors = %v, want Lax: turning the "+
			"browser's CSRF defence off without naming who may frame the console "+
			"is the clickjacking case the interlock exists to prevent", got)
	}
	reason := validateEmbedding(cfg)
	if !strings.Contains(reason, "frame_ancestors") {
		t.Fatalf("validateEmbedding = %q, want it to name frame_ancestors", reason)
	}
}

func TestCrossSiteCookieRefusesInsecure(t *testing.T) {
	cfg := embedConfig()
	cfg.Auth.OIDC.CrossSiteCookie = true
	cfg.Auth.FrameAncestors = []string{"https://ha.example.net"}
	cfg.Auth.OIDC.Insecure = true

	// A browser rejects SameSite=None without Secure, so this pair would drop
	// every session cookie rather than merely being less safe.
	if got := cookieSameSite(cfg); got != http.SameSiteLaxMode {
		t.Fatalf("SameSite with insecure = %v, want Lax", got)
	}
	if reason := validateEmbedding(cfg); !strings.Contains(reason, "insecure") {
		t.Fatalf("validateEmbedding = %q, want it to name insecure", reason)
	}
}

func TestCrossSiteCookieAppliesWhenConfiguredProperly(t *testing.T) {
	cfg := embedConfig()
	cfg.Auth.OIDC.CrossSiteCookie = true
	cfg.Auth.FrameAncestors = []string{"https://ha.example.net"}

	if got := cookieSameSite(cfg); got != http.SameSiteNoneMode {
		t.Fatalf("SameSite = %v, want None", got)
	}
	if reason := validateEmbedding(cfg); reason != "" {
		t.Fatalf("validateEmbedding = %q, want no complaint", reason)
	}
}

func TestTheDefaultCookieStaysLax(t *testing.T) {
	cfg := embedConfig()
	cfg.Auth.FrameAncestors = []string{"https://ha.example.net"}
	if got := cookieSameSite(cfg); got != http.SameSiteLaxMode {
		t.Fatalf("SameSite = %v, want Lax: naming frame ancestors alone must not "+
			"open the cookie cross-site", got)
	}
	if reason := validateEmbedding(cfg); reason != "" {
		t.Fatalf("validateEmbedding = %q, want silence when the option is off", reason)
	}
}

func TestFramePolicySendsNothingByDefault(t *testing.T) {
	restore := swapConfigForTest(t, embedConfig())
	defer restore()

	rec := httptest.NewRecorder()
	framePolicy(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	})).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/", nil))

	if got := rec.Header().Get("Content-Security-Policy"); got != "" {
		t.Fatalf("CSP = %q, want none: RMEdiy has always been frameable, and a "+
			"default here would break wall displays that already embed it", got)
	}
}

func TestFramePolicyPublishesTheAllowedOrigins(t *testing.T) {
	cfg := embedConfig()
	cfg.Auth.FrameAncestors = []string{"https://ha.example.net", "'self'"}
	restore := swapConfigForTest(t, cfg)
	defer restore()

	rec := httptest.NewRecorder()
	framePolicy(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	})).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/app.js", nil))

	want := "frame-ancestors https://ha.example.net 'self'"
	if got := rec.Header().Get("Content-Security-Policy"); got != want {
		t.Fatalf("CSP = %q, want %q", got, want)
	}
}
