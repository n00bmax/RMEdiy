package desk

import (
	"github.com/n00bmax/RMEdiy/internal/testkit"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/n00bmax/RMEdiy/internal/config"
	"github.com/n00bmax/RMEdiy/internal/httpjson"
	"github.com/n00bmax/RMEdiy/internal/totalmix"
)

// A batch reaches the wire in order, one packet per write, and a bad one
// stops the run and says how far it got.
func TestBulkControlsWritesInOrderAndReportsWhereItStopped(t *testing.T) {
	defer testkit.WithAuth(t, config.AuthConfig{Mode: config.AuthModeAPIKey}, "a-key")()

	sink, err := net.ListenUDP("udp", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	defer sink.Close()
	conn, err := net.DialUDP("udp", nil, sink.LocalAddr().(*net.UDPAddr))
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()

	s := totalmix.NewTest(config.TotalMixModeGlobal)
	s.TestConn(conn)
	s.TestOnline(true)
	defer totalmix.TestDesks(s)()

	call := func(body string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(http.MethodPost, "/api/totalmix/controls", strings.NewReader(body))
		r.Header.Set("X-RMEdiy-Key", "a-key")
		w := httptest.NewRecorder()
		APITotalMixSetControls(w, r, nil)
		return w
	}

	w := call(`{"writes":[{"address":"/mix/in/0/2/fader","value":-6.5},{"address":"/mix/in/1/2/fader","value":-9.5}]}`)
	if w.Code != http.StatusOK {
		t.Fatalf("a good batch got %d: %s", w.Code, w.Body)
	}
	buf := make([]byte, 2048)
	for _, want := range []string{"/mix/in/0/2/fader", "/mix/in/1/2/fader"} {
		sink.SetReadDeadline(time.Now().Add(2 * time.Second))
		n, _, err := sink.ReadFromUDP(buf)
		if err != nil {
			t.Fatal(err)
		}
		if !strings.HasPrefix(string(buf[:n]), want+"\x00") {
			t.Errorf("got packet %q, want %s", buf[:n], want)
		}
	}

	w = call(`{"writes":[{"address":"/mix/in/0/2/fader","value":-6.5},{"address":"nope","value":1}]}`)
	if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), "stopped after 1 of 2") {
		t.Errorf("a batch with a bad address got %d: %s", w.Code, w.Body)
	}
	s.TestOnline(false)
	if w = call(`{"writes":[{"address":"/mix/in/0/2/fader","value":-1}]}`); w.Code != http.StatusServiceUnavailable {
		t.Errorf("a batch for a desk that is away got %d", w.Code)
	}
	if v, _ := s.ControlValue("/mix/in/0/2/fader"); v != -6.5 {
		t.Errorf("the mirror was changed to %v without the desk", v)
	}
	s.TestOnline(true)
	if w = call(`{"writes":[]}`); w.Code != http.StatusBadRequest {
		t.Errorf("an empty batch got %d", w.Code)
	}
	if w = call(`{"writes":[{"address":"/` + strings.Repeat("x", httpjson.MaxBody) + `","value":1}]}`); w.Code != http.StatusBadRequest {
		t.Errorf("an oversized body got %d", w.Code)
	}
}
