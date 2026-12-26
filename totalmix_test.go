package main

import (
	"encoding/json"
	"fmt"
	"math"
	"testing"
)

func TestMarshalParseOSC(t *testing.T) {
	packet, err := marshalOSC("/input/0/fader", float32(-12.5))
	if err != nil {
		t.Fatalf("marshalOSC returned error: %v", err)
	}
	address, args, err := parseOSC(packet)
	if err != nil {
		t.Fatalf("parseOSC returned error: %v", err)
	}
	if address != "/input/0/fader" {
		t.Fatalf("address = %q, want /input/0/fader", address)
	}
	if got := args[0].(float32); got != -12.5 {
		t.Fatalf("arg = %v, want -12.5", got)
	}
}

func TestJSONArgsSupportsTypedIntegers(t *testing.T) {
	args, err := JSONArgs(json.RawMessage(`[{"type":"int","value":1}, -3.5]`))
	if err != nil {
		t.Fatalf("JSONArgs returned error: %v", err)
	}
	if _, ok := args[0].(int32); !ok {
		t.Fatalf("first arg = %T, want int32", args[0])
	}
	if _, ok := args[1].(float32); !ok {
		t.Fatalf("second arg = %T, want float32", args[1])
	}
}

// TotalMix reports some values as display strings, and in locales that use a
// decimal comma they arrive as "-1,5 dB".
func TestFirstOSCFloatParsesDisplayStrings(t *testing.T) {
	cases := map[string]float32{
		"-12.1 dB": -12.1,
		"-1,5 dB":  -1.5,
		"0.0 dB":   0,
		"-oo dB":   totalMixMinDB,
	}
	for input, want := range cases {
		got, ok := firstOSCFloat([]interface{}{input})
		if !ok {
			t.Errorf("firstOSCFloat(%q) failed", input)
			continue
		}
		if math.Abs(float64(got-want)) > 0.001 {
			t.Errorf("firstOSCFloat(%q) = %v, want %v", input, got, want)
		}
	}
}

func testService(mode string) *TotalMixService {
	cfg := TotalMixConfig{Enabled: true, Mode: mode, InputCount: 4, PlaybackCount: 4, OutputCount: 4}
	return NewTotalMixService(cfg)
}

func TestGlobalMeterKeys(t *testing.T) {
	s := testService(TotalMixModeGlobal)
	cases := map[string]string{
		"/level/in/0":  "in/0",
		"/level/pb/3":  "pb/3",
		"/level/out/7": "out/7",
	}
	for address, want := range cases {
		got, _, ok := s.meterKey(address)
		if !ok {
			t.Errorf("meterKey(%q) was not recognised as a meter", address)
			continue
		}
		if got != want {
			t.Errorf("meterKey(%q) = %q, want %q", address, got, want)
		}
	}
	if _, _, ok := s.meterKey("/input/0/fader"); ok {
		t.Error("a fader address must not be read as a meter")
	}
	if _, _, ok := s.meterKey("/level/bogus/1"); ok {
		t.Error("an unknown bus must be rejected")
	}
}

// Classic meters name a fader slot in the bank the remote has selected, so the
// key depends on the current bus and bank start.
func TestClassicMeterKeysFollowTheSelectedBank(t *testing.T) {
	s := testService(TotalMixModeClassic)
	s.selectedBus = busPlayback
	s.selectedBank = 8

	if got, _, ok := s.meterKey("/1/level3Left"); !ok || got != "pb/10L" {
		t.Errorf("meterKey(/1/level3Left) = %q, %v; want pb/10L, true", got, ok)
	}
	if got, _, ok := s.meterKey("/1/level3Right"); !ok || got != "pb/10R" {
		t.Errorf("meterKey(/1/level3Right) = %q, %v; want pb/10R, true", got, ok)
	}
	if _, _, ok := s.meterKey("/1/level3"); ok {
		t.Error("a level address with no side suffix must be rejected")
	}
}

func TestGlobalFeedbackUpdatesChannels(t *testing.T) {
	s := testService(TotalMixModeGlobal)

	s.recordOSC("/input/2/fader", []interface{}{float32(-9.5)})
	s.recordOSC("/input/2/mute", []interface{}{int32(1)})
	s.recordOSC("/playback/1/fader", []interface{}{float32(-3)})
	s.recordOSC("/output/0/solo", []interface{}{int32(1)})
	// Pan is -1..+1. An earlier build assumed whole percent either side of
	// centre; a live UFX+ reports -1/0/+1 on /mix/.../balpan, so -0.5 here is
	// half left, not half a percent.
	s.recordOSC("/input/2/pan", []interface{}{float32(-0.5)})

	input := mustChannel(t, s, 2)
	if input.Level != -9.5 {
		t.Errorf("input 2 level = %v, want -9.5", input.Level)
	}
	if !input.Mute {
		t.Error("input 2 should be muted")
	}
	if math.Abs(float64(input.Pan+0.5)) > 0.001 {
		t.Errorf("input 2 pan = %v, want -0.5", input.Pan)
	}
	if got := mustChannel(t, s, idBasePlayback+1).Level; got != -3 {
		t.Errorf("playback 1 level = %v, want -3", got)
	}
	if !mustChannel(t, s, idBaseOutput).Solo {
		t.Error("output 0 should be soloed")
	}
}

// Channels that the config did not pin appear the first time TotalMix mentions
// them, which is what keeps this working across RME models.
func TestChannelsAreDiscoveredOnDemand(t *testing.T) {
	cfg := TotalMixConfig{Enabled: true, Mode: TotalMixModeGlobal}
	s := NewTotalMixService(cfg)
	if len(s.Channels()) != 0 {
		t.Fatalf("expected no channels before discovery, got %d", len(s.Channels()))
	}

	s.recordOSC("/input/17/fader", []interface{}{float32(-6)})
	if got := mustChannel(t, s, 17).Level; got != -6 {
		t.Errorf("discovered input 17 level = %v, want -6", got)
	}

	// Out of range indices must not grow the map.
	s.recordOSC("/input/4096/fader", []interface{}{float32(-6)})
	for _, ch := range s.Channels() {
		if ch.Index >= s.cfg.MaxChannels {
			t.Fatalf("channel %q exceeded the discovery bound", ch.Key)
		}
	}
}

func TestChannelBaseShiftsAddresses(t *testing.T) {
	cfg := TotalMixConfig{Enabled: true, Mode: TotalMixModeGlobal, ChannelBase: 1}
	s := NewTotalMixService(cfg)

	// With a one based device, /input/1 is internal index 0.
	s.recordOSC("/input/1/fader", []interface{}{float32(-2)})
	if got := mustChannel(t, s, 0).Level; got != -2 {
		t.Errorf("input 0 level = %v, want -2", got)
	}
	if key, _, ok := s.meterKey("/level/in/1"); !ok || key != "in/0" {
		t.Errorf("meterKey(/level/in/1) = %q, %v; want in/0, true", key, ok)
	}
}

// A bare address is a write of 1.0 as far as TotalMix is concerned, so it must
// never leave RMEdiy - polling that way would unmute channels and slam faders.
func TestSendRefusesAnEmptyArgumentList(t *testing.T) {
	s := testService(TotalMixModeGlobal)
	err := s.Send("/input/0/mute")
	if err == nil {
		t.Fatal("Send with no arguments should fail")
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
	if got := clampDB(12); got != totalMixMaxDB {
		t.Errorf("clampDB(12) = %v, want %v", got, totalMixMaxDB)
	}
}

func TestMeterValuesAreSnapshotted(t *testing.T) {
	s := testService(TotalMixModeGlobal)
	s.recordOSC("/level/in/0", []interface{}{float32(-22.5)})
	meters := s.Meters()
	if meters["in/0"] != -22.5 {
		t.Fatalf("meters = %#v, want in/0 = -22.5", meters)
	}
	// The returned map is a copy; mutating it must not affect the service.
	meters["in/0"] = 0
	if s.Meters()["in/0"] != -22.5 {
		t.Error("Meters() handed out the live map")
	}
}

func mustChannel(t *testing.T, s *TotalMixService, id int) TotalMixChannel {
	t.Helper()
	ch, err := s.channel(id)
	if err != nil {
		t.Fatalf("channel(%d): %v", id, err)
	}
	return ch
}

// Classic level messages carry the layout's 0..1 control value, not dB. Storing
// them unconverted made a silent input read as 0.0 dBFS - full scale - which is
// how this was caught against a live UFX+.
func TestClassicMetersAreConvertedToDB(t *testing.T) {
	s := testService(TotalMixModeClassic)
	s.recordOSC("/1/level1Left", []interface{}{float32(0)})
	if got := s.Meters()["in/0L"]; got != totalMixMinDB {
		t.Errorf("silence stored as %v dBFS, want %v", got, totalMixMinDB)
	}

	s.recordOSC("/1/level1Right", []interface{}{float32(0.75)})
	if got := s.Meters()["in/0R"]; math.Abs(float64(got)) > 0.01 {
		t.Errorf("unity stored as %v dBFS, want 0", got)
	}

	// Global OSC already reports dB and must pass through untouched.
	g := testService(TotalMixModeGlobal)
	g.recordOSC("/level/in/0", []interface{}{float32(-18.5)})
	if got := g.Meters()["in/0"]; got != -18.5 {
		t.Errorf("global meter stored as %v, want -18.5", got)
	}
}

// "/1/mastervolumeVal" carries a formatted dB string; only the plain address
// carries a 0..1 control value. Converting both left the main out reading -65.
func TestClassicMasterValIsNotConvertedTwice(t *testing.T) {
	s := testService(TotalMixModeClassic)

	s.recordOSC("/1/mastervolumeVal", []interface{}{"-12.1 dB"})
	if got := s.Status()["master"].(float32); math.Abs(float64(got+12.1)) > 0.01 {
		t.Errorf("master from Val = %v, want -12.1", got)
	}

	s.recordOSC("/1/mastervolume", []interface{}{float32(0.75)})
	if got := s.Status()["master"].(float32); math.Abs(float64(got)) > 0.01 {
		t.Errorf("master from control value = %v, want 0", got)
	}
}

// The diagnostics ring must not be flooded by meters, or nothing else survives
// long enough to be read.
func TestOSCLogKeepsOneEntryPerMeterAddress(t *testing.T) {
	s := testService(TotalMixModeClassic)
	for i := 0; i < 50; i++ {
		s.recordOSC("/1/level1Left", []interface{}{float32(0.5)})
	}
	s.recordOSC("/1/mainMono", []interface{}{float32(1)})

	entries := s.RecentOSC()
	meters := 0
	for _, entry := range entries {
		if entry.Address == "/1/level1Left" {
			meters++
		}
	}
	if meters != 1 {
		t.Errorf("ring holds %d copies of the meter address, want 1", meters)
	}
	if len(entries) != 2 {
		t.Errorf("ring holds %d entries, want 2", len(entries))
	}
	if entries[1].Matched != "unmatched" {
		t.Errorf("an unknown address was tagged %q, want unmatched", entries[1].Matched)
	}
}

// The routing matrix is what Global OSC actually reports. Verified shapes from
// a Fireface UFX+: /mix/in/38/52/fader in dB, /mix/pb/0/52/balpan in -1..+1.
func TestMixSendFeedback(t *testing.T) {
	s := testService(TotalMixModeGlobal)

	s.recordOSC("/mix/in/38/52/fader", []interface{}{float32(-300)})
	s.recordOSC("/mix/in/38/52/balpan", []interface{}{float32(-1)})
	s.recordOSC("/mix/pb/0/52/fader", []interface{}{float32(0)})
	s.recordOSC("/mix/pb/0/52/solo", []interface{}{int32(1)})
	s.recordOSC("/mix/in/38/68/fader", []interface{}{float32(-6)})

	sends := s.Sends()
	if len(sends) != 3 {
		t.Fatalf("got %d sends, want 3: %#v", len(sends), sends)
	}

	var main TotalMixSend
	for _, send := range sends {
		if send.Bus == busInput && send.Source == 38 && send.Destination == 52 {
			main = send
		}
	}
	if main.Level != -300 {
		t.Errorf("in/38->52 level = %v, want -300", main.Level)
	}
	if main.Pan != -1 {
		t.Errorf("in/38->52 pan = %v, want -1", main.Pan)
	}

	// The lowest destination seen becomes the main one, and its sends are
	// mirrored onto the flat channel list.
	if got := s.MainDestination(); got != 52 {
		t.Fatalf("main destination = %d, want 52", got)
	}
	ch := mustChannel(t, s, 38)
	if ch.Level != totalMixMinDB {
		t.Errorf("channel 38 level = %v, want the floor %v", ch.Level, totalMixMinDB)
	}
	if ch.Pan != -1 {
		t.Errorf("channel 38 pan = %v, want -1", ch.Pan)
	}
	if !mustChannel(t, s, idBasePlayback).Solo {
		t.Error("playback 0 should be soloed from its main send")
	}

	// A send to another destination must not touch the channel list.
	if mustChannel(t, s, 38).Level == -6 {
		t.Error("a non-main destination leaked into the channel list")
	}
}

// Control has to go to the matrix address the device actually listens on.
func TestMixAddressTargetsTheMainDestination(t *testing.T) {
	s := testService(TotalMixModeGlobal)
	s.recordOSC("/mix/in/4/52/fader", []interface{}{float32(0)})

	ch := mustChannel(t, s, 4)
	for control, want := range map[string]string{
		"fader": "/mix/in/4/52/fader",
		"pan":   "/mix/in/4/52/balpan",
		"solo":  "/mix/in/4/52/solo",
	} {
		got, ok := s.mixAddress(ch, control)
		if !ok || got != want {
			t.Errorf("mixAddress(%q) = %q, %v; want %q", control, got, ok, want)
		}
	}

	// Mute has no matrix form, and hardware outputs are not matrix sources.
	if _, ok := s.mixAddress(ch, "mute"); ok {
		t.Error("mute should fall back to the channel-strip address")
	}
	out := mustChannel(t, s, idBaseOutput)
	if _, ok := s.mixAddress(out, "fader"); ok {
		t.Error("a hardware output is not a matrix source")
	}
}

func TestStatusFieldsAreCaptured(t *testing.T) {
	s := testService(TotalMixModeGlobal)
	s.recordOSC("/status/device", []interface{}{"Fireface UFX+ (1)"})
	s.recordOSC("/status/dsp", []interface{}{int32(4)})
	s.recordOSC("/status/connection", []interface{}{int32(1)})

	status := s.Status()
	if status["device"] != "Fireface UFX+ (1)" {
		t.Errorf("device = %v, want the reported name", status["device"])
	}
	reported, ok := status["reported"].(map[string]interface{})
	if !ok {
		t.Fatalf("status has no reported fields: %#v", status)
	}
	if reported["dsp"] != int32(4) || reported["connection"] != int32(1) {
		t.Errorf("reported = %#v, want dsp 4 and connection 1", reported)
	}
}

// A meter is evidence that a channel exists. Global OSC streams levels before
// any routing dump arrives, and the mixer and meter bridge both iterate
// channels - so a meter that does not create its channel renders as
// "no channels reporting" while values are plainly arriving.
func TestMetersCreateTheirChannel(t *testing.T) {
	cfg := TotalMixConfig{Enabled: true, Mode: TotalMixModeGlobal}
	s := NewTotalMixService(cfg)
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

	byKey := map[string]*TotalMixChannel{}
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
	cfg := TotalMixConfig{Enabled: true, Mode: TotalMixModeClassic}
	s := NewTotalMixService(cfg)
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

// The meter scale must follow the address form, not the configured mode.
// A TotalMix switched to classic while RMEdiy is set to global was storing
// silence as 0.0 dBFS - full scale on every meter - because the conversion
// was keyed off the config.
func TestMeterScaleFollowsTheAddressNotTheConfig(t *testing.T) {
	// Configured global, but the device is sending classic addresses.
	s := testService(TotalMixModeGlobal)
	s.recordOSC("/1/level1Left", []interface{}{float32(0)})
	if got := s.Meters()["in/0L"]; got != totalMixMinDB {
		t.Errorf("classic silence stored as %v, want %v", got, totalMixMinDB)
	}
	if s.ObservedMode() != TotalMixModeClassic {
		t.Errorf("observed mode = %q, want classic", s.ObservedMode())
	}
	if status := s.Status(); status["mode_mismatch"] != true {
		t.Errorf("a dialect mismatch should be reported: %#v", status["mode_mismatch"])
	}

	// And the reverse: configured classic, device speaking global dB.
	g := testService(TotalMixModeClassic)
	g.recordOSC("/level/in/0", []interface{}{float32(-18.5)})
	if got := g.Meters()["in/0"]; got != -18.5 {
		t.Errorf("global dB stored as %v, want -18.5", got)
	}
	if g.ObservedMode() != TotalMixModeGlobal {
		t.Errorf("observed mode = %q, want global", g.ObservedMode())
	}
}

// When the two agree there is nothing to report.
func TestNoMismatchWhenDialectsAgree(t *testing.T) {
	s := testService(TotalMixModeGlobal)
	s.recordOSC("/level/in/0", []interface{}{float32(-6)})
	if status := s.Status(); status["mode_mismatch"] == true {
		t.Error("matching dialects should not report a mismatch")
	}
}

// Switching TotalMix's compatibility mode at runtime changes how meters are
// keyed. The old keys must go, or they sit frozen at their last value and
// show as meters that never move.
func TestDialectChangeClearsStaleMeters(t *testing.T) {
	s := testService(TotalMixModeGlobal)

	s.recordOSC("/1/level1Left", []interface{}{float32(0.5)})
	s.recordOSC("/1/level1Right", []interface{}{float32(0.5)})
	if len(s.Meters()) != 2 {
		t.Fatalf("expected the classic keys, got %#v", s.Meters())
	}

	s.recordOSC("/level/in/0", []interface{}{float32(-12)})

	meters := s.Meters()
	if _, stale := meters["in/0L"]; stale {
		t.Errorf("stale classic key survived the switch: %#v", meters)
	}
	if got := meters["in/0"]; got != -12 {
		t.Errorf("global meter = %v, want -12", got)
	}
}

// A channel name is text, so it must be handled before anything that tries to
// read the argument as a number. firstOSCFloat cannot parse "Front L (AV",
// and bailing out there discarded every name TotalMix sent.
func TestChannelNamesAreNotLostToTheNumericGate(t *testing.T) {
	s := testService(TotalMixModeGlobal)

	s.recordOSC("/input/5/name", []interface{}{"Front L (AV"})
	s.recordOSC("/output/0/name", []interface{}{"Main"})
	s.recordOSC("/playback/1/name", []interface{}{"Spotify"})
	s.recordOSC("/input/5/color", []interface{}{int32(4)})

	for _, want := range []struct {
		id   int
		name string
	}{{5, "Front L (AV"}, {idBaseOutput, "Main"}, {idBasePlayback + 1, "Spotify"}} {
		ch := mustChannel(t, s, want.id)
		if ch.Name != want.name {
			t.Errorf("channel %d name = %q, want %q", want.id, ch.Name, want.name)
		}
	}
	if got := mustChannel(t, s, 5).Color; got != 4 {
		t.Errorf("colour = %d, want 4", got)
	}
}

// A name set in RMEdiy is the user's and must outlast the next dump.
func TestDeviceNameDoesNotOverwriteACustomOne(t *testing.T) {
	s := testService(TotalMixModeGlobal)
	if err := s.SetChannelName(5, "Talkback"); err != nil {
		t.Fatalf("SetChannelName: %v", err)
	}
	s.recordOSC("/input/5/name", []interface{}{"Front L (AV"})
	if got := mustChannel(t, s, 5).Name; got != "Talkback" {
		t.Errorf("name = %q, want the custom one to survive", got)
	}
}

// Destination 0 is a real output pair - on a UFX+ it is the main monitors -
// so it must be able to win as the main destination.
//
// The old test for "not yet chosen" was `mainDest == 0`, which destination 0
// can never satisfy: the next message read the zero as unset and overwrote
// it. Main landed on 1 and the overview metered out/1 and out/2 instead of
// out/0 and out/1, so the main meter sat dead.
func TestMainDestinationCanBeZero(t *testing.T) {
	s := testService("global")
	// Exactly the order TotalMix dumps them in: 0 first, then 1, then more.
	for _, dst := range []int{0, 1, 2, 8, 16} {
		s.applyOSC(fmt.Sprintf("/mix/in/0/%d/fader", dst), []interface{}{float32(-6)})
	}
	if got := s.MainDestination(); got != 0 {
		t.Fatalf("MainDestination() = %d, want 0 - the lowest destination seen", got)
	}
}

// And a device whose lowest destination is not zero still picks that one.
func TestMainDestinationTakesTheLowestSeen(t *testing.T) {
	s := testService("global")
	for _, dst := range []int{8, 4, 16, 6} {
		s.applyOSC(fmt.Sprintf("/mix/in/0/%d/fader", dst), []interface{}{float32(-6)})
	}
	if got := s.MainDestination(); got != 4 {
		t.Fatalf("MainDestination() = %d, want 4", got)
	}
}

// The OSC listener binds all interfaces and cannot authenticate, because
// TotalMix does not. Every distinct inbound address allocates a mirror entry
// that is never evicted, so without a cap any host that can reach the port
// grows RMEdiy's memory without limit by sending addresses that mean nothing.
// Measured against a live instance before the cap existed: 2000 junk
// addresses sent, 2000 retained.
func TestTheMirroredAddressSpaceIsBounded(t *testing.T) {
	cfg := TotalMixConfig{Enabled: true, Mode: TotalMixModeGlobal, MaxControls: 50}
	s := NewTotalMixService(cfg)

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
	cfg := TotalMixConfig{Enabled: true, Mode: TotalMixModeGlobal, MaxControls: 2}
	s := NewTotalMixService(cfg)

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
	cfg := TotalMixConfig{Enabled: true, Mode: TotalMixModeGlobal, MaxChannels: 96}
	s := NewTotalMixService(cfg)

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
	s := NewTotalMixService(TotalMixConfig{Enabled: true, Mode: TotalMixModeGlobal})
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
		if changesDesk(address) != want {
			t.Errorf("changesDesk(%q) = %v", address, !want)
		}
	}
}
