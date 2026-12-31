package auth

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"github.com/n00bmax/RMEdiy/internal/hub"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/coreos/go-oidc/v3/oidc"
	"github.com/julienschmidt/httprouter"
	"github.com/n00bmax/RMEdiy/internal/config"
	"github.com/n00bmax/RMEdiy/internal/httpjson"
	"golang.org/x/oauth2"
	"k8s.io/klog/v2"
)

// OIDC relying party, for providers such as Authelia, Keycloak or Authentik.
//
// Authorization code flow with PKCE. The provider decides who someone is; the
// group claim decides whether they may change anything. Successful logins get
// a signed session cookie, so the websocket and the console work without
// re-authenticating per request.

type oidcProvider struct {
	provider *oidc.Provider
	verifier *oidc.IDTokenVerifier
	config   oauth2.Config
}

var (
	OidcClient atomic.Pointer[oidcProvider] // nil until the provider has answered
	oidcStates sync.Map                     // state -> pendingLogin
)

type pendingLogin struct {
	Verifier string
	Return   string
	Created  time.Time
}

func startOIDC() error {
	cfg := config.Current().Auth.OIDC
	if cfg.Issuer == "" || cfg.ClientID == "" {
		return fmt.Errorf("auth.oidc.issuer and auth.oidc.client_id are required")
	}
	if cfg.RedirectURL == "" {
		return fmt.Errorf("auth.oidc.redirect_url is required; it must match the provider's configuration exactly")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	provider, err := oidc.NewProvider(ctx, cfg.Issuer)
	if err != nil {
		return fmt.Errorf("could not reach the OIDC issuer %q: %w", cfg.Issuer, err)
	}

	OidcClient.Store(&oidcProvider{
		provider: provider,
		verifier: provider.Verifier(&oidc.Config{ClientID: cfg.ClientID}),
		config: oauth2.Config{
			ClientID:     cfg.ClientID,
			ClientSecret: cfg.ClientSecret,
			Endpoint:     provider.Endpoint(),
			RedirectURL:  cfg.RedirectURL,
			Scopes:       cfg.Scopes,
		},
	})
	klog.Infof("OIDC ready: issuer %s, client %s", cfg.Issuer, cfg.ClientID)
	return nil
}

// keepStartingOIDC tries until the provider answers. After a power cut RMEdiy is often
// up before it is. Meanwhile earlier logins, the API key and trusted networks work.
func KeepStartingOIDC(try func() error, wait time.Duration) {
	for {
		err := try()
		if err == nil {
			hub.Invalidate(hub.Status)
			return
		}
		klog.ErrorS(err, "nobody can log in yet", "next_try", wait)
		time.Sleep(wait)
		wait = min(2*wait, 5*time.Minute)
	}
}

// pruneOIDCStates drops login attempts that were never completed.
func pruneOIDCStates() {
	ticker := time.NewTicker(5 * time.Minute)
	defer ticker.Stop()
	for range ticker.C {
		cutoff := time.Now().Add(-10 * time.Minute)
		oidcStates.Range(func(key, value any) bool {
			if pending, ok := value.(pendingLogin); ok && pending.Created.Before(cutoff) {
				oidcStates.Delete(key)
			}
			return true
		})
	}
}

func RandomToken() (string, error) {
	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(buf), nil
}

// loginCookieName is per attempt, so two tabs can log in at the same time.
func loginCookieName(state string) string { return "rmediy_login_" + state[:min(8, len(state))] }

func setLoginCookie(w http.ResponseWriter, state string, maxAge int) {
	cfg := config.Current()
	http.SetCookie(w, &http.Cookie{
		Name: loginCookieName(state), Value: state, Path: "/auth/", MaxAge: maxAge, HttpOnly: true,
		Secure:   !cfg.Auth.OIDC.Insecure || CookieSameSite(cfg) == http.SameSiteNoneMode,
		SameSite: CookieSameSite(cfg),
	})
}

// loginNotReady answers a login while there is no provider to send anybody to.
func loginNotReady(w http.ResponseWriter) {
	if config.Current().Auth.Mode != config.AuthModeOIDC {
		httpjson.Error(w, http.StatusNotImplemented, "OIDC is not configured; set auth.mode to oidc")
		return
	}
	w.Header().Set("Retry-After", "30")
	writeLoginPage(w, http.StatusServiceUnavailable, "The login server does not answer. RMEdiy keeps trying.")
}

// AuthLogin starts the authorization code flow.
func Login(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	if keyLogin() {
		writeKeyPage(w, http.StatusOK, "")
		return
	}
	client := OidcClient.Load()
	if client == nil {
		loginNotReady(w)
		return
	}
	state, err := RandomToken()
	if err != nil {
		httpjson.Error(w, http.StatusInternalServerError, err.Error())
		return
	}
	verifier, err := RandomToken()
	if err != nil {
		httpjson.Error(w, http.StatusInternalServerError, err.Error())
		return
	}

	returnTo := r.URL.Query().Get("return")
	// "//host" and "/\\host" are other websites to a browser.
	if !strings.HasPrefix(returnTo, "/") || strings.HasPrefix(returnTo, "//") || strings.Contains(returnTo, "\\") {
		// Only same-origin paths, so a crafted link cannot bounce a user off
		// to someone else's site after login.
		returnTo = "/"
	}
	setLoginCookie(w, state, 10*60)
	oidcStates.Store(state, pendingLogin{Verifier: verifier, Return: returnTo, Created: time.Now()})

	challenge := sha256.Sum256([]byte(verifier))
	url := client.config.AuthCodeURL(state,
		oauth2.SetAuthURLParam("code_challenge", base64.RawURLEncoding.EncodeToString(challenge[:])),
		oauth2.SetAuthURLParam("code_challenge_method", "S256"),
	)
	http.Redirect(w, r, url, http.StatusFound)
}

// loginRetryCookie marks a login that was begun again by itself, so that this
// happens once and not in a circle.
const loginRetryCookie = "rmediy_login_retry"

// restartLogin answers a callback whose attempt is not known here: RMEdiy was
// restarted since, more than ten minutes went by, or the page was reloaded or
// opened from the history. The answer is not usable, but a new attempt is.
func restartLogin(w http.ResponseWriter, r *http.Request) {
	if _, ok := identifySession(r); ok {
		http.Redirect(w, r, "/", http.StatusFound)
		return
	}
	cfg := config.Current()
	retry := &http.Cookie{
		Name: loginRetryCookie, Value: "1", Path: "/auth/", MaxAge: 60, HttpOnly: true,
		Secure:   !cfg.Auth.OIDC.Insecure || CookieSameSite(cfg) == http.SameSiteNoneMode,
		SameSite: CookieSameSite(cfg),
	}
	if _, err := r.Cookie(loginRetryCookie); err == nil {
		retry.MaxAge = -1
		http.SetCookie(w, retry)
		writeLoginPage(w, http.StatusBadRequest, "The login took too long, or RMEdiy was restarted during it.")
		return
	}
	http.SetCookie(w, retry)
	http.Redirect(w, r, "/auth/login", http.StatusFound)
}

// writeLoginPage says why a login did not work, with a link to try again. Its
// text is ours and never comes from the request.
func writeLoginPage(w http.ResponseWriter, code int, why string) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.WriteHeader(code)
	_, _ = fmt.Fprintf(w, `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>RMEdiy</title><style>
html,body{height:100%%;margin:0}
body{display:grid;place-items:center;background:#070b12;color:#c5d0e0;font:15px/1.6 system-ui,sans-serif;text-align:center}
a{color:#00e5ff}
</style></head><body><div><p>%s</p><p><a href="/auth/login">Log in again</a></p></div></body></html>`, why)
}

// AuthCallback completes the flow and issues the session cookie.
func Callback(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	cfg := config.Current()
	client := OidcClient.Load()
	if client == nil {
		loginNotReady(w)
		return
	}
	if errParam := r.URL.Query().Get("error"); errParam != "" {
		httpjson.Error(w, http.StatusUnauthorized, fmt.Sprintf("the provider refused the login: %s", errParam))
		return
	}
	state := r.URL.Query().Get("state")
	stored, ok := oidcStates.LoadAndDelete(state)
	if !ok {
		restartLogin(w, r)
		return
	}
	pending := stored.(pendingLogin)
	// The login has to end in the browser it began in. Without this somebody
	// could start one and have you finish it, signed in as them.
	if c, err := r.Cookie(loginCookieName(state)); err != nil || c.Value != state {
		writeLoginPage(w, http.StatusBadRequest, "This login was started in another browser, or this one does not keep cookies.")
		return
	}
	setLoginCookie(w, state, -1)

	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	token, err := client.config.Exchange(ctx, r.URL.Query().Get("code"),
		oauth2.SetAuthURLParam("code_verifier", pending.Verifier))
	if err != nil {
		httpjson.Error(w, http.StatusUnauthorized, fmt.Sprintf("token exchange failed: %v", err))
		return
	}
	rawID, ok := token.Extra("id_token").(string)
	if !ok {
		httpjson.Error(w, http.StatusUnauthorized, "the provider returned no id_token")
		return
	}
	idToken, err := client.verifier.Verify(ctx, rawID)
	if err != nil {
		httpjson.Error(w, http.StatusUnauthorized, fmt.Sprintf("id_token rejected: %v", err))
		return
	}

	var claims map[string]interface{}
	if err := idToken.Claims(&claims); err != nil {
		httpjson.Error(w, http.StatusInternalServerError, fmt.Sprintf("could not read claims: %v", err))
		return
	}

	// The id_token is not where the interesting claims live. Authelia's
	// default claims policy puts preferred_username, name, email and groups
	// on the UserInfo endpoint and keeps the id_token minimal, so reading
	// only the token yields the opaque "sub" as the username - a UUID in the
	// console's identity chip - and *no groups at all*, which silently
	// demotes an admin to viewer. The failure is quiet in the worst way: the
	// login succeeds, so it looks like an authorisation decision rather than
	// a missing claim.
	//
	// So fetch UserInfo and let it fill in what the token did not carry. It
	// is the same request the provider expects a relying party to make, and
	// it needs no change at the Authelia end.
	if info, err := client.provider.UserInfo(ctx, oauth2.StaticTokenSource(token)); err != nil {
		klog.Warningf("could not read the UserInfo endpoint, falling back to "+
			"id_token claims only (expect a sub-shaped username and no groups): %v", err)
	} else if info.Subject != idToken.Subject {
		// Token substitution: a UserInfo response describing a different
		// subject must never be merged into this session.
		klog.Errorf("UserInfo subject %q does not match the id_token subject %q; ignoring it",
			info.Subject, idToken.Subject)
	} else {
		var extra map[string]interface{}
		if err := info.Claims(&extra); err != nil {
			klog.Warningf("could not parse UserInfo claims: %v", err)
		} else {
			mergeClaims(claims, extra)
		}
	}

	user := firstStringClaim(claims, "preferred_username", "sub")
	groups := stringSliceClaim(claims, cfg.Auth.OIDC.GroupsClaim)
	s := Session{
		User:    user,
		Name:    firstStringClaim(claims, "name"),
		Email:   firstStringClaim(claims, "email"),
		Groups:  groups,
		Expires: time.Now().Add(time.Duration(cfg.Auth.OIDC.SessionHours) * time.Hour).Unix(),
	}
	if err := setSessionCookie(w, s); err != nil {
		httpjson.Error(w, http.StatusInternalServerError, err.Error())
		return
	}
	klog.Infof("login: %s (groups %v) -> %s", user, groups, RoleFor(user, groups))
	http.Redirect(w, r, pending.Return, http.StatusFound)
}

// AuthLogout drops the session.
func Logout(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	clearSessionCookie(w)
	setKeyCookie(w, r, "", -time.Second)
	httpjson.Write(w, http.StatusOK, map[string]interface{}{"ok": true})
}

// AuthMe reports the caller's identity so the console can hide what they
// cannot use and show who they are.
func Me(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	cfg := config.Current()
	identity := Identify(r)
	httpjson.Write(w, http.StatusOK, map[string]interface{}{
		"identity":           identity,
		"mode":               cfg.Auth.Mode,
		"can_write":          identity.CanWrite(),
		"login_url":          LoginURL(),
		"reads_require_auth": cfg.Auth.RequireAuthForReads,
	})
}

func LoginURL() string {
	if keyLogin() {
		return "/auth/login"
	}
	if config.Current().Auth.Mode == config.AuthModeOIDC && OidcClient.Load() != nil {
		return "/auth/login"
	}
	return ""
}

func firstStringClaim(claims map[string]interface{}, names ...string) string {
	for _, name := range names {
		if value, ok := claims[name].(string); ok && value != "" {
			return value
		}
	}
	return ""
}

func stringSliceClaim(claims map[string]interface{}, name string) []string {
	raw, ok := claims[name]
	if !ok {
		return nil
	}
	switch value := raw.(type) {
	case []interface{}:
		out := make([]string, 0, len(value))
		for _, item := range value {
			if text, ok := item.(string); ok {
				out = append(out, text)
			}
		}
		return out
	case []string:
		return value
	case string:
		return splitGroups(value)
	default:
		return nil
	}
}

// mergeClaims fills gaps in the id_token's claims from the UserInfo response.
// The id_token is authoritative wherever the two overlap: it is signed and
// verified, while UserInfo is a bearer-authenticated fetch, so it must not be
// able to override an identity assertion that was cryptographically checked.
// It may only supply what the token left out - which, with Authelia's default
// claims policy, is preferred_username, name, email and groups.
func mergeClaims(primary, extra map[string]interface{}) {
	for key, value := range extra {
		if _, present := primary[key]; !present {
			primary[key] = value
		}
	}
}
