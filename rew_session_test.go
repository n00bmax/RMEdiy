package main

import (
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/n00bmax/RMEdiy/internal/config"
	"github.com/n00bmax/RMEdiy/internal/osc"
	"github.com/n00bmax/RMEdiy/internal/store"
)

// rewDesk is a desk where output 15 is linked to output 1, as TotalMix does it:
// a send written to one is reported back for the other.
func rewDesk(t *testing.T) *TotalMixService {
	t.Helper()
	sink, err := net.ListenUDP("udp", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	conn, err := net.DialUDP("udp", nil, sink.LocalAddr().(*net.UDPAddr))
	if err != nil {
		t.Fatal(err)
	}
	s := NewTotalMixService(config.TotalMixConfig{Enabled: true, Mode: config.TotalMixModeGlobal, ID: "desk", MaxChannels: 64})
	s.conn, s.online = conn, true
	report := func(address string, value float32) {
		s.rememberControl(address, []interface{}{value}, s.applyOSC(address, []interface{}{value}))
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

	dir := t.TempDir()
	oldState, oldDelay, oldSettle, oldBase := store.StatePath, rewLinkDelay, rewSettle, rewBase
	store.StatePath, rewLinkDelay, rewSettle = filepath.Join(dir, "state.json"), 60*time.Millisecond, 0
	device := map[string]string{"/audio/java/input-device": "Mic", "/audio/java/output-device": "Speakers"}
	rew := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost {
			var body rewDevice
			_ = json.NewDecoder(r.Body).Decode(&body)
			device[r.URL.Path] = body.Device
		}
		_ = json.NewEncoder(w).Encode(map[string]string{"device": device[r.URL.Path], "driver": "Java", "channel": "L+R"})
	}))
	rewBase = rew.URL
	totalMixesMu.Lock()
	was, all := totalMix, totalMixes
	totalMix, totalMixes = s, []*TotalMixService{s}
	totalMixesMu.Unlock()
	t.Cleanup(func() {
		rew.Close()
		conn.Close()
		sink.Close()
		store.StatePath, rewLinkDelay, rewSettle, rewBase, rewSessionNow = oldState, oldDelay, oldSettle, oldBase, nil
		totalMixesMu.Lock()
		totalMix, totalMixes = was, all
		totalMixesMu.Unlock()
	})
	return s
}

var everySend = func(address string) bool { return true }

func TestRoomMeasurementGoesBackAsItWas(t *testing.T) {
	desk := rewDesk(t)
	before := desk.numbers(everySend)
	req := rewSessionRequest{Enable: "/output/1/roomeq/enable", Playback: 10, Send: -8, Audio: rewAudio{Output: "Analog (11+12)", Channel: "R"}}
	s, err := startREWSession(t.Context(), desk, req)
	if err != nil {
		t.Fatal(err)
	}
	time.Sleep(rewLinkDelay)
	now := desk.numbers(everySend)
	for address, want := range map[string]float32{"/mix/pb/10/1/fader": -8, "/mix/pb/10/15/fader": -8, "/mix/pb/10/10/fader": -300,
		"/mix/pb/10/1/balpan": 0, "/playback/10/mute": 0, "/output/1/roomeq/enable": 0, "/mix/pb/8/1/fader": -3} {
		if now[address] != want {
			t.Errorf("prepared: %s = %v, want %v", address, now[address], want)
		}
	}
	if also := s.alsoPlaying(desk); len(also) != 1 {
		t.Errorf("also playing = %v, want the linked output", also)
	}

	// RMEdiy restarted in between: only the file is left.
	data, err := os.ReadFile(rewSessionPath())
	if err != nil {
		t.Fatal(err)
	}
	rewSessionNow = &rewSession{}
	if err := json.Unmarshal(data, rewSessionNow); err != nil {
		t.Fatal(err)
	}
	if err := endREWSession(); err != nil {
		t.Fatal(err)
	}
	for address, want := range before {
		if got := desk.numbers(everySend)[address]; got != want {
			t.Errorf("put back: %s = %v, want %v", address, got, want)
		}
	}
	if _, err := os.Stat(rewSessionPath()); !os.IsNotExist(err) || rewSessionNow != nil {
		t.Error("the session is still kept")
	}
	if now, _ := rewAudioNow(t.Context()); now.Output != "Speakers" {
		t.Errorf("REW plays to %q", now.Output)
	}
}

func TestWrittenCorrectionStaysOn(t *testing.T) {
	desk := rewDesk(t)
	if _, err := startREWSession(t.Context(), desk, rewSessionRequest{Enable: "/output/1/roomeq/enable", Playback: 10, Send: -8}); err != nil {
		t.Fatal(err)
	}
	rewSessionNow.Corrected = true
	if err := endREWSession(); err != nil {
		t.Fatal(err)
	}
	if v := desk.numbers(everySend); v["/output/1/roomeq/enable"] != 0 || v["/mix/pb/10/10/fader"] != 0 {
		t.Errorf("the switch must be left alone and the routing put back: %v", v)
	}
}

func TestSessionIsKeptUntilTheDeskAnswers(t *testing.T) {
	desk := rewDesk(t)
	if _, err := startREWSession(t.Context(), desk, rewSessionRequest{Enable: "/output/1/roomeq/enable", Playback: 10, Send: -8}); err != nil {
		t.Fatal(err)
	}
	desk.mu.Lock()
	desk.online = false
	desk.mu.Unlock()
	if err := endREWSession(); err == nil || rewSessionNow == nil {
		t.Errorf("err %v: a sleeping host must not lose the routing", err)
	}
	for _, bad := range []rewSessionRequest{{Enable: "/output/1/mute", Playback: 10}, {Enable: "/output/1/roomeq/enable", Playback: 10, Send: 6}} {
		if _, err := startREWSession(t.Context(), desk, bad); err == nil || !strings.Contains(err.Error(), "speaker") {
			t.Errorf("%+v: err = %v", bad, err)
		}
	}
}
