package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/julienschmidt/httprouter"
	"github.com/n00bmax/RMEdiy/internal/auth"
	"github.com/n00bmax/RMEdiy/internal/config"
)

// embedConfig is a config with OIDC auth and nothing else set, so each test
// only has to say what it is changing.
func embedConfig() config.Config {
	cfg := config.Config{}
	cfg.Auth.Mode = config.AuthModeOIDC
	cfg.Auth.OIDC.CookieName = "rmediy_session"
	return cfg
}

// swapConfigForTest installs cfg and gives back the restore. The running
// config is package state, so a test that left it behind would change what
// every later test in the package sees.
func swapConfigForTest(t *testing.T, cfg config.Config) func() {
	t.Helper()
	previous := config.Current()
	config.Set(cfg)
	return func() { config.Set(previous) }
}

func TestCrossSiteCookieNeedsFrameAncestors(t *testing.T) {
	cfg := embedConfig()
	cfg.Auth.OIDC.CrossSiteCookie = true

	if got := auth.CookieSameSite(cfg); got != http.SameSiteLaxMode {
		t.Fatalf("SameSite with no frame_ancestors = %v, want Lax: turning the "+
			"browser's CSRF defence off without naming who may frame the console "+
			"is the clickjacking case the interlock exists to prevent", got)
	}
	reason := auth.ValidateEmbedding(cfg)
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
	if got := auth.CookieSameSite(cfg); got != http.SameSiteLaxMode {
		t.Fatalf("SameSite with insecure = %v, want Lax", got)
	}
	if reason := auth.ValidateEmbedding(cfg); !strings.Contains(reason, "insecure") {
		t.Fatalf("validateEmbedding = %q, want it to name insecure", reason)
	}
}

func TestCrossSiteCookieAppliesWhenConfiguredProperly(t *testing.T) {
	cfg := embedConfig()
	cfg.Auth.OIDC.CrossSiteCookie = true
	cfg.Auth.FrameAncestors = []string{"https://ha.example.net"}

	if got := auth.CookieSameSite(cfg); got != http.SameSiteNoneMode {
		t.Fatalf("SameSite = %v, want None", got)
	}
	if reason := auth.ValidateEmbedding(cfg); reason != "" {
		t.Fatalf("validateEmbedding = %q, want no complaint", reason)
	}
}

func TestTheDefaultCookieStaysLax(t *testing.T) {
	cfg := embedConfig()
	cfg.Auth.FrameAncestors = []string{"https://ha.example.net"}
	if got := auth.CookieSameSite(cfg); got != http.SameSiteLaxMode {
		t.Fatalf("SameSite = %v, want Lax: naming frame ancestors alone must not "+
			"open the cookie cross-site", got)
	}
	if reason := auth.ValidateEmbedding(cfg); reason != "" {
		t.Fatalf("validateEmbedding = %q, want silence when the option is off", reason)
	}
}

func TestFramePolicySendsNothingByDefault(t *testing.T) {
	restore := swapConfigForTest(t, embedConfig())
	defer restore()

	rec := httptest.NewRecorder()
	auth.FramePolicy(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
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
	auth.FramePolicy(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	})).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/app.js", nil))

	want := "frame-ancestors https://ha.example.net 'self'"
	if got := rec.Header().Get("Content-Security-Policy"); got != want {
		t.Fatalf("CSP = %q, want %q", got, want)
	}
}

func TestAFramedPageGetsAnExplanationNotARedirect(t *testing.T) {
	cfg := embedConfig()
	cfg.Auth.RequireAuthForReads = true
	restore := swapConfigForTest(t, cfg)
	defer restore()

	for _, dest := range []string{"iframe", "frame"} {
		req := httptest.NewRequest(http.MethodGet, "/", nil)
		req.Header.Set("Sec-Fetch-Dest", dest)
		rec := httptest.NewRecorder()
		auth.ReadGatePage(func(w http.ResponseWriter, _ *http.Request, _ httprouter.Params) {
			t.Fatal("the gate let an unauthenticated request through")
		})(rec, req, nil)

		// A redirect here leaves for the OIDC provider, and a provider worth
		// using refuses to be framed - so the card goes blank with the reason
		// only in the browser console.
		if rec.Code != http.StatusOK {
			t.Fatalf("Sec-Fetch-Dest %s: status %d, want 200 with an explanation", dest, rec.Code)
		}
		body := rec.Body.String()
		if !strings.Contains(body, `target="_blank"`) {
			t.Fatalf("Sec-Fetch-Dest %s: the sign-in link must leave the frame", dest)
		}
		if !strings.Contains(body, "/auth/login") {
			t.Fatalf("Sec-Fetch-Dest %s: no link to the login", dest)
		}
	}
}

func TestAnOrdinaryNavigationStillRedirects(t *testing.T) {
	cfg := embedConfig()
	cfg.Auth.RequireAuthForReads = true
	restore := swapConfigForTest(t, cfg)
	defer restore()

	// No Sec-Fetch-Dest at all, and the document case: both are normal
	// navigations, where a redirect into the flow is the right answer.
	for _, dest := range []string{"", "document"} {
		req := httptest.NewRequest(http.MethodGet, "/", nil)
		if dest != "" {
			req.Header.Set("Sec-Fetch-Dest", dest)
		}
		rec := httptest.NewRecorder()
		auth.ReadGatePage(func(w http.ResponseWriter, _ *http.Request, _ httprouter.Params) {
			t.Fatal("the gate let an unauthenticated request through")
		})(rec, req, nil)

		if rec.Code != http.StatusFound {
			t.Fatalf("Sec-Fetch-Dest %q: status %d, want a 302 into the login", dest, rec.Code)
		}
		if got := rec.Header().Get("Location"); got != "/auth/login" {
			t.Fatalf("Sec-Fetch-Dest %q: Location = %q", dest, got)
		}
	}
}
