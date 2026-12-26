package main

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
	"os"
	"runtime"
	"strings"
	"time"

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

const (
	// AuthModeOpen disables authorisation entirely: every request may change
	// every device. Meant for a machine on a trusted desk where logging in to
	// move a fader is just friction. Never expose a server in this mode to a
	// network you do not control.
	AuthModeOpen    = "open"
	AuthModeAPIKey  = "apikey"
	AuthModeForward = "forward"
	AuthModeOIDC    = "oidc"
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

// AuthConfig is the auth section of config.yaml.
type AuthConfig struct {
	// Mode is apikey, forward or oidc.
	Mode string `yaml:"mode" json:"mode"`
	// AdminGroups grant write access. A user in none of them is a viewer.
	AdminGroups []string `yaml:"admin_groups" json:"admin_groups"`
	// AdminUsers grants write access by username, for setups with no groups.
	AdminUsers []string `yaml:"admin_users" json:"admin_users"`
	// RequireAuthForReads closes off reading as well. Off by default: a wall
	// display showing meters should not need to log in.
	RequireAuthForReads bool `yaml:"require_auth_for_reads" json:"require_auth_for_reads"`
	// TrustedNetworks get full write access with no credentials at all, by
	// source address. This is the "it is my own desk" escape hatch: the
	// machine sitting next to the hardware should not have to log in to move
	// a fader. It is a deliberate relaxation - anything that can reach the
	// port from one of these addresses can change the devices - so it is
	// empty by default and logged loudly when set.
	TrustedNetworks []string `yaml:"trusted_networks" json:"trusted_networks"`

	// TrustedHosts are extra names this server is opened by, for a client on a
	// trusted network. See ownHostName.
	TrustedHosts []string `yaml:"trusted_hosts,omitempty" json:"trusted_hosts,omitempty"`

	// FrameAncestors are the origins allowed to put the console in an
	// iframe, as a CSP frame-ancestors list - "https://ha.example.net", or
	// "'self'". Empty sends no header, which is what a browser treats as
	// "anyone may frame this" and is how RMEdiy has always behaved.
	//
	// It exists because of CrossSiteCookie below. Lax is what stops another
	// site acting as you in a frame; turning it off without saying who may
	// frame you is a clickjacking hole, so the two are interlocked rather
	// than merely documented together.
	FrameAncestors []string `yaml:"frame_ancestors" json:"frame_ancestors"`

	Forward ForwardAuthConfig `yaml:"forward" json:"forward"`
	OIDC    OIDCConfig        `yaml:"oidc" json:"oidc"`
}

type ForwardAuthConfig struct {
	// TrustedProxies are the addresses or CIDRs whose identity headers are
	// believed. Without this anyone could set Remote-User and be an admin.
	TrustedProxies []string `yaml:"trusted_proxies" json:"trusted_proxies"`
	UserHeader     string   `yaml:"user_header" json:"user_header"`
	GroupsHeader   string   `yaml:"groups_header" json:"groups_header"`
	EmailHeader    string   `yaml:"email_header" json:"email_header"`
	NameHeader     string   `yaml:"name_header" json:"name_header"`
}

type OIDCConfig struct {
	Issuer       string `yaml:"issuer" json:"issuer"`
	ClientID     string `yaml:"client_id" json:"client_id"`
	ClientSecret string `yaml:"client_secret" json:"client_secret,omitempty"`
	// ClientSecretFile reads the secret from disk instead, so it never has to
	// be pasted into config.yaml - which is git-tracked. The file is expected
	// to be mode 600 and to contain the secret and nothing else; surrounding
	// whitespace is trimmed. It wins over ClientSecret when both are set.
	ClientSecretFile string   `yaml:"client_secret_file" json:"client_secret_file,omitempty"`
	RedirectURL      string   `yaml:"redirect_url" json:"redirect_url"`
	Scopes           []string `yaml:"scopes" json:"scopes"`
	// GroupsClaim is where the provider puts group membership. Authelia uses
	// "groups".
	GroupsClaim string `yaml:"groups_claim" json:"groups_claim"`
	// CookieSecret signs the session cookie. Generated at startup if empty,
	// which means sessions do not survive a restart.
	CookieSecret string `yaml:"cookie_secret" json:"cookie_secret,omitempty"`
	// CookieSecretFile is the same idea for the session signing key: keeping
	// it on disk is what makes sessions survive a restart without putting a
	// secret in a tracked file.
	CookieSecretFile string `yaml:"cookie_secret_file" json:"cookie_secret_file,omitempty"`
	CookieName       string `yaml:"cookie_name" json:"cookie_name"`
	// SessionHours is how long a login lasts.
	SessionHours int `yaml:"session_hours" json:"session_hours"`
	// Insecure allows the session cookie over plain HTTP, which is normal on
	// a LAN without TLS.
	Insecure bool `yaml:"insecure" json:"insecure"`
	// CrossSiteCookie sends the session as SameSite=None rather than Lax, so
	// it survives being loaded in a frame on another origin. That is what a
	// Home Assistant Webpage card is: the dashboard is ha.example.net and
	// the console is rmediy.example.net, so a Lax cookie is simply not sent
	// and the frame shows a login it cannot complete.
	//
	// It is off by default and deliberately awkward to turn on. SameSite is
	// the browser's own CSRF defence, so this needs AuthConfig.FrameAncestors
	// to say which origins may frame the console, and it cannot be combined
	// with Insecure - a browser rejects SameSite=None without Secure outright,
	// so that pair would silently drop every session cookie.
	CrossSiteCookie bool `yaml:"cross_site_cookie" json:"cross_site_cookie"`
}

func (c *AuthConfig) applyDefaults() {
	switch c.Mode {
	case AuthModeOpen, AuthModeAPIKey, AuthModeForward, AuthModeOIDC:
	default:
		c.Mode = AuthModeAPIKey
	}
	if c.Forward.UserHeader == "" {
		c.Forward.UserHeader = "Remote-User"
	}
	if c.Forward.GroupsHeader == "" {
		c.Forward.GroupsHeader = "Remote-Groups"
	}
	if c.Forward.EmailHeader == "" {
		c.Forward.EmailHeader = "Remote-Email"
	}
	if c.Forward.NameHeader == "" {
		c.Forward.NameHeader = "Remote-Name"
	}
	if len(c.Forward.TrustedProxies) == 0 {
		c.Forward.TrustedProxies = []string{"127.0.0.1", "::1"}
	}
	if len(c.OIDC.Scopes) == 0 {
		c.OIDC.Scopes = []string{"openid", "profile", "email", "groups"}
	}
	if c.OIDC.GroupsClaim == "" {
		c.OIDC.GroupsClaim = "groups"
	}
	// A secret read from a file never appears in config.yaml, which is the
	// house rule for this homelab and a good one: config.yaml is tracked.
	if v, err := secretFromFile(c.OIDC.ClientSecretFile); err != nil {
		klog.Errorf("auth.oidc.client_secret_file: %v", err)
	} else if v != "" {
		c.OIDC.ClientSecret = v
	}
	if v, err := secretFromFile(c.OIDC.CookieSecretFile); err != nil {
		klog.Errorf("auth.oidc.cookie_secret_file: %v", err)
	} else if v != "" {
		c.OIDC.CookieSecret = v
	}
	if c.OIDC.CookieName == "" {
		c.OIDC.CookieName = "rmediy_session"
	}
	if c.OIDC.SessionHours == 0 {
		c.OIDC.SessionHours = 12
	}
}

// cookieKey is the HMAC key for session cookies.
var cookieKey []byte

func initAuth() {
	applyAuthDefaults()
	// After the defaults, not before: every read below depends on them, and
	// a snapshot taken first reports auth.mode as empty.
	cfg := currentConfig()
	secret := cfg.Auth.OIDC.CookieSecret
	if secret == "" {
		buf := make([]byte, 32)
		if _, err := rand.Read(buf); err != nil {
			klog.ErrorS(err, "could not generate a session key")
		}
		cookieKey = buf
		if cfg.Auth.Mode == AuthModeOIDC {
			klog.Warning("auth.oidc.cookie_secret is empty; sessions will not survive a restart")
		}
	} else {
		sum := sha256.Sum256([]byte(secret))
		cookieKey = sum[:]
	}
	switch cfg.Auth.Mode {
	case AuthModeOpen:
		klog.Warning("auth.mode is \"open\": anyone who can reach this server can change the devices")
		if cfg.Rmediator.IP != "127.0.0.1" && cfg.Rmediator.IP != "localhost" {
			klog.Warningf("open mode with device.server.ip %q exposes write access to the network",
				cfg.Rmediator.IP)
		}
	case AuthModeAPIKey:
	default:
		klog.Infof("auth mode: %s, admin groups %v", cfg.Auth.Mode, cfg.Auth.AdminGroups)
	}
	if len(cfg.Auth.TrustedNetworks) > 0 {
		klog.Warningf("auth.trusted_networks grants unauthenticated write access to %v",
			cfg.Auth.TrustedNetworks)
	}
	if cfg.Auth.Mode == AuthModeOIDC {
		if err := startOIDC(); err != nil {
			klog.ErrorS(err, "OIDC setup failed; falling back to the API key")
			setAuthModeAPIKey()
		}
	}
}

// roleFor decides what a set of groups is allowed to do.
// secretFromFile reads a secret from disk, trimming the trailing newline an
// editor or `openssl rand ... > file` leaves behind. An empty path means "not
// configured" and is not an error. A file readable by anyone is reported but
// still used: refusing to start would be worse than a loud warning, and on
// Windows the permission bits do not mean what they do on Linux anyway.
func secretFromFile(path string) (string, error) {
	if strings.TrimSpace(path) == "" {
		return "", nil
	}
	info, err := os.Stat(path)
	if err != nil {
		return "", fmt.Errorf("cannot read %s: %w", path, err)
	}
	if runtime.GOOS != "windows" && info.Mode().Perm()&0o077 != 0 {
		klog.Warningf("SECURITY: %s is mode %#o - a secret file should be 600", path, info.Mode().Perm())
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return "", fmt.Errorf("cannot read %s: %w", path, err)
	}
	secret := strings.TrimSpace(string(data))
	if secret == "" {
		return "", fmt.Errorf("%s is empty", path)
	}
	return secret, nil
}

func roleFor(user string, groups []string) Role {
	cfg := currentConfig()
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
func identify(r *http.Request) Identity {
	cfg := currentConfig()
	// Open mode short-circuits everything. Deliberately first, so there is no
	// path where some other check could accidentally downgrade it.
	if cfg.Auth.Mode == AuthModeOpen {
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
	case AuthModeForward:
		if identity, ok := identifyForward(r); ok {
			return identity
		}
	case AuthModeOIDC:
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
	cfg := currentConfig()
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
		Role:          roleFor(user, groups),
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
	return ipInList(remoteAddr, currentConfig().Auth.Forward.TrustedProxies)
}

// trustedNetwork reports whether a request comes from an address granted
// unauthenticated write access.
func trustedNetwork(remoteAddr string) bool {
	return ipInList(remoteAddr, currentConfig().Auth.TrustedNetworks)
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
	cfg := currentConfig().Auth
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

type session struct {
	User    string   `json:"u"`
	Name    string   `json:"n,omitempty"`
	Email   string   `json:"e,omitempty"`
	Groups  []string `json:"g,omitempty"`
	Expires int64    `json:"x"`
}

func signSession(s session) (string, error) {
	payload, err := json.Marshal(s)
	if err != nil {
		return "", err
	}
	body := base64.RawURLEncoding.EncodeToString(payload)
	mac := hmac.New(sha256.New, cookieKey)
	mac.Write([]byte(body))
	return body + "." + base64.RawURLEncoding.EncodeToString(mac.Sum(nil)), nil
}

func verifySession(value string) (session, bool) {
	body, signature, ok := strings.Cut(value, ".")
	if !ok {
		return session{}, false
	}
	mac := hmac.New(sha256.New, cookieKey)
	mac.Write([]byte(body))
	expected := base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
	if subtle.ConstantTimeCompare([]byte(signature), []byte(expected)) != 1 {
		return session{}, false
	}
	payload, err := base64.RawURLEncoding.DecodeString(body)
	if err != nil {
		return session{}, false
	}
	var s session
	if err := json.Unmarshal(payload, &s); err != nil {
		return session{}, false
	}
	if time.Now().Unix() > s.Expires {
		return session{}, false
	}
	return s, true
}

func identifySession(r *http.Request) (Identity, bool) {
	cookie, err := r.Cookie(currentConfig().Auth.OIDC.CookieName)
	if err != nil {
		return Identity{}, false
	}
	s, ok := verifySession(cookie.Value)
	if !ok {
		return Identity{}, false
	}
	return Identity{
		Authenticated: true,
		User:          s.User,
		Name:          s.Name,
		Email:         s.Email,
		Groups:        s.Groups,
		Role:          roleFor(s.User, s.Groups),
		Via:           "oidc",
	}, true
}

/* cookieSameSite answers Lax unless cross-site embedding is both asked for
 * and safe to grant. The guard is here rather than at load time because the
 * config can be rewritten from the console: a setting that validated once at
 * startup would not stay true. A refusal is silent on purpose at this depth -
 * validateEmbedding reports it once, where somebody will read it. */
func cookieSameSite(cfg Config) http.SameSite {
	if embeddingAllowed(cfg) {
		return http.SameSiteNoneMode
	}
	return http.SameSiteLaxMode
}

func embeddingAllowed(cfg Config) bool {
	return cfg.Auth.OIDC.CrossSiteCookie &&
		len(cfg.Auth.FrameAncestors) > 0 &&
		!cfg.Auth.OIDC.Insecure
}

// validateEmbedding explains a cross_site_cookie that will not take effect.
// Returning the reason rather than logging it lets the startup path and the
// config form say the same thing.
func validateEmbedding(cfg Config) string {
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

func setSessionCookie(w http.ResponseWriter, s session) error {
	cfg := currentConfig()
	value, err := signSession(s)
	if err != nil {
		return err
	}
	http.SetCookie(w, &http.Cookie{
		Name:     cfg.Auth.OIDC.CookieName,
		Value:    value,
		Path:     "/",
		HttpOnly: true,
		Secure:   !cfg.Auth.OIDC.Insecure || cookieSameSite(cfg) == http.SameSiteNoneMode,
		SameSite: cookieSameSite(cfg),
		Expires:  time.Unix(s.Expires, 0),
	})
	return nil
}

// clearSessionCookie has to match setSessionCookie's attributes or the
// browser keeps the old cookie alongside the empty one and the logout does
// nothing: Name, Path, Secure and SameSite are all part of a cookie's identity.
func clearSessionCookie(w http.ResponseWriter) {
	cfg := currentConfig()
	http.SetCookie(w, &http.Cookie{
		Name:     cfg.Auth.OIDC.CookieName,
		Value:    "",
		Path:     "/",
		HttpOnly: true,
		MaxAge:   -1,
		Secure:   !cfg.Auth.OIDC.Insecure || cookieSameSite(cfg) == http.SameSiteNoneMode,
		SameSite: cookieSameSite(cfg),
	})
}

// Guards --------------------------------------------------------------------

// requireWrite replaces the old requireAPIKey. It answers the question "may
// this request change the device", and explains the refusal.
func requireWrite(w http.ResponseWriter, r *http.Request) bool {
	cfg := currentConfig()
	identity := identify(r)
	if identity.CanWrite() {
		return true
	}
	switch {
	case cfg.Auth.Mode == AuthModeAPIKey && cfg.Rmediator.APIKey == "":
		writeAPIError(w, http.StatusForbidden,
			"no credentials are configured: set device.server.api_key, or auth.mode to \"open\" "+
				"for an unprotected local server, or list this machine in auth.trusted_networks")
	case identity.Authenticated:
		writeAPIError(w, http.StatusForbidden, fmt.Sprintf(
			"%s has read-only access; membership of one of %v is required to make changes",
			identity.User, cfg.Auth.AdminGroups))
	case cfg.Auth.Mode == AuthModeAPIKey:
		writeAPIError(w, http.StatusUnauthorized, "invalid or missing API key")
	default:
		writeAPIError(w, http.StatusUnauthorized, "authentication required")
	}
	return false
}

// requireRead gates reading, which is open unless the config says otherwise.
func requireRead(w http.ResponseWriter, r *http.Request) bool {
	if !currentConfig().Auth.RequireAuthForReads {
		return true
	}
	if identify(r).Authenticated {
		return true
	}
	writeAPIError(w, http.StatusUnauthorized, "authentication required")
	return false
}

// requireAPIKey is kept as the old name so existing handlers read the same.
func requireAPIKey(w http.ResponseWriter, r *http.Request) bool {
	return requireWrite(w, r)
}

// readGate wraps a read handler so that, when auth.require_auth_for_reads is
// on, it answers only a caller who has authenticated. requireRead existed for
// a long time with zero call sites, which made the setting inert: it was
// documented, it was reported by /api/auth/me, and it did nothing at all.
// Wrapping at registration rather than inside each handler is what makes
// TestEveryReadRouteIsGated able to prove the coverage by parsing the router.
func readGate(h httprouter.Handle) httprouter.Handle {
	return func(w http.ResponseWriter, r *http.Request, p httprouter.Params) {
		if !requireRead(w, r) {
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
func readGatePage(h httprouter.Handle) httprouter.Handle {
	return func(w http.ResponseWriter, r *http.Request, p httprouter.Params) {
		if currentConfig().Auth.RequireAuthForReads && !identify(r).Authenticated {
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
