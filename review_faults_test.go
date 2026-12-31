package main

import (
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/n00bmax/RMEdiy/internal/config"
)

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
	s := NewTotalMixService(config.TotalMixConfig{Enabled: true, Mode: config.TotalMixModeGlobal, MaxChannels: 64})
	if _, ok := s.applyMixSend("/mix/in/3/4/nonsense", 1); ok || len(s.sends) != 0 {
		t.Errorf("ok=%v, %d send(s) kept", ok, len(s.sends))
	}
}

// The ring's index must agree with the ring, also after it has wrapped.
func TestTheLogKnowsWhichAddressesItHolds(t *testing.T) {
	s := NewTotalMixService(config.TotalMixConfig{Enabled: true, Mode: config.TotalMixModeGlobal, MaxChannels: 64})
	s.logOSC("/first", nil, "")
	for i := 0; i < oscLogSize; i++ {
		s.logOSC("/later", nil, "")
	}
	if s.hasLogged("/first") || !s.hasLogged("/later") || len(s.logged) != 1 {
		t.Errorf("index after wrapping: %v", s.logged)
	}
}

func TestSysExRequestsDoNotShareMemory(t *testing.T) {
	old, oldCommand := sysexDeviceBase, rmeSysExCommandBase
	defer func() { sysexDeviceBase, rmeSysExCommandBase = old, oldCommand }()
	setSysexBase()
	a, b := generateSysexStatusRequest(), generateSysexStatusRequest()
	a[5] = 0x7E
	if b[5] == 0x7E || len(sysexDeviceBase) != 5 || rmeSysExCommandBase[5] != 0x02 {
		t.Errorf("shared: % X, base % X", b, rmeSysExCommandBase)
	}
}

// Somebody else's half-finished login must not be completed in this browser.
func TestALoginEndsInTheBrowserItBeganIn(t *testing.T) {
	client := &oidcProvider{}
	client.config.Endpoint.AuthURL = "https://sso.invalid/auth"
	client.config.Endpoint.TokenURL = "http://127.0.0.1:1/token"
	defer oidcClient.Store(oidcClient.Swap(client))

	start := func() (string, []*http.Cookie) {
		w := httptest.NewRecorder()
		AuthLogin(w, httptest.NewRequest(http.MethodGet, "/auth/login", nil), nil)
		to, err := url.Parse(w.Header().Get("Location"))
		if err != nil {
			t.Fatal(err)
		}
		return to.Query().Get("state"), w.Result().Cookies()
	}
	finish := func(state string, cookies []*http.Cookie) *httptest.ResponseRecorder {
		r := httptest.NewRequest(http.MethodGet, "/auth/callback?code=x&state="+url.QueryEscape(state), nil)
		for _, c := range cookies {
			r.AddCookie(c)
		}
		w := httptest.NewRecorder()
		AuthCallback(w, r, nil)
		return w
	}
	state, _ := start()
	_, mine := start()
	if w := finish(state, mine); w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), "another browser") {
		t.Errorf("a foreign login: %d %s", w.Code, w.Body)
	}
	state, mine = start()
	if !mine[0].HttpOnly || mine[0].SameSite == http.SameSiteDefaultMode {
		t.Errorf("the login cookie is not protected: %+v", mine[0])
	}
	// The right browser gets as far as asking the provider.
	if w := finish(state, mine); w.Code != http.StatusUnauthorized || !strings.Contains(w.Body.String(), "token exchange") {
		t.Errorf("the own login: %d %s", w.Code, w.Body)
	}
}

// A callback from before a restart, or one opened again, begins a new login once.
func TestAnUnknownLoginBeginsAgain(t *testing.T) {
	defer oidcClient.Store(oidcClient.Swap(&oidcProvider{}))

	finish := func(target string, cookies ...*http.Cookie) *httptest.ResponseRecorder {
		r := httptest.NewRequest(http.MethodGet, target, nil)
		for _, c := range cookies {
			r.AddCookie(c)
		}
		w := httptest.NewRecorder()
		AuthCallback(w, r, nil)
		return w
	}
	for _, target := range []string{"/auth/callback?code=x&state=gone", "/auth/callback"} {
		w := finish(target)
		if w.Code != http.StatusFound || w.Header().Get("Location") != "/auth/login" {
			t.Fatalf("%s: %d to %q", target, w.Code, w.Header().Get("Location"))
		}
		again := finish(target, w.Result().Cookies()...)
		if again.Code != http.StatusBadRequest || !strings.Contains(again.Body.String(), `href="/auth/login"`) {
			t.Errorf("%s a second time: %d %s", target, again.Code, again.Body)
		}
	}

	w := httptest.NewRecorder()
	if err := setSessionCookie(w, session{User: "someone", Expires: time.Now().Add(time.Hour).Unix()}); err != nil {
		t.Fatal(err)
	}
	if got := finish("/auth/callback?state=gone", w.Result().Cookies()...); got.Header().Get("Location") != "/" {
		t.Errorf("already logged in, sent to %q", got.Header().Get("Location"))
	}
}

// The older endpoints said a write had gone out whatever became of it.
func TestOldWriteEndpointsReportAFailure(t *testing.T) {
	adiOutMu.Lock()
	old := out
	out = nil
	adiOutMu.Unlock()
	defer func() { adiOutMu.Lock(); out = old; adiOutMu.Unlock() }()
	var once sync.Once
	once.Do(setSysexBase)

	r := httptest.NewRequest(http.MethodPost, "/mcp/command", strings.NewReader(`{"channel":12,"param":33,"value":1}`))
	r.RemoteAddr = "127.0.0.1:5"
	r.Host = "127.0.0.1"
	w := httptest.NewRecorder()
	MCPCommand(w, r, nil)
	if w.Code != http.StatusBadGateway {
		t.Errorf("a write with no port open answered %d %s", w.Code, w.Body)
	}
}

func TestTheOldStatusCallKeepsTheKey(t *testing.T) {
	config.Mu.Lock()
	saved := config.Running
	config.Running.Rmediator.APIKey = "a-secret-key"
	config.Mu.Unlock()
	defer func() { config.Mu.Lock(); config.Running = saved; config.Mu.Unlock() }()
	w := httptest.NewRecorder()
	RmediyStatus(w, httptest.NewRequest("GET", "/status", nil), nil)
	if strings.Contains(w.Body.String(), "a-secret-key") {
		t.Fatal("/status sends the API key")
	}
}

// A written value is kept before the unit answers, which made a unit on the
// wrong port read as answering.
func TestAWriteIsNotAnAnswer(t *testing.T) {
	statusMu.Lock()
	savedMap, savedAt := CurrentDeviceStatusMap, lastUpdate
	CurrentDeviceStatusMap, lastUpdate = map[int]map[int]int{12: {5: 1}}, time.Time{}
	statusMu.Unlock()
	defer func() {
		statusMu.Lock()
		CurrentDeviceStatusMap, lastUpdate = savedMap, savedAt
		statusMu.Unlock()
	}()
	if statusLoaded() {
		t.Fatal("a unit that never answered counts as loaded")
	}
}
