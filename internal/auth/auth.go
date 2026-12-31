package auth

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"

	"github.com/julienschmidt/httprouter"

	"strings"
	"time"

	"github.com/n00bmax/RMEdiy/internal/config"
	"github.com/n00bmax/RMEdiy/internal/httpjson"
	"k8s.io/klog/v2"
)

// Authentication and authorisation.
//
// Two roles, because that is what a control surface actually needs:
//
//	viewer - may read everything: status, meters, channels, the websocket
//	admin  - may additionally change anything on the devices
//
// Three ways to establish who someone is, selected by auth.mode:
//
//	apikey  - the original shared secret. Any caller with the key is admin.
//	forward - a reverse proxy (Authelia behind nginx/Traefik/Caddy) has already
//	          authenticated the request and injects identity headers. Only
//	          trusted proxy addresses are believed.
//	oidc    - RMEdiy is itself an OIDC relying party and runs the
//	          authorization-code flow against the provider.
//
// The API key keeps working in every mode, because Home Assistant and MCP
// clients cannot complete an interactive login.

type Role string

const (
	RoleAnonymous Role = "anonymous"
	RoleViewer    Role = "viewer"
	RoleAdmin     Role = "admin"
)

// Identity is who the current request belongs to.
type Identity struct {
	Authenticated bool     `json:"authenticated"`
	User          string   `json:"user,omitempty"`
	Name          string   `json:"name,omitempty"`
	Email         string   `json:"email,omitempty"`
	Groups        []string `json:"groups,omitempty"`
	Role          Role     `json:"role"`
	Via           string   `json:"via,omitempty"`
}

func (i Identity) CanWrite() bool { return i.Role == RoleAdmin }

// cookieKey is the HMAC key for session cookies.
var CookieKey []byte

func Start() {
	config.ApplyAuthDefaults()
	// After the defaults, not before: every read below depends on them, and
	// a snapshot taken first reports auth.mode as empty.
	cfg := config.Current()
	secret := cfg.Auth.OIDC.CookieSecret
	if secret == "" {
		buf := make([]byte, 32)
		if _, err := rand.Read(buf); err != nil {
			klog.ErrorS(err, "could not generate a session key")
		}
		CookieKey = buf
		if cfg.Auth.Mode == config.AuthModeOIDC {
			klog.Warning("auth.oidc.cookie_secret is empty; sessions will not survive a restart")
		}
	} else {
		sum := sha256.Sum256([]byte(secret))
		CookieKey = sum[:]
	}
	switch cfg.Auth.Mode {
	case config.AuthModeOpen:
		klog.Warning("auth.mode is \"open\": anyone who can reach this server can change the devices")
		if cfg.Rmediator.IP != "127.0.0.1" && cfg.Rmediator.IP != "localhost" {
			klog.Warningf("open mode with device.server.ip %q exposes write access to the network",
				cfg.Rmediator.IP)
		}
	case config.AuthModeAPIKey:
	default:
		klog.Infof("auth mode: %s, admin groups %v", cfg.Auth.Mode, cfg.Auth.AdminGroups)
	}
	if len(cfg.Auth.TrustedNetworks) > 0 {
		klog.Warningf("auth.trusted_networks grants unauthenticated write access to %v",
			cfg.Auth.TrustedNetworks)
	}
	if cfg.Auth.Mode == config.AuthModeOIDC {
		go pruneOIDCStates()
		go KeepStartingOIDC(startOIDC, 10*time.Second)
	}
}

// roleFor decides what a set of groups is allowed to do.
func RoleFor(user string, groups []string) Role {
	cfg := config.Current()
	for _, admin := range cfg.Auth.AdminUsers {
		if strings.EqualFold(admin, user) && user != "" {
			return RoleAdmin
		}
	}
	for _, group := range groups {
		for _, admin := range cfg.Auth.AdminGroups {
			if strings.EqualFold(admin, group) {
				return RoleAdmin
			}
		}
	}
	// With no admin groups configured, any authenticated user is an admin -
	// otherwise enabling OIDC would lock everyone out of their own mixer.
	if len(cfg.Auth.AdminGroups) == 0 && len(cfg.Auth.AdminUsers) == 0 {
		return RoleAdmin
	}
	return RoleViewer
}

// identify works out who is making a request.
func Identify(r *http.Request) Identity {
	cfg := config.Current()
	// Open mode short-circuits everything. Deliberately first, so there is no
	// path where some other check could accidentally downgrade it.
	if cfg.Auth.Mode == config.AuthModeOpen {
		return Identity{Authenticated: true, User: "open", Role: RoleAdmin, Via: "open"}
	}

	// An API key always wins: it is how machines authenticate, and it is
	// explicitly an admin credential.
	if key := presentedKey(r); key != "" && cfg.Rmediator.APIKey != "" {
		if subtle.ConstantTimeCompare([]byte(key), []byte(cfg.Rmediator.APIKey)) == 1 {
			return Identity{Authenticated: true, User: "api-key", Role: RoleAdmin, Via: "apikey"}
		}
	}

	// A trusted source address is admin outright. Checked after the API key so
	// an explicit credential still names the caller in the logs.
	if trustedNetwork(r.RemoteAddr) && ownHostName(r.Host) {
		return Identity{Authenticated: true, User: "local", Role: RoleAdmin, Via: "trusted-network"}
	}

	switch cfg.Auth.Mode {
	case config.AuthModeAPIKey:
		if identity, ok := identifyKeyCookie(r); ok {
			return identity
		}
	case config.AuthModeForward:
		if identity, ok := identifyForward(r); ok {
			return identity
		}
	case config.AuthModeOIDC:
		if identity, ok := identifySession(r); ok {
			return identity
		}
	}
	return Identity{Role: RoleAnonymous}
}

func presentedKey(r *http.Request) string {
	if key := r.Header.Get("X-RMEdiy-Key"); key != "" {
		return key
	}
	if auth := r.Header.Get("Authorization"); strings.HasPrefix(auth, "Bearer ") {
		return strings.TrimPrefix(auth, "Bearer ")
	}
	return ""
}

// identifyForward reads proxy-injected identity headers, but only from an
// address on the trusted list.
func identifyForward(r *http.Request) (Identity, bool) {
	cfg := config.Current()
	if !trustedProxy(r.RemoteAddr) {
		klog.V(3).Infof("ignoring identity headers from untrusted %s", r.RemoteAddr)
		return Identity{}, false
	}
	user := r.Header.Get(cfg.Auth.Forward.UserHeader)
	if user == "" {
		return Identity{}, false
	}
	groups := splitGroups(r.Header.Get(cfg.Auth.Forward.GroupsHeader))
	return Identity{
		Authenticated: true,
		User:          user,
		Name:          r.Header.Get(cfg.Auth.Forward.NameHeader),
		Email:         r.Header.Get(cfg.Auth.Forward.EmailHeader),
		Groups:        groups,
		Role:          RoleFor(user, groups),
		Via:           "forward",
	}, true
}

func splitGroups(value string) []string {
	if value == "" {
		return nil
	}
	parts := strings.FieldsFunc(value, func(r rune) bool { return r == ',' || r == ' ' || r == '|' })
	groups := make([]string, 0, len(parts))
	for _, part := range parts {
		if trimmed := strings.TrimSpace(part); trimmed != "" {
			groups = append(groups, trimmed)
		}
	}
	return groups
}

func trustedProxy(remoteAddr string) bool {
	return ipInList(remoteAddr, config.Current().Auth.Forward.TrustedProxies)
}

// trustedNetwork reports whether a request comes from an address granted
// unauthenticated write access.
func trustedNetwork(remoteAddr string) bool {
	return ipInList(remoteAddr, config.Current().Auth.TrustedNetworks)
}

// privateNames are endings a public DNS server cannot answer for.
var privateNames = []string{".localhost", ".local", ".lan", ".home", ".internal", ".localdomain", ".home.arpa", ".ts.net"}

// ownHostName says whether a request was addressed to this server by a name
// that can only mean this server.
//
// A trusted address needs no login, and the browser on a trusted machine will
// open any website. A site can point its own domain at 127.0.0.1 and then
// read and write here as a page of the same origin (DNS rebinding). The one
// thing it cannot hide is that the browser still asks for its domain.
func ownHostName(host string) bool {
	if name, _, err := net.SplitHostPort(host); err == nil {
		host = name
	}
	host = strings.ToLower(strings.Trim(strings.TrimSuffix(host, "."), "[]"))
	if host == "" || !strings.Contains(host, ".") || net.ParseIP(host) != nil {
		return true
	}
	for _, ending := range privateNames {
		if strings.HasSuffix(host, ending) {
			return true
		}
	}
	cfg := config.Current().Auth
	for _, name := range cfg.TrustedHosts {
		if strings.EqualFold(name, host) {
			return true
		}
	}
	if u, err := url.Parse(cfg.OIDC.RedirectURL); err == nil && u.Hostname() != "" && strings.EqualFold(u.Hostname(), host) {
		return true
	}
	klog.V(1).Infof("trusted_networks not applied to a request for %q; add it to auth.trusted_hosts if that is this server", host)
	return false
}

func ipInList(remoteAddr string, list []string) bool {
	if len(list) == 0 {
		return false
	}
	host, _, err := net.SplitHostPort(remoteAddr)
	if err != nil {
		host = remoteAddr
	}
	ip := net.ParseIP(host)
	if ip == nil {
		return false
	}
	for _, entry := range list {
		if strings.Contains(entry, "/") {
			if _, network, err := net.ParseCIDR(entry); err == nil && network.Contains(ip) {
				return true
			}
			continue
		}
		if candidate := net.ParseIP(entry); candidate != nil && candidate.Equal(ip) {
			return true
		}
	}
	return false
}

// Session cookies -----------------------------------------------------------

type Session struct {
	User    string   `json:"u"`
	Name    string   `json:"n,omitempty"`
	Email   string   `json:"e,omitempty"`
	Groups  []string `json:"g,omitempty"`
	Expires int64    `json:"x"`
}

func SignSession(s Session) (string, error) {
	payload, err := json.Marshal(s)
	if err != nil {
		return "", err
	}
	body := base64.RawURLEncoding.EncodeToString(payload)
	mac := hmac.New(sha256.New, CookieKey)
	mac.Write([]byte(body))
	return body + "." + base64.RawURLEncoding.EncodeToString(mac.Sum(nil)), nil
}

func VerifySession(value string) (Session, bool) {
	body, signature, ok := strings.Cut(value, ".")
	if !ok {
		return Session{}, false
	}
	mac := hmac.New(sha256.New, CookieKey)
	mac.Write([]byte(body))
	expected := base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
	if subtle.ConstantTimeCompare([]byte(signature), []byte(expected)) != 1 {
		return Session{}, false
	}
	payload, err := base64.RawURLEncoding.DecodeString(body)
	if err != nil {
		return Session{}, false
	}
	var s Session
	if err := json.Unmarshal(payload, &s); err != nil {
		return Session{}, false
	}
	if time.Now().Unix() > s.Expires {
		return Session{}, false
	}
	return s, true
}

func identifySession(r *http.Request) (Identity, bool) {
	cookie, err := r.Cookie(config.Current().Auth.OIDC.CookieName)
	if err != nil {
		return Identity{}, false
	}
	s, ok := VerifySession(cookie.Value)
	if !ok {
		return Identity{}, false
	}
	return Identity{
		Authenticated: true,
		User:          s.User,
		Name:          s.Name,
		Email:         s.Email,
		Groups:        s.Groups,
		Role:          RoleFor(s.User, s.Groups),
		Via:           "oidc",
	}, true
}

/* cookieSameSite answers Lax unless cross-site embedding is both asked for
 * and safe to grant. The guard is here rather than at load time because the
 * config can be rewritten from the console: a setting that validated once at
 * startup would not stay true. A refusal is silent on purpose at this depth -
 * validateEmbedding reports it once, where somebody will read it. */
func CookieSameSite(cfg config.Config) http.SameSite {
	if embeddingAllowed(cfg) {
		return http.SameSiteNoneMode
	}
	return http.SameSiteLaxMode
}

func embeddingAllowed(cfg config.Config) bool {
	return cfg.Auth.OIDC.CrossSiteCookie &&
		len(cfg.Auth.FrameAncestors) > 0 &&
		!cfg.Auth.OIDC.Insecure
}

// validateEmbedding explains a cross_site_cookie that will not take effect.
// Returning the reason rather than logging it lets the startup path and the
// config form say the same thing.
func ValidateEmbedding(cfg config.Config) string {
	if !cfg.Auth.OIDC.CrossSiteCookie {
		return ""
	}
	if cfg.Auth.OIDC.Insecure {
		return "auth.oidc.cross_site_cookie is ignored while auth.oidc.insecure is set: " +
			"a browser rejects SameSite=None without Secure, so every session cookie would be dropped"
	}
	if len(cfg.Auth.FrameAncestors) == 0 {
		return "auth.oidc.cross_site_cookie is ignored while auth.frame_ancestors is empty: " +
			"SameSite is the browser's CSRF defence, so turning it off without naming the origins " +
			"allowed to frame the console would leave it open to clickjacking"
	}
	return ""
}

func setSessionCookie(w http.ResponseWriter, s Session) error {
	cfg := config.Current()
	value, err := SignSession(s)
	if err != nil {
		return err
	}
	http.SetCookie(w, &http.Cookie{
		Name:     cfg.Auth.OIDC.CookieName,
		Value:    value,
		Path:     "/",
		HttpOnly: true,
		Secure:   !cfg.Auth.OIDC.Insecure || CookieSameSite(cfg) == http.SameSiteNoneMode,
		SameSite: CookieSameSite(cfg),
		Expires:  time.Unix(s.Expires, 0),
	})
	return nil
}

// clearSessionCookie has to match setSessionCookie's attributes or the
// browser keeps the old cookie alongside the empty one and the logout does
// nothing: Name, Path, Secure and SameSite are all part of a cookie's identity.
func clearSessionCookie(w http.ResponseWriter) {
	cfg := config.Current()
	http.SetCookie(w, &http.Cookie{
		Name:     cfg.Auth.OIDC.CookieName,
		Value:    "",
		Path:     "/",
		HttpOnly: true,
		MaxAge:   -1,
		Secure:   !cfg.Auth.OIDC.Insecure || CookieSameSite(cfg) == http.SameSiteNoneMode,
		SameSite: CookieSameSite(cfg),
	})
}

// Guards --------------------------------------------------------------------

// requireWrite replaces the old requireAPIKey. It answers the question "may
// this request change the device", and explains the refusal.
func RequireWrite(w http.ResponseWriter, r *http.Request) bool {
	cfg := config.Current()
	identity := Identify(r)
	if identity.CanWrite() {
		return true
	}
	switch {
	case cfg.Auth.Mode == config.AuthModeAPIKey && cfg.Rmediator.APIKey == "":
		httpjson.Error(w, http.StatusForbidden,
			"no credentials are configured: set device.server.api_key, or auth.mode to \"open\" "+
				"for an unprotected local server, or list this machine in auth.trusted_networks")
	case identity.Authenticated:
		httpjson.Error(w, http.StatusForbidden, fmt.Sprintf(
			"%s has read-only access; membership of one of %v is required to make changes",
			identity.User, cfg.Auth.AdminGroups))
	case cfg.Auth.Mode == config.AuthModeAPIKey:
		httpjson.Error(w, http.StatusUnauthorized, "invalid or missing API key")
	default:
		httpjson.Error(w, http.StatusUnauthorized, "authentication required")
	}
	return false
}

// requireRead gates reading, which is open unless the config says otherwise.
func RequireRead(w http.ResponseWriter, r *http.Request) bool {
	if !config.Current().Auth.RequireAuthForReads {
		return true
	}
	if Identify(r).Authenticated {
		return true
	}
	httpjson.Error(w, http.StatusUnauthorized, "authentication required")
	return false
}

// requireAPIKey is kept as the old name so existing handlers read the same.
func RequireAPIKey(w http.ResponseWriter, r *http.Request) bool {
	return RequireWrite(w, r)
}

// readGate wraps a read handler so that, when auth.require_auth_for_reads is
// on, it answers only a caller who has authenticated. requireRead existed for
// a long time with zero call sites, which made the setting inert: it was
// documented, it was reported by /api/auth/me, and it did nothing at all.
// Wrapping at registration rather than inside each handler is what makes
// TestEveryReadRouteIsGated able to prove the coverage by parsing the router.
func ReadGate(h httprouter.Handle) httprouter.Handle {
	return func(w http.ResponseWriter, r *http.Request, p httprouter.Params) {
		if !RequireRead(w, r) {
			return
		}
		h(w, r, p)
	}
}

// readGatePage is the same gate for things a browser navigates to rather than
// fetches. A bare 401 in the address bar is a dead end - there is no way from
// it to a login - so the shell redirects into the flow instead. It carries no
// device state itself, so nothing leaks by rendering it; what would leak is
// the data it then fetches, and those endpoints are behind readGate.
func ReadGatePage(h httprouter.Handle) httprouter.Handle {
	return func(w http.ResponseWriter, r *http.Request, p httprouter.Params) {
		if config.Current().Auth.RequireAuthForReads && !Identify(r).Authenticated {
			if isFramed(r) {
				writeFrameLogin(w)
				return
			}
			http.Redirect(w, r, "/auth/login", http.StatusFound)
			return
		}
		h(w, r, p)
	}
}

// isFramed reports whether the browser is loading this as a frame. Sec-Fetch-Dest
// is set by the browser and cannot be forged by the page being framed, which is
// what makes it usable here; a client that does not send it is treated as a
// normal navigation, which is the behaviour this had before.
func isFramed(r *http.Request) bool {
	switch r.Header.Get("Sec-Fetch-Dest") {
	case "iframe", "frame":
		return true
	}
	return false
}

/* writeFrameLogin answers a framed request that needs a login.
 *
 * Redirecting would be worse than useless here. The flow leaves for the OIDC
 * provider, and a provider worth using refuses to be framed - Authelia sends
 * frame-ancestors 'none' - so the panel ends up blank with the real reason
 * only in the browser console. A dashboard card that is blank for an
 * unexplained reason is indistinguishable from one that is broken.
 *
 * So: say what is wrong, in the frame, with a link that breaks out of it.
 * target="_top" would navigate the whole dashboard away, hence _blank.
 */
func writeFrameLogin(w http.ResponseWriter) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_, _ = io.WriteString(w, `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>RMEdiy</title><style>
html,body{height:100%;margin:0}
body{display:grid;place-items:center;background:#070b12;color:#9fb0c8;
font:13px/1.6 ui-monospace,SFMono-Regular,Menlo,monospace;text-align:center;padding:16px}
a{color:#00e5ff}
</style></head><body><div>
<p>Not signed in to RMEdiy.</p>
<p><a href="/auth/login" target="_blank" rel="noopener">Sign in in a new tab</a>,
then reload this dashboard.</p>
<p style="opacity:.6">The sign-in page cannot run inside a frame, so it has to
open on its own.</p>
</div></body></html>`)
}
