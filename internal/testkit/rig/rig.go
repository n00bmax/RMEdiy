// Package rig has pretended mixers for the tests of what is built on them.
package rig

import (
	"bytes"
	"net"
	"testing"
	"time"

	"github.com/n00bmax/RMEdiy/internal/adi"
	"github.com/n00bmax/RMEdiy/internal/config"
	"github.com/n00bmax/RMEdiy/internal/osc"
	"github.com/n00bmax/RMEdiy/internal/testkit"
	"github.com/n00bmax/RMEdiy/internal/totalmix"
)

// Mixer is a mixer with a few named channels, whose writes land on a socket
// the test can read.
func Mixer(t *testing.T) (*totalmix.Service, func() string) {
	t.Helper()
	sink, err := net.ListenUDP("udp", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	conn, err := net.DialUDP("udp", nil, sink.LocalAddr().(*net.UDPAddr))
	if err != nil {
		t.Fatal(err)
	}
	s := totalmix.NewTest(config.TotalMixModeGlobal)
	s.TestConfig().ID = "ufx"
	s.TestConn(conn)
	s.TestOnline(true)
	s.TestAnswered(true)
	for address, value := range map[string]interface{}{
		"/output/0/name": "Main", "/output/1/name": "Phones 1", "/output/2/name": "Phones 2", "/output/3/name": "Center",
		"/input/0/name": "Mic", "/playback/0/name": "Center",
	} {
		s.TestFeed(address, []interface{}{value})
	}
	for address, value := range map[string]float32{
		"/output/0/volume": -20, "/output/1/volume": -30, "/controlroom/mainout": 0, "/output/0/stereo": 0,
		"/mutegroup/1": 0, "/output/1/groupflags": 2, "/controlroom/dim": 0, "/input/0/48v": 0,
	} {
		s.TestFeed(address, []interface{}{value})
	}
	restore := totalmix.TestDesks(s)
	undo := testkit.WithAuth(t, config.AuthConfig{Mode: config.AuthModeAPIKey}, "a-key")
	wasADI := adi.Available.Load()
	adi.Available.Store(false)
	t.Cleanup(func() {
		undo()
		adi.Available.Store(wasADI)
		restore()
		conn.Close()
		sink.Close()
	})
	return s, func() string {
		buf := make([]byte, 2048)
		sink.SetReadDeadline(time.Now().Add(100 * time.Millisecond))
		for {
			n, _, err := sink.ReadFromUDP(buf)
			if err != nil {
				return ""
			}
			// The refresh that follows a command arrives when it likes.
			if address := string(buf[:bytes.IndexByte(buf[:n], 0)]); address != "/sendall" {
				return address
			}
		}
	}
}

// Linked is a desk where output 15 is linked to output 1, as TotalMix does it:
// a send written to one is reported back for the other.
func Linked(t *testing.T) *totalmix.Service {
	t.Helper()
	sink, err := net.ListenUDP("udp", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	conn, err := net.DialUDP("udp", nil, sink.LocalAddr().(*net.UDPAddr))
	if err != nil {
		t.Fatal(err)
	}
	s := totalmix.New(config.TotalMixConfig{Enabled: true, Mode: config.TotalMixModeGlobal, ID: "desk", MaxChannels: 64})
	s.TestConn(conn)
	s.TestOnline(true)
	report := func(address string, value float32) {
		s.TestFeed(address, []interface{}{value})
	}
	for address, value := range map[string]float32{
		"/output/1/roomeq/enable": 1, "/playback/10/mute": 1, "/mix/pb/10/1/balpan": 0.5,
		"/mix/pb/10/1/fader": -300, "/mix/pb/10/10/fader": 0, "/mix/pb/10/15/fader": -300,
		"/mix/pb/8/1/fader": -3, "/output/15/volume": -10,
	} {
		report(address, value)
	}
	go func() {
		buf := make([]byte, 2048)
		for {
			n, _, err := sink.ReadFromUDP(buf)
			if err != nil {
				return
			}
			messages, _ := osc.ParsePacket(buf[:n])
			for _, m := range messages {
				if m.Address == "/mix/pb/10/1/fader" {
					report("/mix/pb/10/15/fader", m.Args[0].(float32))
				}
			}
		}
	}()
	restore := totalmix.TestDesks(s)
	t.Cleanup(func() {
		restore()
		conn.Close()
		sink.Close()
	})
	return s
}
