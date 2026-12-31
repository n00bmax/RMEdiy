package api

import (
	"github.com/n00bmax/RMEdiy/internal/testkit"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/n00bmax/RMEdiy/internal/adi"
	"github.com/n00bmax/RMEdiy/internal/config"
)

// The older endpoints said a write had gone out whatever became of it.
func TestOldWriteEndpointsReportAFailure(t *testing.T) {
	defer testkit.WithAuth(t, config.AuthConfig{Mode: config.AuthModeOpen}, "")()
	adi.AdiOutMu.Lock()
	old := adi.Out
	adi.Out = nil
	adi.AdiOutMu.Unlock()
	defer func() { adi.AdiOutMu.Lock(); adi.Out = old; adi.AdiOutMu.Unlock() }()
	var once sync.Once
	once.Do(adi.SetSysexBase)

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
