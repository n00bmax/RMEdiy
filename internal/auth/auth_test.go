package auth

import (
	"github.com/n00bmax/RMEdiy/internal/config"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"
)

// UserInfo fills the gaps the id_token left, and never overrides it.
//
// Authelia's default claims policy keeps preferred_username, name, email and
// groups off the id_token and serves them from UserInfo instead. Reading only
// the token gives the opaque "sub" as the username - a UUID in the console's
// identity chip - and no groups at all, which drops an admin to viewer while
// the login itself succeeds. That reads as an authorisation decision rather
// than a missing claim, which is why it took a screenshot to notice.
func TestMergeClaimsFillsGapsWithoutOverriding(t *testing.T) {
	idToken := map[string]interface{}{
		"sub": "7611c454-5892-4cf1-9094-a2a2167a75dd",
		"aud": "rmediy",
	}
	userInfo := map[string]interface{}{
		"sub":                "7611c454-5892-4cf1-9094-a2a2167a75dd",
		"preferred_username": "udit",
		"name":               "Udit Vasudevan",
		"groups":             []interface{}{"admins", "family"},
		"aud":                "SOMETHING-ELSE",
	}

	mergeClaims(idToken, userInfo)

	if got := firstStringClaim(idToken, "preferred_username", "sub"); got != "udit" {
		t.Errorf("username = %q, want the UserInfo preferred_username", got)
	}
	if got := stringSliceClaim(idToken, "groups"); len(got) != 2 || got[0] != "admins" {
		t.Errorf("groups = %v, want the UserInfo groups", got)
	}
	// The signed token wins on conflict: UserInfo is only bearer-authenticated.
	if idToken["aud"] != "rmediy" {
		t.Errorf("aud = %v, UserInfo must not override a verified claim", idToken["aud"])
	}
}

// Somebody else's half-finished login must not be completed in this browser.
func TestALoginEndsInTheBrowserItBeganIn(t *testing.T) {
	client := &oidcProvider{}
	client.config.Endpoint.AuthURL = "https://sso.invalid/auth"
	client.config.Endpoint.TokenURL = "http://127.0.0.1:1/token"
	defer OidcClient.Store(OidcClient.Swap(client))

	start := func() (string, []*http.Cookie) {
		w := httptest.NewRecorder()
		Login(w, httptest.NewRequest(http.MethodGet, "/auth/login", nil), nil)
		to, err := url.Parse(w.Header().Get("Location"))
		if err != nil {
			t.Fatal(err)
		}
		return to.Query().Get("state"), w.Result().Cookies()
	}
	finish := func(state string, cookies []*http.Cookie) *httptest.ResponseRecorder {
		r := httptest.NewRequest(http.MethodGet, "/auth/callback?code=x&state="+url.QueryEscape(state), nil)
		for _, c := range cookies {
			r.AddCookie(c)
		}
		w := httptest.NewRecorder()
		Callback(w, r, nil)
		return w
	}
	state, _ := start()
	_, mine := start()
	if w := finish(state, mine); w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), "another browser") {
		t.Errorf("a foreign login: %d %s", w.Code, w.Body)
	}
	state, mine = start()
	if !mine[0].HttpOnly || mine[0].SameSite == http.SameSiteDefaultMode {
		t.Errorf("the login cookie is not protected: %+v", mine[0])
	}
	// The right browser gets as far as asking the provider.
	if w := finish(state, mine); w.Code != http.StatusUnauthorized || !strings.Contains(w.Body.String(), "token exchange") {
		t.Errorf("the own login: %d %s", w.Code, w.Body)
	}
}

// A callback from before a restart, or one opened again, begins a new login once.
func TestAnUnknownLoginBeginsAgain(t *testing.T) {
	defer OidcClient.Store(OidcClient.Swap(&oidcProvider{}))
	defer config.Set(config.Current())
	next := config.Current()
	next.Auth.Mode = config.AuthModeOIDC
	next.Auth.ApplyDefaults()
	config.Set(next)

	finish := func(target string, cookies ...*http.Cookie) *httptest.ResponseRecorder {
		r := httptest.NewRequest(http.MethodGet, target, nil)
		for _, c := range cookies {
			r.AddCookie(c)
		}
		w := httptest.NewRecorder()
		Callback(w, r, nil)
		return w
	}
	for _, target := range []string{"/auth/callback?code=x&state=gone", "/auth/callback"} {
		w := finish(target)
		if w.Code != http.StatusFound || w.Header().Get("Location") != "/auth/login" {
			t.Fatalf("%s: %d to %q", target, w.Code, w.Header().Get("Location"))
		}
		again := finish(target, w.Result().Cookies()...)
		if again.Code != http.StatusBadRequest || !strings.Contains(again.Body.String(), `href="/auth/login"`) {
			t.Errorf("%s a second time: %d %s", target, again.Code, again.Body)
		}
	}

	w := httptest.NewRecorder()
	if err := setSessionCookie(w, Session{User: "someone", Expires: time.Now().Add(time.Hour).Unix()}); err != nil {
		t.Fatal(err)
	}
	if got := finish("/auth/callback?state=gone", w.Result().Cookies()...); got.Header().Get("Location") != "/" {
		t.Errorf("already logged in, sent to %q", got.Header().Get("Location"))
	}
}
