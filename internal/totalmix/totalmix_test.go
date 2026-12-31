package totalmix

import (
	"context"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/n00bmax/RMEdiy/internal/adi"
	"github.com/n00bmax/RMEdiy/internal/config"
	"github.com/n00bmax/RMEdiy/internal/osc"
	"github.com/n00bmax/RMEdiy/internal/store"
	"github.com/n00bmax/RMEdiy/internal/testkit"
	"github.com/n00bmax/RMEdiy/internal/tmremote"
)

// RME's table gives the curve; its ends and the corner at -6 dB are fixed points.
func TestLinearFadersFollowRMEsCurve(t *testing.T) {
	for _, db := range []float32{6, 0, -6, -20, -60} {
		if got := faderLinToDB(dbToFaderLin(db)); math.Abs(float64(got-db)) > 0.1 {
			t.Errorf("%.1f dB came back as %.2f", db, got)
		}
	}
	if got := faderLinToDB(0); got != OffDB {
		t.Errorf("a closed linear fader reads %.1f dB", got)
	}
}

func TestHistoryKeepsOneEntryForADrag(t *testing.T) {
	var h deskHistory
	now := time.Now()
	for i := 0; i < 20; i++ {
		now = now.Add(50 * time.Millisecond)
		h.note("/output/0/volume", float32(-i), float32(-i-1), "RMEdiy", now)
	}
	h.note("/output/0/volume", -20, -20.2, "TotalMix", now) // its answer, rounded
	h.note("/output/0/groupflags", 0, 4096, "TotalMix", now)
	h.note("/level/out/0", -60, -20, "TotalMix", now)
	got := h.list()
	if len(got) != 1 || got[0].From != 0 || got[0].To != -20.2 || got[0].By != "RMEdiy" {
		t.Fatalf("a drag left %+v", got)
	}
	h.note("/output/0/volume", -20.2, -10, "TotalMix", now.Add(time.Minute))
	if got = h.list(); len(got) != 2 || got[0].To != -10 || got[0].By != "TotalMix" {
		t.Fatalf("a later change should be its own entry, newest first: %+v", got)
	}
}

func TestHistoryFoldsASnapshotIntoOneEntry(t *testing.T) {
	var h deskHistory
	now := time.Now()
	h.note("/output/0/mute", 0, 1, "RMEdiy", now)
	now = now.Add(time.Minute)
	for i := 0; i < 5000; i++ {
		h.note(fmt.Sprintf("/mix/in/%d/%d/fader", i/50, i%50), -300, 0, "TotalMix", now.Add(time.Duration(i)*time.Millisecond/10))
	}
	got := h.list()
	if len(got) != 2 || got[0].Count != 5000 || got[1].Address != "/output/0/mute" {
		t.Fatalf("got %d entries, first %+v", len(got), got[0])
	}
	h.note("/output/0/mute", 1, 0, "RMEdiy", now.Add(time.Minute))
	if got = h.list(); len(got) != 3 || got[0].Address != "/output/0/mute" {
		t.Fatalf("a change after the snapshot was folded into it: %+v", got[0])
	}
}

func spanValues(t *testing.T, text string) []float64 {
	t.Helper()
	b, err := base64.StdEncoding.DecodeString(text)
	if err != nil {
		t.Fatal(err)
	}
	var out []float64
	for i := 0; i < len(b); i += 2 {
		v := int16(binary.LittleEndian.Uint16(b[i:]))
		if v == levelHistoryNone {
			out = append(out, math.Inf(-1))
			continue
		}
		out = append(out, float64(v)/10)
	}
	return out
}

func TestTheLevelHistoryKeepsMeanPowerAndTheHighestPeak(t *testing.T) {
	h := &levelHistory{}
	at := time.Unix(5000, 0)
	look := func(rms float32, peak map[string]float32) {
		h.add(at, map[string][2]float32{"out/0": {rms, 0}}, func() map[string]float32 { return peak })
		at = at.Add(500 * time.Millisecond)
	}
	look(-20, nil)
	look(-60, nil)
	look(-30, map[string]float32{"out/0": -7.3, "in/0": -50})
	first, last, got := h.span(0)
	if first != 5000 || last != 5000 {
		t.Fatalf("from %d to %d", first, last)
	}
	// Half the time at -20 is 3 dB less, not the -40 between the two.
	if v := spanValues(t, got["out/0"].RMS); len(v) != 1 || v[0] != -23 {
		t.Errorf("average %v", v)
	}
	if v := spanValues(t, got["out/0"].Peak); v[0] != -7.3 {
		t.Errorf("peak %v", v)
	}
	if v := spanValues(t, got["in/0"].RMS); !math.IsInf(v[0], -1) {
		t.Errorf("a channel with no RMS has the average %v", v)
	}
	// Asleep for four seconds, then TotalMix does not answer.
	at = at.Add(4 * time.Second)
	look(-30, nil)
	_, last, got = h.span(5000)
	v := spanValues(t, got["out/0"].RMS)
	if len(v) != int(last-5000+1) || v[1] != -30 || !math.IsInf(v[2], -1) {
		t.Errorf("after a gap %v up to %d", v, last)
	}
	if p := spanValues(t, got["out/0"].Peak); !math.IsInf(p[1], -1) {
		t.Errorf("a peak while TotalMix does not answer: %v", p)
	}
	if _, _, none := h.span(last + 1); len(none) != 0 {
		t.Error("seconds that are not over yet were given")
	}
	// It never gives more than it holds, however long it ran.
	at = at.Add(3 * levelHistorySeconds * time.Second)
	look(-30, nil)
	first, last, _ = h.span(0)
	if last-first+1 != levelHistorySeconds {
		t.Errorf("%d seconds kept", last-first+1)
	}
	at = time.Unix(100, 0) // the clock was set back
	look(-30, nil)
	look(-30, nil)
	look(-30, nil)
	if first, last, _ = h.span(0); first != 100 || last != 100 {
		t.Errorf("after the clock was set back: %d to %d", first, last)
	}
}

// The clock and the feed both add, and one can come a moment late over a second's end.
func TestALateFrameDoesNotClearTheHistory(t *testing.T) {
	h := &levelHistory{}
	none := func() map[string]float32 { return nil }
	frame := map[string][2]float32{"out/0": {-20, 0}}
	for _, ms := range []int64{4999100, 5000100, 5001000, 5000999, 5001500, 5002000} {
		h.add(time.UnixMilli(ms), frame, none)
	}
	if first, last, got := h.span(0); first != 4999 || last != 5001 || len(got) != 1 {
		t.Errorf("kept %d to %d, %d channels", first, last, len(got))
	}
}

func TestAPeakBetweenTwoLooksIsKept(t *testing.T) {
	s := New(config.TotalMixConfig{Enabled: true, Mode: config.TotalMixModeGlobal})
	for _, db := range []float32{-30, -4, -40} {
		s.applyOSC("/level/out/0", []interface{}{db})
	}
	s.mu.Lock()
	s.online = true
	s.mu.Unlock()
	if got := s.peaksSince()["out/0"]; got != -4 {
		t.Errorf("the highest was %v", got)
	}
	if got := s.peaksSince()["out/0"]; got != -40 {
		t.Errorf("later the standing level is %v", got)
	}
	s.mu.Lock()
	s.online = false
	s.mu.Unlock()
	if s.peaksSince() != nil {
		t.Error("levels of a desk that does not answer")
	}
}

// Feeds a moving level as TotalMix sends it: the highest of the last hold time.
func heldFeed(h *holdWatch, hold time.Duration, from time.Time, frames int) time.Time {
	const step = 50 * time.Millisecond
	level := func(i int) float64 { return -20 + 6*math.Sin(float64(i)*0.9) + 4*math.Sin(float64(i)*0.37) }
	for i := range frames {
		top := math.Inf(-1)
		for back := 0; time.Duration(back)*step <= hold; back++ {
			top = max(top, level(i-back))
		}
		h.note("out/0", float32(top), from.Add(time.Duration(i)*step))
	}
	return from.Add(time.Duration(frames) * step)
}

func TestHoldWatchTellsALivePeakFromAHeldOne(t *testing.T) {
	var h holdWatch
	at := heldFeed(&h, 2*time.Second, time.Unix(1000, 0), 1200)
	if h.short {
		t.Fatal("a peak held for two seconds was taken for a live one")
	}
	at = heldFeed(&h, 100*time.Millisecond, at, 200)
	if !h.short {
		t.Fatal("a peak held for 0.1 s was not taken for a live one")
	}
	heldFeed(&h, 2*time.Second, at, 4000)
	if h.short {
		t.Fatal("still live after the hold time went back to two seconds")
	}
}

func TestLevelsComeFromRemoteOnlyWhileItsPeakIsLive(t *testing.T) {
	s := &Service{totalMixCore: &totalMixCore{}}
	s.online, s.device = true, "Desk"
	s.channels = map[int]*Channel{0: {Key: "out/0", Bus: BusOutput}, 1: {Key: "out/1", Bus: BusOutput, Index: 1}, 2: {Key: "out/2", Bus: BusOutput, Index: 2}}
	s.meters = map[string]float32{"out/0": -30, "madi/x": -5}
	frame := func(peaks ...float32) {
		row := []tmremote.Reading{}
		for _, p := range peaks {
			row = append(row, tmremote.Reading{RMS: p - 10, Peak: p})
		}
		s.rms.device, s.rms.at, s.rms.post, s.rms.rows = "Desk", time.Now(), true, tmremote.Rows{nil, nil, row}
		s.noteRemoteLevelsLocked(s.rms.at)
	}
	frame(-12, -20, -108)
	if got := s.Meters()["out/0"]; got != -30 {
		t.Fatalf("a held peak was used as a level: %v", got)
	}
	s.rms.hold.short = true
	frame(-12, -20, -108)
	got := s.Meters()
	if got["out/0"] != -12 || got["out/1"] != -20 || got["madi/x"] != -5 {
		t.Fatalf("levels are not Remote's: %v", got)
	}
	if _, listed := got["out/2"]; listed {
		t.Fatal("a channel on which nothing was heard is listed")
	}
	frame(-200, -200, -200)
	if got := s.Meters()["out/1"]; got != levelSilence {
		t.Fatalf("silence reads %v", got)
	}
	if top := s.peaksSince()["out/1"]; top != -20 {
		t.Fatalf("the highest level between two looks is lost: %v", top)
	}
	frame(-20, -20, -200)
	s.peaksSince()
	s.applyOSC("/level/out/0", []interface{}{float32(-2)})
	if top := s.peaksSince()["out/0"]; top != -20 {
		t.Fatalf("the history has OSC's peak %v while the meters show Remote's", top)
	}
	s.applyOSC("/level/out/0", []interface{}{float32(-30)})
	s.rms.post = false
	if got := s.Meters()["out/0"]; got != -30 {
		t.Fatalf("a level from before the EQ was used: %v", got)
	}
	s.rms.post, s.rms.at = true, time.Now().Add(-2*time.Second)
	if got := s.Meters(); got["out/0"] != -30 || len(got) != 2 {
		t.Fatalf("no fallback to OSC: %v", got)
	}
}

func TestVolumeLimitHoldsOutputsOnly(t *testing.T) {
	testkit.WithLimits(t, config.LimitConfig{Enabled: true, OutputsDB: -10, ADIDB: -20})
	for _, c := range []struct {
		address string
		in      interface{}
		want    interface{}
	}{
		{"/output/0/volume", float32(0), float32(-10)},
		{"/output/0/volume", int32(3), float32(-10)},
		{"/output/0/volume", float32(-30), float32(-30)},
		{"/output/0/mute", int32(1), int32(1)},
		{"/mix/in/0/0/fader", float32(0), float32(0)},
		{"/input/0/gain", float32(20), float32(20)},
	} {
		if got := limitOSC(c.address, []interface{}{c.in})[0]; got != c.want {
			t.Errorf("%s %v went out as %v, want %v", c.address, c.in, got, c.want)
		}
	}
	lin := limitOSC("/output/0/faderlin", []interface{}{float32(1)})[0].(float32)
	if db := faderLinToDB(lin); db > -9.9 || db < -10.1 {
		t.Errorf("a linear fader went out at %.1f dB with a limit of -10", db)
	}
	if got := adi.Limit(3, 12, 0); got != -200 {
		t.Errorf("ADI-2 volume went out as %d, want -200", got)
	}
	if got := adi.Limit(3, 12, -400); got != -400 {
		t.Errorf("a quieter ADI-2 volume was changed to %d", got)
	}
	if got := adi.Limit(3, 15, 1); got != 1 {
		t.Errorf("ADI-2 mute was changed to %d", got)
	}
}

func TestVolumeLimitIsOffByDefault(t *testing.T) {
	testkit.WithLimits(t, config.LimitConfig{})
	if got := limitOSC("/output/0/volume", []interface{}{float32(6)})[0]; got != float32(6) {
		t.Errorf("no limit is set and 6 dB went out as %v", got)
	}
	if got := adi.Limit(3, 12, 60); got != 60 {
		t.Errorf("no limit is set and the ADI-2 volume went out as %d", got)
	}
}

// Windows reports a packet larger than the buffer as an error. The listener
// used to end on it, and the mixer's feedback with it.
func TestTheOSCListenerSurvivesABadRead(t *testing.T) {
	conn, err := net.ListenUDP("udp", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	got := make(chan int, 4)
	done := make(chan struct{})
	go func() { readUDP(conn, func(p []byte) { got <- len(p) }); close(done) }()

	// A passed deadline makes the read fail without closing the socket.
	_ = conn.SetReadDeadline(time.Now().Add(-time.Second))
	time.Sleep(50 * time.Millisecond)
	_ = conn.SetReadDeadline(time.Time{})

	out, err := net.Dial("udp", conn.LocalAddr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer out.Close()
	// A Mac sends no packet larger than this buffer, which is 9 KB unless set.
	if err := out.(*net.UDPConn).SetWriteBuffer(65535); err != nil {
		t.Fatal(err)
	}
	for _, size := range []int{20000, 12} {
		if _, err := out.Write(make([]byte, size)); err != nil {
			t.Fatal(err)
		}
		select {
		case n := <-got:
			if n != size {
				t.Errorf("read %d bytes of %d", n, size)
			}
		case <-time.After(2 * time.Second):
			t.Fatal("the listener stopped")
		}
	}
	_ = conn.Close()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Error("closing the socket does not end the listener")
	}
}

func TestAnUnknownSendControlLeavesNoSend(t *testing.T) {
	s := New(config.TotalMixConfig{Enabled: true, Mode: config.TotalMixModeGlobal, MaxChannels: 64})
	if _, ok := s.applyMixSend("/mix/in/3/4/nonsense", 1); ok || len(s.sends) != 0 {
		t.Errorf("ok=%v, %d send(s) kept", ok, len(s.sends))
	}
}

// The ring's index must agree with the ring, also after it has wrapped.
func TestTheLogKnowsWhichAddressesItHolds(t *testing.T) {
	s := New(config.TotalMixConfig{Enabled: true, Mode: config.TotalMixModeGlobal, MaxChannels: 64})
	s.logOSC("/first", nil, "")
	for i := 0; i < oscLogSize; i++ {
		s.logOSC("/later", nil, "")
	}
	if s.hasLogged("/first") || !s.hasLogged("/later") || len(s.logged) != 1 {
		t.Errorf("index after wrapping: %v", s.logged)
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
			Controls: make([]Control, 500),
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

// A corrupt cache must not stop the server starting.
func TestUnreadableStateIsIgnored(t *testing.T) {
	defer testkit.WithStateFile(t)()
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

// TotalMix reports some values as display strings, and in locales that use a
// decimal comma they arrive as "-1,5 dB".
func TestFirstOSCFloatParsesDisplayStrings(t *testing.T) {
	cases := map[string]float32{
		"-12.1 dB": -12.1,
		"-1,5 dB":  -1.5,
		"0.0 dB":   0,
		"-oo dB":   MinDB,
	}
	for input, want := range cases {
		got, ok := osc.FirstFloat([]interface{}{input})
		if !ok {
			t.Errorf("firstOSCFloat(%q) failed", input)
			continue
		}
		if math.Abs(float64(got-want)) > 0.001 {
			t.Errorf("firstOSCFloat(%q) = %v, want %v", input, got, want)
		}
	}
}

func TestDBScalingRoundTrips(t *testing.T) {
	for _, db := range []float32{-65, -40, -20, -6, 0, 3, 6} {
		back := totalMixOSCToDB(totalMixDBToOSC(db))
		if math.Abs(float64(back-db)) > 0.01 {
			t.Errorf("dB %v round tripped to %v", db, back)
		}
	}
	if got := totalMixDBToOSC(0); math.Abs(float64(got-0.75)) > 0.001 {
		t.Errorf("unity maps to %v, want 0.75 of travel", got)
	}
	if got := ClampDB(12); got != MaxDB {
		t.Errorf("clampDB(12) = %v, want %v", got, MaxDB)
	}
}

// A meter is evidence that a channel exists. Global OSC streams levels before
// any routing dump arrives, and the mixer and meter bridge both iterate
// channels - so a meter that does not create its channel renders as
// "no channels reporting" while values are plainly arriving.
func TestMetersCreateTheirChannel(t *testing.T) {
	cfg := config.TotalMixConfig{Enabled: true, Mode: config.TotalMixModeGlobal}
	s := New(cfg)
	if len(s.Channels()) != 0 {
		t.Fatalf("expected no channels to start, got %d", len(s.Channels()))
	}

	s.recordOSC("/level/in/8", []interface{}{float32(-22.5)})
	s.recordOSC("/level/out/63", []interface{}{float32(-6)})

	// A bus numbered from 0 has no holes, so in/8 brings in/0..7 with it
	// and out/63 brings out/0..62 - 9 inputs and 64 outputs. What is being
	// checked here is that only the two buses mentioned exist, and that
	// each stops at the index that was mentioned.
	channels := s.Channels()
	if len(channels) != 9+64 {
		t.Fatalf("got %d channels, want %d: %#v", len(channels), 9+64, channels)
	}

	byKey := map[string]*Channel{}
	for _, ch := range channels {
		byKey[ch.Key] = ch
	}
	if byKey["in/8"] == nil || byKey["in/8"].Type != "input" {
		t.Errorf("input 8 missing or wrong type: %#v", byKey["in/8"])
	}
	if byKey["out/63"] == nil || byKey["out/63"].Type != "output" {
		t.Errorf("output 63 missing or wrong type: %#v", byKey["out/63"])
	}
	if got := s.Meters()["in/8"]; got != -22.5 {
		t.Errorf("meter value = %v, want -22.5", got)
	}
}

// The classic layout meters a stereo pair per slot, so both sides have to
// resolve to the one channel rather than inventing "10L" and "10R".
func TestClassicStereoMetersCreateOneChannel(t *testing.T) {
	cfg := config.TotalMixConfig{Enabled: true, Mode: config.TotalMixModeClassic}
	s := New(cfg)
	s.selectedBus = busPlayback
	s.selectedBank = 8

	s.recordOSC("/1/level3Left", []interface{}{float32(0.5)})
	s.recordOSC("/1/level3Right", []interface{}{float32(0.5)})

	// Both halves of a stereo pair land on one channel, so the highest
	// index reached is pb/10 and nothing exists above it. The channels
	// below come from the gap fill, which is a separate rule.
	channels := s.Channels()
	last := channels[len(channels)-1]
	if last.Key != "pb/10" {
		t.Errorf("highest channel = %q, want pb/10", last.Key)
	}
	if len(channels) != 11 {
		t.Fatalf("got %d channels, want pb/0..10", len(channels))
	}
}

// The OSC listener binds all interfaces and cannot authenticate, because
// TotalMix does not. Every distinct inbound address allocates a mirror entry
// that is never evicted, so without a cap any host that can reach the port
// grows RMEdiy's memory without limit by sending addresses that mean nothing.
// Measured against a live instance before the cap existed: 2000 junk
// addresses sent, 2000 retained.
func TestTheMirroredAddressSpaceIsBounded(t *testing.T) {
	cfg := config.TotalMixConfig{Enabled: true, Mode: config.TotalMixModeGlobal, MaxControls: 50}
	s := New(cfg)

	for i := 0; i < 500; i++ {
		s.rememberControl(fmt.Sprintf("/junk/%d/x", i), []interface{}{float32(1)}, "unmatched")
	}

	got := len(s.Controls(""))
	if got > cfg.MaxControls {
		t.Fatalf("the mirror grew to %d entries with max_controls = %d", got, cfg.MaxControls)
	}
	if dropped := s.controlsDropped.Load(); dropped == 0 {
		t.Error("addresses were refused but controls_dropped stayed at 0, so a full mirror is invisible")
	}
}

// Refusing new addresses must not stop the mirror tracking the device it was
// already built from: an update to a known address still has to apply, or a
// flood would freeze every real control at whatever value it last held.
func TestAFullMirrorStillUpdatesTheAddressesItKnows(t *testing.T) {
	cfg := config.TotalMixConfig{Enabled: true, Mode: config.TotalMixModeGlobal, MaxControls: 2}
	s := New(cfg)

	s.rememberControl("/real/one", []interface{}{float32(1)}, "matched")
	s.rememberControl("/real/two", []interface{}{float32(2)}, "matched")
	for i := 0; i < 20; i++ {
		s.rememberControl(fmt.Sprintf("/flood/%d", i), []interface{}{float32(9)}, "unmatched")
	}
	s.rememberControl("/real/one", []interface{}{float32(42)}, "matched")

	var found bool
	for _, c := range s.Controls("") {
		if c.Address == "/real/one" {
			found = true
			if c.Value != float32(42) {
				t.Errorf("/real/one held %v after the flood, want 42", c.Value)
			}
		}
	}
	if !found {
		t.Fatal("/real/one was evicted by junk; the cap must refuse new addresses, not drop known ones")
	}
}

// The same exposure as the control mirror, on a different map: a meter index
// arrives from an unauthenticated listener and keys an entry that is never
// evicted. Measured against a live instance before the bound existed: 1500
// out-of-range indices sent, 1500 meter keys retained.
func TestAnOutOfRangeMeterIndexIsRefused(t *testing.T) {
	cfg := config.TotalMixConfig{Enabled: true, Mode: config.TotalMixModeGlobal, MaxChannels: 96}
	s := New(cfg)

	for _, address := range []string{
		"/level/in/96",
		"/level/in/100000",
		"/level/out/-1",
		"/level/pb/999999",
	} {
		if key, _, ok := s.meterKey(address); ok {
			t.Errorf("meterKey(%q) was accepted as %q; it is outside max_channels", address, key)
		}
	}

	// The channels that do exist must still meter, or the bound has broken
	// the thing it was protecting.
	for _, address := range []string{"/level/in/0", "/level/in/95", "/level/out/7"} {
		if _, _, ok := s.meterKey(address); !ok {
			t.Errorf("meterKey(%q) was refused, but it is in range", address)
		}
	}
}

// A snapshot counts as loaded only when a slot turns active. A refresh repeats
// the slots, so treating a repeat as a load would ask for refreshes forever.
func TestOnlyANewlyActiveSnapshotAsksForARefresh(t *testing.T) {
	s := New(config.TotalMixConfig{Enabled: true, Mode: config.TotalMixModeGlobal})
	report := func(v float32) bool {
		s.refreshPending.Store(false)
		s.rememberControl("/snapshot/load/3", []interface{}{v}, "control")
		return s.refreshPending.Load()
	}
	for _, step := range []struct {
		value float32
		want  bool
	}{{0, false}, {2, true}, {2, false}, {3, false}, {2, true}, {0, false}} {
		if got := report(step.value); got != step.want {
			t.Errorf("slot reported as %v: refresh requested = %v, want %v", step.value, got, step.want)
		}
	}
}

func TestCommandsThatChangeTheDeskAskForARefresh(t *testing.T) {
	for address, want := range map[string]bool{
		"/undo": true, "/redo": true, "/controlroom/recall": true, "/snapshot/load/1": true,
		"/snapshot/save": true, "/layout/load/2": true, "/output/0/eq/loadpreset": true,
		"/sendall": false, "/output/0/volume": false, "/controlroom/recallvolume": false,
	} {
		if ChangesDesk(address) != want {
			t.Errorf("changesDesk(%q) = %v", address, !want)
		}
	}
}

// TestHoldFeedKeepsHeldPeaksApart drives the second remote slot the way
// TotalMix does: levels from a slot with Peak Hold on must land in Holds(),
// never in the fast meters slot 1 owns, and an empty map must come back
// once the slot goes quiet, so the console falls back to holding peaks
// itself exactly when it should.
func TestHoldFeedKeepsHeldPeaksApart(t *testing.T) {
	probe, err := net.ListenUDP("udp", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	port := probe.LocalAddr().(*net.UDPAddr).Port
	_ = probe.Close()

	cfg := config.TotalMixConfig{Enabled: true, Mode: config.TotalMixModeGlobal, InputCount: 4, PlaybackCount: 4,
		OutputCount: 4, ListenPort: port + 1, HoldListenPort: port}
	s := New(cfg)
	s.startHoldFeed()
	defer s.stopHoldFeed()
	if s.HoldsLive() {
		t.Fatal("a hold feed that has heard nothing reported itself live")
	}

	conn, err := net.DialUDP("udp", nil, &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1), Port: port})
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	// The mute goes first: once both levels are in, no packet is still on its
	// way that could make the feed look live again below.
	for _, msg := range [][]interface{}{{"/input/0/mute", float32(1)},
		{"/level/out/0", float32(-6.6)}, {"/level/pb/3", float32(-12.5)}} {
		data, err := osc.Marshal(msg[0].(string), msg[1:]...)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := conn.Write(data); err != nil {
			t.Fatal(err)
		}
	}

	deadline := time.Now().Add(2 * time.Second)
	for len(s.Holds()) < 2 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	holds := s.Holds()
	if holds["out/0"] != -6.6 || holds["pb/3"] != -12.5 {
		t.Fatalf("holds = %v, want out/0 -6.6 and pb/3 -12.5", holds)
	}
	if len(holds) != 2 {
		t.Errorf("holds = %v: only levels belong in the hold feed", holds)
	}
	if m := s.Meters(); len(m) != 0 {
		t.Errorf("a held peak leaked into the fast meters: %v", m)
	}
	if !s.HoldsLive() {
		t.Error("the hold feed did not report itself live after hearing from TotalMix")
	}

	// Gone quiet: the console must be told to fall back.
	s.hold.mu.Lock()
	s.hold.lastAt = time.Now().Add(-holdFeedStale - time.Second)
	s.hold.mu.Unlock()
	if s.HoldsLive() || len(s.Holds()) != 0 {
		t.Error("a hold feed silent past holdFeedStale still served its holds")
	}
}

// TestHoldFeedRefusesTheMainPort: pointing both at one port would have the
// two listeners fight for it, and the loser's data simply never arrives.
func TestHoldFeedRefusesTheMainPort(t *testing.T) {
	s := New(config.TotalMixConfig{Enabled: true, Mode: config.TotalMixModeGlobal, ListenPort: 9301, HoldListenPort: 9301})
	s.startHoldFeed()
	defer s.stopHoldFeed()
	s.hold.mu.RLock()
	defer s.hold.mu.RUnlock()
	if s.hold.listener != nil {
		t.Error("the hold feed bound the main listen port")
	}
}

// TestHoldFeedNeedsGlobalOSC: classic level addresses are bank slots, and a
// second slot's bank is not slot 1's, so its holds would map to the wrong
// channels.
func TestHoldFeedNeedsGlobalOSC(t *testing.T) {
	s := New(config.TotalMixConfig{Enabled: true, Mode: config.TotalMixModeClassic, ListenPort: 9311, HoldListenPort: 9312})
	s.startHoldFeed()
	defer s.stopHoldFeed()
	s.hold.mu.RLock()
	defer s.hold.mu.RUnlock()
	if s.hold.listener != nil {
		t.Error("the hold feed started in classic mode")
	}
}

func TestRemoteCheckFindsOnlyWhatStaysDifferent(t *testing.T) {
	s := New(config.TotalMixConfig{Mode: config.TotalMixModeGlobal, RMSPort: 7009, Enabled: true})
	s.device = "UFX"
	for address, v := range map[string]float32{"/mix/pb/2/0/fader": -300, "/mix/pb/4/0/fader": -10, "/mix/in/1/0/fader": -3, "/output/0/volume": -20} {
		s.recordOSC(address, []interface{}{v})
		s.applyOSC(address, []interface{}{v})
	}
	state := func(send, volume float32) tmremote.State {
		return tmremote.State{Volumes: map[int]float32{0: volume}, Sends: []tmremote.Send{
			{Row: 1, Source: 4, Destination: 0, DB: send}, {Row: 0, Source: 1, Destination: 0, DB: -3},
			{Row: 1, Source: 30, Destination: 0, DB: 0}, // hidden from OSC
		}}
	}
	run := func(answers ...tmremote.State) remoteCheck {
		n := 0
		s.checkRemote(context.Background(), func() (tmremote.State, error) { n++; return answers[n-1], nil }, "UFX", 0)
		if n != len(answers) {
			t.Errorf("read %d times, want %d", n, len(answers))
		}
		return *s.remoteCheck()
	}
	for _, fails := range []int{1, 2} { // the first read, or the one that has to confirm a difference
		n := 0
		s.checkRemote(context.Background(), func() (tmremote.State, error) {
			if n++; n == fails {
				return tmremote.State{}, errors.New("no answer")
			}
			return state(-6, -20), nil
		}, "UFX", 0)
		s.rms.stateOf = "UFX"
		if c := s.remoteCheck(); c == nil || !c.Pending || c.Asked {
			t.Errorf("a check whose read %d failed gave %+v", fails, c)
		}
	}
	if c := run(state(-10, -20.05)); c.Compared != 4 || c.Different != 0 || c.Asked || c.Pending {
		t.Errorf("the same desk gave %+v", c)
	}
	if c := run(state(-6, -20), state(-5, -20)); c.Different != 0 || c.Asked || c.Pending {
		t.Errorf("a level being moved gave %+v", c)
	}
	if c := run(state(-6, -20), state(-6, -20)); c.Different != 1 || !c.Asked || !c.Pending {
		t.Errorf("a lost message gave %+v", c)
	}
	if c := run(state(-6, -20), state(-6, -20)); c.Different != 1 || c.Asked || c.Pending {
		t.Errorf("asked TotalMix again at once: %+v", c)
	}
}

func TestRemoteRMSByBus(t *testing.T) {
	s := New(config.TotalMixConfig{Mode: config.TotalMixModeGlobal, RMSPort: 7009, ChannelBase: 1, InputCount: 1, PlaybackCount: 1, OutputCount: 2})
	s.online = true
	s.device = "Fireface UFX+ (1)"
	s.rms = rmsFeed{at: time.Now(), device: s.device, rows: tmremote.Rows{
		{{RMS: -40}}, {{RMS: -30}}, {{RMS: -22}, {RMS: -24, Peak: -12}, {RMS: -15}},
	}}
	got := s.RmsSnapshot()
	if len(got) != 4 || got["in/0"][0] != -40 || got["pb/0"][0] != -30 || got["out/0"][0] != -22 || got["out/1"][1] != -12 {
		t.Fatalf("unexpected RMS mapping or extra padding slots: %v", got)
	}
	if len(s.Meters()) != 0 || len(s.Holds()) != 0 {
		t.Fatal("Remote data overwrote OSC")
	}
	s.device = "Fireface UFX+ (2)"
	if len(s.RmsSnapshot()) != 0 {
		t.Fatal("stale device readings")
	}
	s.device = s.rms.device
	s.online = false
	if len(s.RmsSnapshot()) != 0 {
		t.Fatal("offline readings")
	}
	s.online = true
	s.rms.at = time.Now().Add(-2 * tmremote.Stale)
	if len(s.RmsSnapshot()) != 0 || s.rmsStatus()["live"] != false {
		t.Fatal("expired readings")
	}
}

func TestRemoteRMSIsOptInAndLocal(t *testing.T) {
	for _, cfg := range []config.TotalMixConfig{
		{Mode: config.TotalMixModeGlobal},
		{Mode: config.TotalMixModeClassic, RMSPort: 7009},
		{Mode: config.TotalMixModeGlobal, RMSPort: 7009, Host: "192.0.2.1"},
	} {
		s := New(cfg)
		s.startRMSFeed()
		s.Stop()
		if (s.rmsStatus()["error"] != "") != (cfg.RMSPort != 0) {
			t.Errorf("unexpected remote state for %+v", cfg)
		}
	}
}

func TestHiddenSendsAreThoseOSCDoesNotHave(t *testing.T) {
	s := New(config.TotalMixConfig{Mode: config.TotalMixModeGlobal, RMSPort: 7009, Enabled: true})
	if _, err := s.hiddenSends(); err == nil {
		t.Error("compared before anything was read")
	}
	s.device = "UFX"
	s.keepRemoteState("UFX", tmremote.State{
		Slots:   map[string][]string{"snapshot": {"Mix 1", "Movie"}, "eq": {"EQ Preset 1"}},
		Names:   [3]map[int]string{{}, {28: "Synth"}, {}},
		Sends:   []tmremote.Send{{Row: 1, Source: 28, Destination: 28, DB: 0}, {Row: 1, Source: 2, Destination: 6, DB: -3}, {Row: 0, Source: 26, Destination: 0, DB: -1}},
		Volumes: map[int]float32{28: -4},
	})
	if _, err := s.hiddenSends(); err == nil {
		t.Error("everything counted as hidden while OSC had sent no routing")
	}
	s.recordOSC("/mix/pb/2/0/fader", []interface{}{float32(-300)})
	s.applyOSC("/mix/pb/2/0/fader", []interface{}{float32(-300)})
	got, err := s.hiddenSends()
	if err != nil || len(got) != 2 || got[0].Name != "Input 27" || got[0].Volume != nil || got[1].Name != "Synth" || *got[1].Volume != -4 {
		t.Errorf("hidden %+v, %v", got, err)
	}
	if names := s.slotNames(); names["snapshot"][0] != "" || names["snapshot"][1] != "Movie" || len(names) != 1 {
		t.Errorf("slot names %q", names)
	}
	if s.SlotList("snapshot") != "2 Movie" || s.SlotNamed("snapshot", 2) != "2 (Movie)" || s.SlotNamed("eq", 1) != "1" {
		t.Error("the names read wrong in words")
	}
	s.device = "Another"
	if names := s.slotNames(); len(names) != 0 {
		t.Error("another interface got this one's names")
	}
}
