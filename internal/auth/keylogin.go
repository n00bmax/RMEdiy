package auth

import (
	"crypto/hmac"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/julienschmidt/httprouter"
	"github.com/n00bmax/RMEdiy/internal/config"
)

// Signing in with the API key, for a browser where reading needs a sign-in as well.
//
// A browser can send a header with its requests, but not when it opens a page or the
// websocket. A cookie goes along with all of them. It does not hold the key: it is an
// expiry date signed with the key, so it ends when the key is changed and outlives a
// restart.

const (
	keyCookie     = "rmediy_key"
	keyCookieLife = 30 * 24 * time.Hour
	keyWrongDelay = 700 * time.Millisecond
)

// One wrong key at a time, each with a pause, so that guessing takes for ever.
var keyWrong sync.Mutex

func keyLogin() bool {
	cfg := config.Current()
	return cfg.Auth.Mode == config.AuthModeAPIKey && cfg.Rmediator.APIKey != ""
}

func signKeyCookie(key string, expires int64) string {
	mac := hmac.New(sha256.New, []byte(key))
	fmt.Fprintf(mac, "rmediy console until %d", expires)
	return strconv.FormatInt(expires, 10) + "." + base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

func identifyKeyCookie(r *http.Request) (Identity, bool) {
	cookie, err := r.Cookie(keyCookie)
	if err != nil || !keyLogin() {
		return Identity{}, false
	}
	until, _, _ := strings.Cut(cookie.Value, ".")
	expires, err := strconv.ParseInt(until, 10, 64)
	if err != nil || time.Now().Unix() > expires {
		return Identity{}, false
	}
	want := signKeyCookie(config.Current().Rmediator.APIKey, expires)
	if subtle.ConstantTimeCompare([]byte(cookie.Value), []byte(want)) != 1 {
		return Identity{}, false
	}
	return Identity{Authenticated: true, User: "api-key", Role: RoleAdmin, Via: "key-cookie"}, true
}

func setKeyCookie(w http.ResponseWriter, r *http.Request, value string, life time.Duration) {
	http.SetCookie(w, &http.Cookie{Name: keyCookie, Value: value, Path: "/", HttpOnly: true,
		Secure: r.TLS != nil, SameSite: http.SameSiteLaxMode, MaxAge: int(life / time.Second)})
}

// KeyLogin takes the key from the sign-in page.
func KeyLogin(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	if !keyLogin() {
		loginNotReady(w)
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 4<<10)
	key, right := strings.TrimSpace(r.PostFormValue("key")), config.Current().Rmediator.APIKey
	if subtle.ConstantTimeCompare([]byte(key), []byte(right)) != 1 {
		keyWrong.Lock()
		time.Sleep(keyWrongDelay)
		keyWrong.Unlock()
		writeKeyPage(w, http.StatusUnauthorized, "That is not the key.")
		return
	}
	setKeyCookie(w, r, signKeyCookie(right, time.Now().Add(keyCookieLife).Unix()), keyCookieLife)
	http.Redirect(w, r, "/", http.StatusSeeOther)
}

// writeKeyPage asks for the key. Its text is ours and never comes from the request.
func writeKeyPage(w http.ResponseWriter, code int, why string) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(code)
	_, _ = fmt.Fprintf(w, `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>RMEdiy</title><style>
html,body{height:100%%;margin:0}
body{display:grid;place-items:center;background:#070b12;color:#c5d0e0;font:15px/1.6 system-ui,sans-serif}
form{display:grid;gap:10px;width:min(320px,84vw)}
input,button{font:inherit;padding:9px 12px;border-radius:5px;border:1px solid #2b3a50;background:#0e1622;color:inherit}
button{background:#00394a;border-color:#00839b;cursor:pointer}
p{margin:0}.why{color:#ff7a8a;min-height:1.6em}
</style></head><body><form method="post" action="/auth/key">
<label for="key">API key of RMEdiy</label>
<input id="key" name="key" type="password" autocomplete="current-password" autofocus required>
<button>Sign in</button><p class="why" role="alert">%s</p>
<p>It is device.server.api_key in config.yaml.</p></form></body></html>`, why)
}
