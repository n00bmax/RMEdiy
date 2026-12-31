package store

import (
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
	if got == StateFileName {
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
