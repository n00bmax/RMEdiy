package main

import (
	"os"
	"testing"

	"github.com/n00bmax/RMEdiy/internal/adi"
	"github.com/n00bmax/RMEdiy/internal/config"
)

// -1 turns the repeat off, and has to survive being saved and read again: it was
// stored as 0, which the next start read as "not set" and made 300.
func TestTurningTheRescanOffSurvivesASave(t *testing.T) {
	dir, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	old, oldADI := config.Current(), adi.Available.Load()
	defer func() {
		_ = os.Chdir(dir)
		config.Mu.Lock()
		config.Running = old
		config.Mu.Unlock()
		adi.Available.Store(oldADI)
	}()
	if err := os.Chdir(t.TempDir()); err != nil {
		t.Fatal(err)
	}
	text := "device:\n  id: 114\n  midi_port_in: 0\n  midi_port_out: 0\nmadi:\n  rescan_seconds: -1\n  level_interval_ms: -1\n"
	if err := os.WriteFile("config.yaml", []byte(text), 0o600); err != nil {
		t.Fatal(err)
	}
	for start := 1; start <= 2; start++ {
		config.Mu.Lock()
		config.Running = config.Config{}
		config.Mu.Unlock()
		if err := startConfig(); err != nil {
			t.Fatal(err)
		}
		m := config.Current().MADI
		if m.RescanSeconds >= 0 || m.LevelIntervalMS >= 0 {
			t.Fatalf("start %d: rescan %d, levels %d", start, m.RescanSeconds, m.LevelIntervalMS)
		}
		if err := config.Save("config.yaml", config.Current()); err != nil {
			t.Fatal(err)
		}
	}
}
