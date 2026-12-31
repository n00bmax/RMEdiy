// Package testkit holds what the tests of several packages need: settings and a state
// file of their own, put back afterwards.
package testkit

import (
	"path/filepath"
	"testing"

	"github.com/n00bmax/RMEdiy/internal/auth"
	"github.com/n00bmax/RMEdiy/internal/config"
	"github.com/n00bmax/RMEdiy/internal/store"
)

// WithAuth runs a test with this way of signing in and this API key.
func WithAuth(t *testing.T, cfg config.AuthConfig, apiKey string) func() {
	t.Helper()
	oldAuth, oldKey := config.Running.Auth, config.Running.Rmediator.APIKey
	cfg.ApplyDefaults()
	config.Running.Auth = cfg
	config.Running.Rmediator.APIKey = apiKey
	sum := [32]byte{}
	auth.CookieKey = sum[:]
	return func() { config.Running.Auth, config.Running.Rmediator.APIKey = oldAuth, oldKey }
}

// WithStateFile gives a test an empty folder for whatever is saved.
func WithStateFile(t *testing.T) func() {
	t.Helper()
	old := store.StatePath
	store.StatePath = filepath.Join(t.TempDir(), "state.json")
	return func() { store.StatePath = old }
}

// WithLimits runs a test with these volume limits.
func WithLimits(t *testing.T, l config.LimitConfig) {
	before := config.Current()
	next := before
	next.Limits = l
	config.Set(next)
	t.Cleanup(func() { config.Set(before) })
}
