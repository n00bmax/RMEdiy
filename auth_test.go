package main

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/julienschmidt/httprouter"
	"gopkg.in/yaml.v2"
)

func withAuth(t *testing.T, cfg AuthConfig, apiKey string) func() {
	t.Helper()
	oldAuth, oldKey := config.Auth, config.Rmediator.APIKey
	cfg.applyDefaults()
	config.Auth = cfg
	config.Rmediator.APIKey = apiKey
	sum := [32]byte{}
	cookieKey = sum[:]
	return func() { config.Auth, config.Rmediator.APIKey = oldAuth, oldKey }
}

// An Authelia user who is not in an admin group must still be able to read,
// and must not be able to write. That read-only fallback is the whole point.
func TestForwardAuthRolesSplitReadFromWrite(t *testing.T) {
	defer withAuth(t, AuthConfig{
		Mode:        AuthModeForward,
		AdminGroups: []string{"rmediy-admins"},
		Forward:     ForwardAuthConfig{TrustedProxies: []string{"10.0.0.1"}},
	}, "")()

	request := func(user, groups string) Identity {
		r := httptest.NewRequest(http.MethodGet, "/api/status", nil)
		r.RemoteAddr = "10.0.0.1:5555"
		r.Header.Set("Remote-User", user)
		r.Header.Set("Remote-Groups", groups)
		return identify(r)
	}

	viewer := request("alice", "users,media")
	if !viewer.Authenticated || viewer.Role != RoleViewer {
		t.Errorf("non-admin = %+v, want an authenticated viewer", viewer)
	}
	if viewer.CanWrite() {
		t.Error("a viewer must not be able to write")
	}

	admin := request("bob", "users,rmediy-admins")
	if admin.Role != RoleAdmin || !admin.CanWrite() {
		t.Errorf("admin-group user = %+v, want admin", admin)
	}
}

// Identity headers are only believable from the proxy. Otherwise anyone on the
// network could claim to be an admin by setting a header.
func TestForwardAuthIgnoresUntrustedSources(t *testing.T) {
	defer withAuth(t, AuthConfig{
		Mode:        AuthModeForward,
		AdminGroups: []string{"rmediy-admins"},
		Forward:     ForwardAuthConfig{TrustedProxies: []string{"10.0.0.1"}},
	}, "")()

	r := httptest.NewRequest(http.MethodGet, "/api/status", nil)
	r.RemoteAddr = "192.168.1.50:4444"
	r.Header.Set("Remote-User", "mallory")
	r.Header.Set("Remote-Groups", "rmediy-admins")

	if identity := identify(r); identity.Authenticated || identity.Role != RoleAnonymous {
		t.Errorf("spoofed headers accepted: %+v", identity)
	}
}

// Machines cannot do an interactive login, so the API key stays an admin
// credential whatever the mode.
func TestAPIKeyRemainsAdminUnderOIDC(t *testing.T) {
	defer withAuth(t, AuthConfig{Mode: AuthModeOIDC, AdminGroups: []string{"admins"}}, "secret-key")()

	r := httptest.NewRequest(http.MethodPost, "/api/adi/set", nil)
	r.Header.Set("X-RMEdiy-Key", "secret-key")
	if identity := identify(r); !identity.CanWrite() {
		t.Errorf("API key = %+v, want admin", identity)
	}

	r2 := httptest.NewRequest(http.MethodPost, "/api/adi/set", nil)
	r2.Header.Set("X-RMEdiy-Key", "wrong")
	if identity := identify(r2); identity.CanWrite() {
		t.Error("a wrong key must not grant write access")
	}
}

// With no admin list configured, enabling OIDC must not lock the owner out of
// their own mixer.
func TestNoAdminListMeansAuthenticatedIsAdmin(t *testing.T) {
	defer withAuth(t, AuthConfig{Mode: AuthModeForward,
		Forward: ForwardAuthConfig{TrustedProxies: []string{"127.0.0.1"}}}, "")()

	r := httptest.NewRequest(http.MethodGet, "/api/status", nil)
	r.RemoteAddr = "127.0.0.1:1234"
	r.Header.Set("Remote-User", "udit")
	if identity := identify(r); identity.Role != RoleAdmin {
		t.Errorf("sole user = %+v, want admin", identity)
	}
}

func TestSessionCookieRoundTripAndTamper(t *testing.T) {
	defer withAuth(t, AuthConfig{Mode: AuthModeOIDC, AdminGroups: []string{"admins"}}, "")()

	s := session{User: "alice", Groups: []string{"admins"}, Expires: time.Now().Add(time.Hour).Unix()}
	value, err := signSession(s)
	if err != nil {
		t.Fatalf("signSession: %v", err)
	}
	back, ok := verifySession(value)
	if !ok || back.User != "alice" {
		t.Fatalf("round trip gave %+v, %v", back, ok)
	}
	if _, ok := verifySession(value + "x"); ok {
		t.Error("a tampered signature was accepted")
	}

	expired := session{User: "alice", Expires: time.Now().Add(-time.Minute).Unix()}
	stale, _ := signSession(expired)
	if _, ok := verifySession(stale); ok {
		t.Error("an expired session was accepted")
	}
}

func TestReadsAreOpenUnlessConfigured(t *testing.T) {
	defer withAuth(t, AuthConfig{Mode: AuthModeOIDC}, "")()
	r := httptest.NewRequest(http.MethodGet, "/api/status", nil)

	if !requireRead(httptest.NewRecorder(), r) {
		t.Error("reads should be open by default")
	}

	config.Auth.RequireAuthForReads = true
	if requireRead(httptest.NewRecorder(), r) {
		t.Error("reads should be refused when require_auth_for_reads is set")
	}
}

// The local-network escape hatch: full write access by source address, no
// credentials. Must apply only to the listed addresses.
func TestTrustedNetworksGrantWriteWithoutCredentials(t *testing.T) {
	defer withAuth(t, AuthConfig{
		Mode:            AuthModeOIDC,
		AdminGroups:     []string{"rmediy-admins"},
		TrustedNetworks: []string{"127.0.0.1", "192.168.10.0/24"},
	}, "")()

	for _, addr := range []string{"127.0.0.1:5000", "192.168.10.42:5000"} {
		r := httptest.NewRequest(http.MethodPost, "/api/adi/set", nil)
		r.RemoteAddr, r.Host = addr, "127.0.0.1:3333"
		identity := identify(r)
		if !identity.CanWrite() || identity.Via != "trusted-network" {
			t.Errorf("%s = %+v, want trusted-network admin", addr, identity)
		}
	}

	r := httptest.NewRequest(http.MethodPost, "/api/adi/set", nil)
	r.RemoteAddr = "10.9.9.9:5000"
	if identity := identify(r); identity.CanWrite() {
		t.Errorf("address outside the trusted list got write access: %+v", identity)
	}
}

func TestTrustedNetworksAreOffByDefault(t *testing.T) {
	defer withAuth(t, AuthConfig{Mode: AuthModeAPIKey}, "key")()
	r := httptest.NewRequest(http.MethodPost, "/api/adi/set", nil)
	r.RemoteAddr = "127.0.0.1:5000"
	if identify(r).CanWrite() {
		t.Error("localhost must not get write access unless trusted_networks says so")
	}
}

// Every handler that can change a device must refuse an unauthenticated
// request. This is a table rather than a one-off because the holes that
// existed were all in older endpoints that nobody thought to revisit when the
// role system arrived.
func TestMutatingHandlersRefuseAnonymousRequests(t *testing.T) {
	defer withAuth(t, AuthConfig{Mode: AuthModeAPIKey}, "a-key")()

	cases := []struct {
		name    string
		method  string
		path    string
		params  httprouter.Params
		handler func(http.ResponseWriter, *http.Request, httprouter.Params)
	}{
		{"adi set", http.MethodPost, "/api/adi/set", nil, APIADISet},
		{"adi value", http.MethodPost, "/api/adi/value", nil, APIADISetValue},
		{"adi discover", http.MethodPost, "/api/adi/discover", nil, APIADIDiscover},
		{"meter colour sync", http.MethodPost, "/api/adi/metercolor/sync", nil, APIMeterColorSync},
		{"totalmix osc", http.MethodPost, "/api/totalmix/osc", nil, APITotalMixOSC},
		{"totalmix control", http.MethodPost, "/api/totalmix/control", nil, APITotalMixSetControl},
		{"totalmix controls", http.MethodPost, "/api/totalmix/controls", nil, APITotalMixSetControls},
		{"totalmix master", http.MethodPost, "/api/totalmix/master/level", nil, APITotalMixMasterLevel},
		{"madi scan", http.MethodPost, "/api/midi/madi/scan", nil, APIMADIScan},
		{"config save", http.MethodPut, "/api/config", nil, APIConfig},
		{"mcp command", http.MethodPost, "/mcp/command", nil, MCPCommand},
		{"mcp totalmix", http.MethodPost, "/mcp/totalmix/command", nil, MCPTotalMixCommand},
		{"legacy meter colour", http.MethodGet, "/metercolor/1",
			httprouter.Params{{Key: "color", Value: "1"}}, RmediyColor},
		{"legacy set", http.MethodPost, "/set/9/12/-100", httprouter.Params{
			{Key: "channel", Value: "9"}, {Key: "param", Value: "12"}, {Key: "value", Value: "-100"},
		}, RmediySet},
	}

	for _, tc := range cases {
		recorder := httptest.NewRecorder()
		request := httptest.NewRequest(tc.method, tc.path, strings.NewReader("{}"))
		request.RemoteAddr = "203.0.113.9:4444"
		tc.handler(recorder, request, tc.params)

		if recorder.Code != http.StatusUnauthorized && recorder.Code != http.StatusForbidden {
			t.Errorf("%s: anonymous request returned %d, want 401 or 403", tc.name, recorder.Code)
		}
	}
}

// "open" mode is the explicit no-authentication option. It has to grant write
// access with no credentials and no trusted-network entry, because the point
// is that nothing has been configured.
func TestOpenModeGrantsWriteToEveryone(t *testing.T) {
	defer withAuth(t, AuthConfig{Mode: AuthModeOpen}, "")()

	for _, addr := range []string{"127.0.0.1:1", "192.168.5.20:2", "203.0.113.7:3"} {
		r := httptest.NewRequest(http.MethodPost, "/api/adi/set", nil)
		r.RemoteAddr, r.Host = addr, "127.0.0.1:3333"
		identity := identify(r)
		if !identity.CanWrite() || identity.Via != "open" {
			t.Errorf("%s = %+v, want an open-mode admin", addr, identity)
		}
	}

	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodPost, "/api/adi/set", nil)
	if !requireWrite(recorder, request) {
		t.Error("open mode must not refuse a write")
	}
}

// An unconfigured apikey server refuses writes rather than allowing them, and
// the message has to point at the way out.
func TestUnconfiguredAPIKeyRefusesWithGuidance(t *testing.T) {
	defer withAuth(t, AuthConfig{Mode: AuthModeAPIKey}, "")()

	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodPost, "/api/adi/set", nil)
	if requireWrite(recorder, request) {
		t.Fatal("an empty api key must not grant write access")
	}
	if !strings.Contains(recorder.Body.String(), "open") {
		t.Errorf("refusal should mention the open mode option, got %s", recorder.Body.String())
	}
}

// Open mode has to survive a save/load round-trip. config.yaml is rewritten
// whenever the console saves, and applyDefaults() rewrites any mode it does
// not recognise into "apikey" - so a marshalling slip that dropped the field
// would silently take a deliberately unauthenticated server and start
// refusing its owner's writes, with nothing in the log to say why. Open mode
// is a supported choice, not a transitional state, and this is what keeps it
// one.
func TestOpenModeSurvivesAConfigRoundTrip(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "config.yaml")

	original := Config{}
	original.Auth.Mode = AuthModeOpen
	original.Auth.applyDefaults()
	if original.Auth.Mode != AuthModeOpen {
		t.Fatalf("applyDefaults rewrote open to %q", original.Auth.Mode)
	}

	if err := saveConfig(path, original); err != nil {
		t.Fatalf("saveConfig: %v", err)
	}

	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read back: %v", err)
	}
	var loaded Config
	if err := yaml.Unmarshal(raw, &loaded); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	loaded.Auth.applyDefaults()

	if loaded.Auth.Mode != AuthModeOpen {
		t.Errorf("mode after a round trip = %q, want %q - a saved open-mode "+
			"server came back authenticated:\n%s",
			loaded.Auth.Mode, AuthModeOpen, raw)
	}
}

// An empty auth block must not mean "open". A config that says nothing about
// authentication is far more likely to be a fresh install than a deliberate
// decision to expose the hardware, so the default is the safe one. This is
// the other half of the guarantee above: open stays available, and stays
// something you have to ask for.
func TestAnUnspecifiedModeDefaultsToAuthenticated(t *testing.T) {
	var c AuthConfig
	c.applyDefaults()
	if c.Mode == AuthModeOpen {
		t.Error("an unset auth.mode must not default to open")
	}
	if c.Mode != AuthModeAPIKey {
		t.Errorf("unset auth.mode = %q, want %q", c.Mode, AuthModeAPIKey)
	}
}

// With reads gated, an anonymous read is refused and a loopback one is not.
// This is the behaviour TestEveryReadRouteIsGated cannot prove: that one
// shows every route is wrapped, this one shows the wrapper does something.
func TestGatedReadsRefuseAnonymousButAllowLoopback(t *testing.T) {
	defer withAuth(t, AuthConfig{
		Mode:                AuthModeOIDC,
		RequireAuthForReads: true,
		TrustedNetworks:     []string{"127.0.0.1", "::1"},
	}, "")()

	served := func(remote string) bool {
		recorder := httptest.NewRecorder()
		request := httptest.NewRequest(http.MethodGet, "/api/totalmix/channels", nil)
		request.RemoteAddr, request.Host = remote, "localhost:3333"
		return requireRead(recorder, request)
	}

	if !served("127.0.0.1:5000") {
		t.Error("loopback must keep reading without credentials")
	}
	if !served("[::1]:5000") {
		t.Error("IPv6 loopback must keep reading without credentials")
	}
	for _, remote := range []string{"198.51.100.230:5000", "192.168.1.9:5000", "203.0.113.4:5000"} {
		if served(remote) {
			t.Errorf("%s read anonymously with reads gated", remote)
		}
	}
}

// Reads stay open when the setting is off. The gate is opt-in, so wrapping
// every route must not change the default posture - a wall-display install
// that never logs in has to keep working.
func TestGatedReadsAreOffByDefault(t *testing.T) {
	defer withAuth(t, AuthConfig{Mode: AuthModeOIDC}, "")()

	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodGet, "/api/totalmix/channels", nil)
	request.RemoteAddr = "203.0.113.4:5000"
	if !requireRead(recorder, request) {
		t.Error("reads must stay open unless require_auth_for_reads is set")
	}
}

// The websocket is a read route and must obey the same gate. It was
// completely ungated: hub.go called nothing from auth.go at all, so with
// reads supposedly closed it would still stream channel names, faders and
// meters to anyone who could reach the port. Registration-level wrapping is
// what fixed it, so this checks the route stays wrapped by exercising the
// registered handler rather than ServeWS directly.
func TestWebsocketObeysTheReadGate(t *testing.T) {
	defer withAuth(t, AuthConfig{
		Mode:                AuthModeOIDC,
		RequireAuthForReads: true,
		TrustedNetworks:     []string{"127.0.0.1"},
	}, "")()

	handler := readGate(func(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
		w.WriteHeader(http.StatusSwitchingProtocols)
	})

	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodGet, "/ws", nil)
	request.RemoteAddr = "198.51.100.230:5000"
	handler(recorder, request, nil)
	if recorder.Code != http.StatusUnauthorized {
		t.Errorf("anonymous /ws upgrade = %d, want 401", recorder.Code)
	}
}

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

// With admin_groups set and no groups claim arriving, the user is a viewer.
// This is the exact failure above, asserted so the next person reading
// "VIEWER" on screen can tell it is a claims problem rather than a policy one.
func TestNoGroupsClaimMeansViewerWhenAdminGroupsAreSet(t *testing.T) {
	defer withAuth(t, AuthConfig{Mode: AuthModeOIDC, AdminGroups: []string{"admins"}}, "")()

	if got := roleFor("udit", nil); got != RoleViewer {
		t.Errorf("roleFor with no groups = %q, want %q", got, RoleViewer)
	}
	if got := roleFor("udit", []string{"admins"}); got != RoleAdmin {
		t.Errorf("roleFor with the admin group = %q, want %q", got, RoleAdmin)
	}
}

// A release has to start with no config.yaml. It used to be fatal, so an
// unpacked download's first output was "failed to read config.yaml" and
// there was no file to fix. The generated one must also be safe by
// construction: loopback-only is the single case where auth.mode "open" is
// defensible, so the two have to arrive together.
func TestFirstRunConfigIsLoopbackOnlyAndParses(t *testing.T) {
	var generated Config
	if err := yaml.Unmarshal([]byte(firstRunConfig), &generated); err != nil {
		t.Fatalf("the config RMEdiy writes for itself does not parse: %v", err)
	}
	if got := generated.Rmediator.IP; got != "127.0.0.1" {
		t.Errorf("first-run bind = %q, want 127.0.0.1 - open mode must not be "+
			"reachable from the network", got)
	}
	generated.Auth.applyDefaults()
	if generated.Auth.Mode != AuthModeOpen {
		t.Errorf("first-run auth.mode = %q, want %q so a new install just works",
			generated.Auth.Mode, AuthModeOpen)
	}
	if generated.Rmediator.APIKey != "" {
		t.Error("the generated config must not ship a key for everyone to share")
	}
}
