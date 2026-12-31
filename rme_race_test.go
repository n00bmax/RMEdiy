package main

import (
	"sync"
	"testing"

	"github.com/n00bmax/RMEdiy/internal/config"
)

// Saving from the console replaces the whole config struct while handler
// goroutines read it. A torn read there is subtler than a crash - a wrong port
// number or a half-applied auth mode - so it would not have announced itself.
func TestTheConfigSurvivesAConcurrentSave(t *testing.T) {
	previous := config.Current()
	t.Cleanup(func() { config.Set(previous) })

	var wg sync.WaitGroup
	const rounds = 300

	wg.Add(1)
	go func() {
		defer wg.Done()
		for i := 0; i < rounds; i++ {
			next := previous
			next.Rmediator.Port = []string{"3333", "3334"}[i%2]
			next.Auth.Mode = config.AuthModeAPIKey
			config.Set(next)
		}
	}()

	for r := 0; r < 4; r++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := 0; i < rounds; i++ {
				cfg := config.Current()
				if cfg.Rmediator.Port != "3333" && cfg.Rmediator.Port != "3334" &&
					cfg.Rmediator.Port != previous.Rmediator.Port {
					t.Errorf("torn read: port %q", cfg.Rmediator.Port)
					return
				}
			}
		}()
	}

	wg.Add(1)
	go func() {
		defer wg.Done()
		for i := 0; i < rounds; i++ {
			config.SetRGBSource(config.RGBSourceManual)
			_ = sanitizedConfig()
		}
	}()

	wg.Wait()
}
