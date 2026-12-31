package config

// Public is the configuration as it may be shown: whether a secret is set, never the secret.
func Public() Config {
	clean := Current()
	if clean.Rmediator.APIKey != "" {
		clean.Rmediator.APIKey = "configured"
	}
	if clean.Auth.OIDC.ClientSecret != "" {
		clean.Auth.OIDC.ClientSecret = "configured"
	}
	if clean.Auth.OIDC.CookieSecret != "" {
		clean.Auth.OIDC.CookieSecret = "configured"
	}
	return clean
}
