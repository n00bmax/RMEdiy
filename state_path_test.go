package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/n00bmax/RMEdiy/internal/store"
)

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
	if err := os.WriteFile(store.StateFileName, data, 0o644); err != nil {
		t.Fatal(err)
	}

	old := store.StatePath
	store.StatePath = filepath.Join(dir, "canonical.json")
	t.Cleanup(func() { store.StatePath = old })

	got, ok := adoptLegacyState()
	if !ok {
		t.Fatal("the cache in the working directory was not adopted")
	}
	if n := len(got.Devices["totalmix-1"].Channels); n != 196 {
		t.Fatalf("adopted %d channels, want 196", n)
	}
}
