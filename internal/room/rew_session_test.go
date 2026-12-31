package room

import (
	"encoding/json"
	"github.com/n00bmax/RMEdiy/internal/testkit/rig"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/n00bmax/RMEdiy/internal/store"
	"github.com/n00bmax/RMEdiy/internal/totalmix"
)

// rewDesk is a desk with two linked outputs, and a fake REW.
func rewDesk(t *testing.T) *totalmix.Service {
	t.Helper()
	s := rig.Linked(t)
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
	t.Cleanup(func() {
		rew.Close()
		store.StatePath, rewLinkDelay, rewSettle, rewBase, rewSessionNow = oldState, oldDelay, oldSettle, oldBase, nil
	})
	return s
}

var everySend = func(address string) bool { return true }

func TestRoomMeasurementGoesBackAsItWas(t *testing.T) {
	mixer := rewDesk(t)
	before := mixer.Numbers(everySend)
	req := rewSessionRequest{Enable: "/output/1/roomeq/enable", Playback: 10, Send: -8, Audio: rewAudio{Output: "Analog (11+12)", Channel: "R"}}
	s, err := startREWSession(t.Context(), mixer, req)
	if err != nil {
		t.Fatal(err)
	}
	time.Sleep(rewLinkDelay)
	now := mixer.Numbers(everySend)
	for address, want := range map[string]float32{"/mix/pb/10/1/fader": -8, "/mix/pb/10/15/fader": -8, "/mix/pb/10/10/fader": -300,
		"/mix/pb/10/1/balpan": 0, "/playback/10/mute": 0, "/output/1/roomeq/enable": 0, "/mix/pb/8/1/fader": -3} {
		if now[address] != want {
			t.Errorf("prepared: %s = %v, want %v", address, now[address], want)
		}
	}
	if also := s.alsoPlaying(mixer); len(also) != 1 {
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
		if got := mixer.Numbers(everySend)[address]; got != want {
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
	mixer := rewDesk(t)
	if _, err := startREWSession(t.Context(), mixer, rewSessionRequest{Enable: "/output/1/roomeq/enable", Playback: 10, Send: -8}); err != nil {
		t.Fatal(err)
	}
	rewSessionNow.Corrected = true
	if err := endREWSession(); err != nil {
		t.Fatal(err)
	}
	if v := mixer.Numbers(everySend); v["/output/1/roomeq/enable"] != 0 || v["/mix/pb/10/10/fader"] != 0 {
		t.Errorf("the switch must be left alone and the routing put back: %v", v)
	}
}

func TestSessionIsKeptUntilTheDeskAnswers(t *testing.T) {
	mixer := rewDesk(t)
	if _, err := startREWSession(t.Context(), mixer, rewSessionRequest{Enable: "/output/1/roomeq/enable", Playback: 10, Send: -8}); err != nil {
		t.Fatal(err)
	}
	mixer.TestOnline(false)
	if err := endREWSession(); err == nil || rewSessionNow == nil {
		t.Errorf("err %v: a sleeping host must not lose the routing", err)
	}
	for _, bad := range []rewSessionRequest{{Enable: "/output/1/mute", Playback: 10}, {Enable: "/output/1/roomeq/enable", Playback: 10, Send: 6}} {
		if _, err := startREWSession(t.Context(), mixer, bad); err == nil || !strings.Contains(err.Error(), "speaker") {
			t.Errorf("%+v: err = %v", bad, err)
		}
	}
}
