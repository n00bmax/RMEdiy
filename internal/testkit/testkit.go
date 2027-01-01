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
	before := config.Current()
	cfg.ApplyDefaults()
	next := before
	next.Auth, next.Rmediator.APIKey = cfg, apiKey
	config.Set(next)
	sum := [32]byte{}
	auth.CookieKey = sum[:]
	return func() {
		now := config.Current()
		now.Auth, now.Rmediator.APIKey = before.Auth, before.Rmediator.APIKey
		config.Set(now)
	}
}

// WithStateFile gives a test an empty folder for whatever is saved.
func WithStateFile(t *testing.T) func() {
	t.Helper()
	store.Settle()
	old := store.StatePath
	store.StatePath = filepath.Join(t.TempDir(), "state.json")
	return func() {
		store.Settle()
		store.StatePath = old
	}
}

// WithLimits runs a test with these volume limits.
func WithLimits(t *testing.T, l config.LimitConfig) {
	before := config.Current()
	next := before
	next.Limits = l
	config.Set(next)
	t.Cleanup(func() { config.Set(before) })
}
