package main

import (
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
)

func TestCheckConfigNamesTheSettingItRefuses(t *testing.T) {
	good := func() Config {
		var c Config
		c.Rmediator.Port = "3333"
		c.TotalMix = TotalMixConfigs{{ID: "ufx", Enabled: true}, {ID: "booth", Enabled: true, Port: 7003, ListenPort: 9003}}
		return c
	}
	if err := checkConfig(good()); err != nil {
		t.Fatalf("a good configuration is refused: %v", err)
	}
	for want, change := range map[string]func(*Config){
		"device.server.port":           func(c *Config) { c.Rmediator.Port = "http" },
		"device.server.ip":             func(c *Config) { c.Rmediator.IP = "127.0.0.1:3333" },
		"auth.mode":                    func(c *Config) { c.Auth.Mode = "none" },
		"totalmix[1].id":               func(c *Config) { c.TotalMix[1].ID = "ufx" },
		"totalmix[1].port":             func(c *Config) { c.TotalMix[1].Port = 70000 },
		"totalmix[1].listen_port":      func(c *Config) { c.TotalMix[1].ListenPort = 9002 },
		"totalmix[0].hold_listen_port": func(c *Config) { c.TotalMix[0].HoldListenPort = 9002 },
		"limits.outputs_db":            func(c *Config) { c.Limits = LimitConfig{Enabled: true, OutputsDB: 40} },
	} {
		c := good()
		change(&c)
		if err := checkConfig(c); err == nil || !strings.HasPrefix(err.Error(), want+":") {
			t.Errorf("%s: got %v", want, err)
		}
	}
	// A host that is off listens nowhere, and a limit that is off limits nothing.
	c := good()
	c.TotalMix[1].Enabled, c.TotalMix[1].ListenPort = false, 9002
	c.Limits.OutputsDB = 40
	if err := checkConfig(c); err != nil {
		t.Errorf("what is switched off is refused: %v", err)
	}
}

func TestARefusedConfigChangesNothing(t *testing.T) {
	t.Chdir(t.TempDir())
	was := currentConfig()
	defer setConfig(was)
	var c Config
	c.Rmediator.Port, c.Rmediator.APIKey = "3333", "test-key"
	setConfig(c)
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
	if got := currentConfig().Rmediator.Port; got != "3333" {
		t.Errorf("the running port became %q", got)
	}
}
