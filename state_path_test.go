package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

// The cache used to resolve against the working directory, so the installed
// copy and a build from the source tree kept separate ones - and the enable
// dump, which only arrives when the user toggles In Use, lived in whichever
// of the two you were not running.
func TestTheStatePathIsNotRelative(t *testing.T) {
	t.Setenv("RMEDIY_STATE_FILE", "")
	got := resolveStatePath()
	if got == stateFileName {
		t.Skip("no user config directory on this machine; the fallback is correct")
	}
	if !filepath.IsAbs(got) {
		t.Fatalf("state path %q is relative, so it follows the working directory", got)
	}
}

func TestTheStatePathCanBeOverridden(t *testing.T) {
	t.Setenv("RMEDIY_STATE_FILE", filepath.Join(t.TempDir(), "x.json"))
	if got := resolveStatePath(); filepath.Base(got) != "x.json" {
		t.Fatalf("override ignored: %q", got)
	}
}

// Adoption takes the fullest cache, not the newest. A restart writes a
// nearly empty one straight away, so newest would always pick the file that
// had just been truncated - throwing away the dump this exists to rescue.
func TestAdoptionPrefersTheFullestCacheNotTheNewest(t *testing.T) {
	dir := t.TempDir()
	cwd, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chdir(cwd) })
	if err := os.Chdir(dir); err != nil {
		t.Fatal(err)
	}

	full := persistedState{Version: 1, Devices: map[string]PersistedDevice{
		"totalmix-1": {
			ID:       "totalmix-1",
			Channels: make([]PersistedChannel, 196),
			Controls: make([]TotalMixControl, 500),
		},
	}}
	data, err := json.Marshal(full)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(stateFileName, data, 0o644); err != nil {
		t.Fatal(err)
	}

	old := statePath
	statePath = filepath.Join(dir, "canonical.json")
	t.Cleanup(func() { statePath = old })

	got, ok := adoptLegacyState()
	if !ok {
		t.Fatal("the cache in the working directory was not adopted")
	}
	if n := len(got.Devices["totalmix-1"].Channels); n != 196 {
		t.Fatalf("adopted %d channels, want 196", n)
	}
}
