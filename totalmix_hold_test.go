package main

import (
	"net"
	"testing"
	"time"

	"github.com/n00bmax/RMEdiy/internal/config"
	"github.com/n00bmax/RMEdiy/internal/osc"
)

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
	s := NewTotalMixService(cfg)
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
	s := NewTotalMixService(config.TotalMixConfig{Enabled: true, Mode: config.TotalMixModeGlobal, ListenPort: 9301, HoldListenPort: 9301})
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
	s := NewTotalMixService(config.TotalMixConfig{Enabled: true, Mode: config.TotalMixModeClassic, ListenPort: 9311, HoldListenPort: 9312})
	s.startHoldFeed()
	defer s.stopHoldFeed()
	s.hold.mu.RLock()
	defer s.hold.mu.RUnlock()
	if s.hold.listener != nil {
		t.Error("the hold feed started in classic mode")
	}
}
