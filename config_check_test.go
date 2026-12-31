package main

import (
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/n00bmax/RMEdiy/internal/config"
)

func TestARefusedConfigChangesNothing(t *testing.T) {
	t.Chdir(t.TempDir())
	was := config.Current()
	defer config.Set(was)
	var c config.Config
	c.Rmediator.Port, c.Rmediator.APIKey = "3333", "test-key"
	config.Set(c)
	r := httptest.NewRequest(http.MethodPut, "http://127.0.0.1/api/config", strings.NewReader(`{"device":{"server":{"port":"nowhere"}}}`))
	r.Header.Set("X-RMEdiy-Key", "test-key")
	w := httptest.NewRecorder()
	APIConfig(w, r, nil)
	if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), "device.server.port") {
		t.Fatalf("got %d %s", w.Code, w.Body.String())
	}
	if _, err := os.Stat("config.yaml"); err == nil {
		t.Error("the refused configuration was written")
	}
	if got := config.Current().Rmediator.Port; got != "3333" {
		t.Errorf("the running port became %q", got)
	}
}
