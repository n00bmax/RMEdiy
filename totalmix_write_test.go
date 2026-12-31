package main

import (
	"net"
	"testing"
	"time"

	"github.com/n00bmax/RMEdiy/internal/config"
	"github.com/n00bmax/RMEdiy/internal/osc"
)

// wireTo points a service's OSC output at a local socket and returns a
// function that reads the next packet it sends.
func wireTo(t *testing.T, s *TotalMixService) func() (string, []interface{}) {
	t.Helper()
	sink, err := net.ListenUDP("udp", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { sink.Close() })
	conn, err := net.DialUDP("udp", nil, sink.LocalAddr().(*net.UDPAddr))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close() })
	s.conn = conn
	return func() (string, []interface{}) {
		t.Helper()
		buf := make([]byte, 2048)
		sink.SetReadDeadline(time.Now().Add(2 * time.Second))
		n, _, err := sink.ReadFromUDP(buf)
		if err != nil {
			t.Fatalf("nothing was sent: %v", err)
		}
		address, args, err := osc.Parse(buf[:n])
		if err != nil {
			t.Fatal(err)
		}
		return address, args
	}
}

func mirrored(s *TotalMixService, address string) (interface{}, bool) {
	for _, c := range s.Controls(address) {
		if c.Address == address {
			return c.Value, true
		}
	}
	return nil, false
}

// An output's fader is /output/N/volume and its pan /output/N/balpan on a
// live UFX+. /output/N/fader does not exist, so writing it moved the
// console's fader and nothing else.
func TestOutputStripUsesVolumeAndBalpan(t *testing.T) {
	s := testService(config.TotalMixModeGlobal)
	next := wireTo(t, s)
	id, err := channelIDFor("output", 2)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.SetChannelLevel(id, -20); err != nil {
		t.Fatal(err)
	}
	if address, _ := next(); address != "/output/2/volume" {
		t.Errorf("an output fader went to %q, want /output/2/volume", address)
	}
	if err := s.SetChannelPan(id, 0.5); err != nil {
		t.Fatal(err)
	}
	if address, _ := next(); address != "/output/2/balpan" {
		t.Errorf("an output pan went to %q, want /output/2/balpan", address)
	}
}

// And the feedback side: an output's level arrives as volume, which used to
// be ignored, so every output strip sat at its default.
func TestOutputVolumeFeedbackSetsTheLevel(t *testing.T) {
	s := testService(config.TotalMixModeGlobal)
	s.recordOSC("/output/2/volume", []interface{}{float32(-25.5)})
	s.recordOSC("/output/2/balpan", []interface{}{float32(-0.25)})
	id, _ := channelIDFor("output", 2)
	ch, err := s.channel(id)
	if err != nil {
		t.Fatal(err)
	}
	if ch.Level != -25.5 || ch.Pan != -0.25 {
		t.Errorf("output 2 reads level %v pan %v, want -25.5 and -0.25", ch.Level, ch.Pan)
	}
}

// TotalMix does not echo a write to its author, so the mirror has to take
// the write itself. Without that the next controls frame carried the old
// value back and a switch only ever toggled one way.
func TestAWriteLandsInTheMirror(t *testing.T) {
	s := testService(config.TotalMixModeGlobal)
	next := wireTo(t, s)
	s.recordOSC("/input/1/phase", []interface{}{int32(0)})
	for _, want := range []float64{1, 0, 1} {
		if err := s.SetControl("/input/1/phase", want); err != nil {
			t.Fatal(err)
		}
		next()
		got, ok := mirrored(s, "/input/1/phase")
		if !ok || toFloat(got) != want {
			t.Fatalf("after writing %v the mirror reads %v", want, got)
		}
	}

	// A mute through the channel route lands in the mirror too, so the
	// strip and the raw control cannot disagree.
	s.recordOSC("/input/1/mute", []interface{}{int32(0)})
	id, _ := channelIDFor("input", 1)
	if err := s.MuteChannel(id, true); err != nil {
		t.Fatal(err)
	}
	next()
	if got, _ := mirrored(s, "/input/1/mute"); toFloat(got) != 1 {
		t.Errorf("a mute through the channel route left the mirror at %v", got)
	}
}

// A command is not state. Mirroring /set/level/peak would publish an
// address TotalMix never reported.
func TestACommandIsNotMirrored(t *testing.T) {
	s := testService(config.TotalMixModeGlobal)
	next := wireTo(t, s)
	if err := s.Send("/set/level/peak", int32(1)); err != nil {
		t.Fatal(err)
	}
	next()
	if _, ok := mirrored(s, "/set/level/peak"); ok {
		t.Error("a command was added to the mirror")
	}
}

// A send nobody had reported is still a cell of the matrix. Opening a
// source into a submix it never fed must land there, or the fader springs
// back to the bottom the moment the drag ends.
func TestANewSendLandsInTheMatrix(t *testing.T) {
	s := testService(config.TotalMixModeGlobal)
	next := wireTo(t, s)
	if err := s.SetMixSend(busPlayback, 3, 6, -12); err != nil {
		t.Fatal(err)
	}
	if address, _ := next(); address != "/mix/pb/3/6/fader" {
		t.Fatalf("the send went to %q", address)
	}
	for _, send := range s.Sends() {
		if send.Bus == busPlayback && send.Source == 3 && send.Destination == 6 {
			if send.Level != -12 {
				t.Errorf("the new send reads %v, want -12", send.Level)
			}
			return
		}
	}
	t.Error("a send that had never been reported was not added to the matrix")
}

func toFloat(v interface{}) float64 {
	switch n := v.(type) {
	case int32:
		return float64(n)
	case float32:
		return float64(n)
	case float64:
		return n
	case int:
		return float64(n)
	}
	return -1
}
