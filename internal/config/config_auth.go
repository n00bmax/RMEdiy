package config

import (
	"fmt"
	"os"
	"runtime"
	"strings"

	"k8s.io/klog/v2"
)

// How somebody proves who they are.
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

func (c *AuthConfig) ApplyDefaults() {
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
