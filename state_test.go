package main

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/n00bmax/RMEdiy/internal/config"
	"github.com/n00bmax/RMEdiy/internal/store"
)

func withStateFile(t *testing.T) func() {
	t.Helper()
	old := store.StatePath
	store.StatePath = filepath.Join(t.TempDir(), "state.json")
	return func() { store.StatePath = old }
}

// The console has to be usable while the mixer's host is asleep, so the
// channel list and names survive a restart and are marked stale until the
// device confirms them.
func TestChannelsSurviveARestart(t *testing.T) {
	defer withStateFile(t)()

	first := testService(config.TotalMixModeGlobal)
	first.cfg.ID = "ufx"
	first.recordOSC("/level/in/4", []interface{}{float32(-20)})
	first.recordOSC("/input/4/mute", []interface{}{int32(1)})
	if err := first.SetChannelName(4, "Talkback"); err != nil {
		t.Fatalf("SetChannelName: %v", err)
	}

	totalMixesMu.Lock()
	totalMixes = []*TotalMixService{first}
	totalMixesMu.Unlock()
	defer func() {
		totalMixesMu.Lock()
		totalMixes = nil
		totalMixesMu.Unlock()
	}()
	PersistNow()

	if _, err := os.Stat(store.StatePath); err != nil {
		t.Fatalf("no state file written: %v", err)
	}

	// A fresh service with nothing on the wire still knows the layout.
	second := testService(config.TotalMixModeGlobal)
	second.cfg.ID = "ufx"
	second.Restore()

	ch, err := second.channel(4)
	if err != nil {
		t.Fatalf("restored channel missing: %v", err)
	}
	if ch.Name != "Talkback" {
		t.Errorf("restored name = %q, want Talkback", ch.Name)
	}
	if !ch.Custom {
		t.Error("a user-set name should be marked custom")
	}
	if !ch.Mute {
		t.Error("restored mute state lost")
	}
	if status := second.Status(); status["restored"] != true {
		t.Error("restored state should be flagged until the device replies")
	}
}

// Clearing a custom name falls back to the generated one.
func TestClearingACustomNameRestoresTheDefault(t *testing.T) {
	defer withStateFile(t)()

	s := testService(config.TotalMixModeGlobal)
	if err := s.SetChannelName(2, "Guitar"); err != nil {
		t.Fatalf("set: %v", err)
	}
	if err := s.SetChannelName(2, ""); err != nil {
		t.Fatalf("clear: %v", err)
	}
	ch, err := s.channel(2)
	if err != nil {
		t.Fatalf("channel: %v", err)
	}
	if ch.Name != "Input 3" {
		t.Errorf("name after clearing = %q, want Input 3", ch.Name)
	}
	if ch.Custom {
		t.Error("cleared name should no longer be custom")
	}
}

// A corrupt cache must not stop the server starting.
func TestUnreadableStateIsIgnored(t *testing.T) {
	defer withStateFile(t)()
	if err := os.WriteFile(store.StatePath, []byte("{not json"), 0o644); err != nil {
		t.Fatal(err)
	}
	if state := loadState(); len(state.Devices) != 0 {
		t.Errorf("expected an empty state, got %#v", state.Devices)
	}
}

// A channel the meter stream manufactured must not block its saved name.
//
// Restore() skips channels that already exist, and the listener used to be
// started before Restore ran, so TotalMix's level stream had a few
// milliseconds to create "Output 1", "Output 2" and so on. Each one then
// permanently blocked the real name from loading, which is why the names
// kept disappearing across restarts.
func TestRestoreReplacesAGeneratedName(t *testing.T) {
	if isGeneratedName("out", 0, "Output 1") != true {
		t.Fatal(`"Output 1" at out/0 should read as generated`)
	}
	if isGeneratedName("out", 0, "Main Monitors") != false {
		t.Fatal(`"Main Monitors" should not read as generated`)
	}
	if isGeneratedName("in", 2, "Input 3") != true {
		t.Fatal(`"Input 3" at in/2 should read as generated`)
	}
	if isGeneratedName("out", 0, "") != true {
		t.Fatal("an empty name should read as generated")
	}
	// And a name that merely looks similar is left alone.
	if isGeneratedName("out", 0, "Output 1 Left") != false {
		t.Fatal(`"Output 1 Left" should not read as generated`)
	}
}

// A file written before output volume was mapped carries every output at
// -65, beside a mirror holding the real level. The mirror wins, or the
// output strips sit at the bottom until TotalMix happens to resend.
func TestRestoreTakesOutputLevelsFromTheMirror(t *testing.T) {
	defer withStateFile(t)()
	first := testService(config.TotalMixModeGlobal)
	first.cfg.ID = "ufx"
	first.recordOSC("/output/2/volume", []interface{}{float32(-25.5)})
	first.recordOSC("/output/2/balpan", []interface{}{float32(0.25)})
	id, _ := channelIDFor("output", 2)
	first.updateChannel(id, func(c *TotalMixChannel) { c.Level = -65; c.Pan = 0 })
	totalMixesMu.Lock()
	totalMixes = []*TotalMixService{first}
	totalMixesMu.Unlock()
	defer func() {
		totalMixesMu.Lock()
		totalMixes = nil
		totalMixesMu.Unlock()
	}()
	PersistNow()

	second := testService(config.TotalMixModeGlobal)
	second.cfg.ID = "ufx"
	second.Restore()
	ch, err := second.channel(id)
	if err != nil {
		t.Fatal(err)
	}
	if ch.Level != -25.5 || ch.Pan != 0.25 {
		t.Errorf("output 2 restored at level %v pan %v, want -25.5 and 0.25", ch.Level, ch.Pan)
	}
}

// The control mirror holds mutes, solos, group flags, snapshots and the
// control-room extras. All of them arrive only in TotalMix's "send all data
// on start" dump, which fires when the remote is enabled rather than when
// RMEdiy starts. Without caching them a restart left three status addresses
// and nothing else - measured on a live UFX+ - and every page built from the
// mirror was empty until somebody toggled In Use.
func TestTheControlMirrorSurvivesARestart(t *testing.T) {
	defer withStateFile(t)()

	first := testService(config.TotalMixModeGlobal)
	first.cfg.ID = "ufx"
	first.recordOSC("/controlroom/dim", []interface{}{float32(1)})
	first.recordOSC("/controlroom/mono", []interface{}{float32(0)})

	totalMixesMu.Lock()
	totalMixes = []*TotalMixService{first}
	totalMixesMu.Unlock()
	defer func() {
		totalMixesMu.Lock()
		totalMixes = nil
		totalMixesMu.Unlock()
	}()
	PersistNow()

	second := testService(config.TotalMixModeGlobal)
	second.cfg.ID = "ufx"
	second.Restore()

	if len(second.controls) != 2 {
		t.Fatalf("the mirror came back with %d addresses, want 2", len(second.controls))
	}
	if got := second.controls["/controlroom/dim"]; got == nil {
		t.Fatal("/controlroom/dim was not restored")
	}

	// Anything the device has said since we started is newer than the file,
	// so a cached value must not overwrite a live one.
	third := testService(config.TotalMixModeGlobal)
	third.cfg.ID = "ufx"
	third.recordOSC("/controlroom/dim", []interface{}{float32(0)})
	third.Restore()
	if len(third.controls) != 2 {
		t.Fatalf("restore dropped an address the file had: %d", len(third.controls))
	}
	live, _ := third.controls["/controlroom/dim"].Value.(float32)
	if live != 0 {
		t.Fatalf("the cached dim overwrote the live one: got %v, want 0", live)
	}
}
