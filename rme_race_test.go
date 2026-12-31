package main

import (
	"encoding/json"
	"sync"
	"testing"

	"github.com/n00bmax/RMEdiy/internal/config"
)

// brokerOnce starts the status broker's fan-out loop for the whole test
// binary.
//
// SetCurrentStatusMap publishes, and Publish is a send on a channel of
// capacity one that only the fan-out loop drains - so without the loop the
// second publish blocks forever. main() starts it in initRmediy() before
// anything can write; a test binary never calls that, which is why this
// helper exists. Stop() closes a channel and cannot be undone, so the loop is
// started once and left running for the binary's lifetime.
var brokerOnce sync.Once

func startTheStatusBroker(t *testing.T) {
	t.Helper()
	brokerOnce.Do(func() {
		go StatusBroker.Start()
		// One subscriber that is never drained, so the fan-out loop's
		// non-blocking send to a full subscriber is exercised too: a stalled
		// console must not wedge the SysEx path.
		StatusBroker.Subscribe()
	})
}

// The ADI-2 status map is written from a goroutine per inbound SysEx message
// and read from every HTTP handler, the websocket hub and the RGB sampler.
// Nothing synchronised any of it, so a burst of status messages - which is
// exactly what the initial full sync after startup is - raced the readers and
// brought the process down with "fatal error: concurrent map writes".
//
// Reported by Bruno Bonfils (asyd) in #5, with a stack from a real ADI-2 DAC.
//
// Run with -race. Without the lock this fails; without -race it may well pass,
// which is why it went unnoticed for so long.
func TestTheStatusMapSurvivesConcurrentReadersAndWriters(t *testing.T) {
	startTheStatusBroker(t)

	previous := statusSnapshot()
	t.Cleanup(func() { replaceStatusMap(previous) })
	replaceStatusMap(map[int]map[int]int{})

	var wg sync.WaitGroup
	const writers, readers, rounds = 4, 4, 200

	// Writers: what SysExListener does, one goroutine per message.
	for w := 0; w < writers; w++ {
		wg.Add(1)
		go func(w int) {
			defer wg.Done()
			for i := 0; i < rounds; i++ {
				SetCurrentStatusMap(map[int]map[int]int{
					w: {1: i, 2: i + 1, 3: i + 2},
				})
			}
		}(w)
	}

	// Readers: the shapes the rest of the program actually uses - a count, a
	// single parameter, and a whole-map marshal for the API and the hub.
	for r := 0; r < readers; r++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := 0; i < rounds; i++ {
				_ = statusLoaded()
				_, _ = statusValue(0, 1)
				if _, err := json.Marshal(statusSnapshot()); err != nil {
					t.Error(err)
					return
				}
			}
		}()
	}

	wg.Wait()
}

// A snapshot must be a copy, or handing it to json.Marshal is no safer than
// handing over the map itself.
func TestAStatusSnapshotDoesNotAliasTheLiveMap(t *testing.T) {
	previous := statusSnapshot()
	t.Cleanup(func() { replaceStatusMap(previous) })
	replaceStatusMap(map[int]map[int]int{4: {11: 1000}})

	snapshot := statusSnapshot()
	snapshot[4][11] = 2500
	snapshot[99] = map[int]int{1: 1}

	if value, ok := statusValue(4, 11); !ok || value != 1000 {
		t.Fatalf("writing to the snapshot reached the live map: got %d, %v", value, ok)
	}
	if _, ok := statusValue(99, 1); ok {
		t.Fatal("adding an address to the snapshot reached the live map")
	}
}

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
