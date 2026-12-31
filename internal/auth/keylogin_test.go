package auth

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/n00bmax/RMEdiy/internal/config"
)

// With reads closed and only a key, a browser elsewhere has to be able to open the page
// and the websocket, neither of which it can send a header with.
func TestABrowserSignsInWithTheKey(t *testing.T) {
	before := config.Current()
	defer config.Set(before)
	next := before
	next.Auth = config.AuthConfig{Mode: config.AuthModeAPIKey, RequireAuthForReads: true}
	next.Auth.ApplyDefaults()
	next.Auth.RequireAuthForReads = true
	next.Rmediator.APIKey = "the-key"
	config.Set(next)

	ask := func(method, target, form string, cookies ...*http.Cookie) *http.Request {
		r := httptest.NewRequest(method, target, strings.NewReader(form))
		r.RemoteAddr = "192.0.2.7:1000"
		if form != "" {
			r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		}
		for _, c := range cookies {
			r.AddCookie(c)
		}
		return r
	}
	page := httptest.NewRecorder()
	Login(page, ask("GET", "/auth/login", ""), nil)
	if page.Code != 200 || !strings.Contains(page.Body.String(), `action="/auth/key"`) {
		t.Fatalf("no form to sign in: %d", page.Code)
	}
	wrong := httptest.NewRecorder()
	KeyLogin(wrong, ask("POST", "/auth/key", "key=other"), nil)
	if wrong.Code != 401 || len(wrong.Result().Cookies()) != 0 {
		t.Errorf("a wrong key gave %d", wrong.Code)
	}
	right := httptest.NewRecorder()
	KeyLogin(right, ask("POST", "/auth/key", url.Values{"key": {"the-key"}}.Encode()), nil)
	cookies := right.Result().Cookies()
	if right.Code != http.StatusSeeOther || len(cookies) != 1 || !cookies[0].HttpOnly || strings.Contains(cookies[0].Value, "the-key") {
		t.Fatalf("signing in gave %d %+v", right.Code, cookies)
	}
	if !Identify(ask("GET", "/ws", "", cookies...)).CanWrite() {
		t.Error("the cookie does not open the websocket")
	}
	if Identify(ask("GET", "/ws", "")).Authenticated {
		t.Error("signed in without the cookie")
	}
	old := &http.Cookie{Name: keyCookie, Value: signKeyCookie("the-key", time.Now().Add(-time.Minute).Unix())}
	later := *cookies[0]
	later.Value = "9" + later.Value
	for name, c := range map[string]*http.Cookie{"an expired one": old, "one with a later date": &later} {
		if Identify(ask("GET", "/", "", c)).Authenticated {
			t.Errorf("%s was accepted", name)
		}
	}
	next.Rmediator.APIKey = "another"
	config.Set(next)
	if Identify(ask("GET", "/", "", cookies...)).Authenticated {
		t.Error("still signed in after the key was changed")
	}
}
