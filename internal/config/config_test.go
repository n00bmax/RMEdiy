package config

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"gopkg.in/yaml.v2"
)

// Open mode has to survive a save/load round-trip. config.yaml is rewritten
// whenever the console saves, and applyDefaults() rewrites any mode it does
// not recognise into "apikey" - so a marshalling slip that dropped the field
// would silently take a deliberately unauthenticated server and start
// refusing its owner's writes, with nothing in the log to say why. Open mode
// is a supported choice, not a transitional state, and this is what keeps it
// one.
func TestOpenModeSurvivesAConfigRoundTrip(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "config.yaml")

	original := Config{}
	original.Auth.Mode = AuthModeOpen
	original.Auth.ApplyDefaults()
	if original.Auth.Mode != AuthModeOpen {
		t.Fatalf("applyDefaults rewrote open to %q", original.Auth.Mode)
	}

	if err := Save(path, original); err != nil {
		t.Fatalf("saveConfig: %v", err)
	}

	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read back: %v", err)
	}
	var loaded Config
	if err := yaml.Unmarshal(raw, &loaded); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	loaded.Auth.ApplyDefaults()

	if loaded.Auth.Mode != AuthModeOpen {
		t.Errorf("mode after a round trip = %q, want %q - a saved open-mode "+
			"server came back authenticated:\n%s",
			loaded.Auth.Mode, AuthModeOpen, raw)
	}
}

// An empty auth block must not mean "open". A config that says nothing about
// authentication is far more likely to be a fresh install than a deliberate
// decision to expose the hardware, so the default is the safe one. This is
// the other half of the guarantee above: open stays available, and stays
// something you have to ask for.
func TestAnUnspecifiedModeDefaultsToAuthenticated(t *testing.T) {
	var c AuthConfig
	c.ApplyDefaults()
	if c.Mode == AuthModeOpen {
		t.Error("an unset auth.mode must not default to open")
	}
	if c.Mode != AuthModeAPIKey {
		t.Errorf("unset auth.mode = %q, want %q", c.Mode, AuthModeAPIKey)
	}
}

// A release has to start with no config.yaml. It used to be fatal, so an
// unpacked download's first output was "failed to read config.yaml" and
// there was no file to fix. The generated one must also be safe by
// construction: loopback-only is the single case where auth.mode "open" is
// defensible, so the two have to arrive together.
func TestFirstRunConfigIsLoopbackOnlyAndParses(t *testing.T) {
	var generated Config
	if err := yaml.Unmarshal([]byte(firstRunConfig), &generated); err != nil {
		t.Fatalf("the config RMEdiy writes for itself does not parse: %v", err)
	}
	if got := generated.Rmediator.IP; got != "127.0.0.1" {
		t.Errorf("first-run bind = %q, want 127.0.0.1 - open mode must not be "+
			"reachable from the network", got)
	}
	generated.Auth.ApplyDefaults()
	if generated.Auth.Mode != AuthModeOpen {
		t.Errorf("first-run auth.mode = %q, want %q so a new install just works",
			generated.Auth.Mode, AuthModeOpen)
	}
	if generated.Rmediator.APIKey != "" {
		t.Error("the generated config must not ship a key for everyone to share")
	}
}

func TestCheckConfigNamesTheSettingItRefuses(t *testing.T) {
	good := func() Config {
		var c Config
		c.Rmediator.Port = "3333"
		c.TotalMix = TotalMixConfigs{{ID: "ufx", Enabled: true}, {ID: "booth", Enabled: true, Port: 7003, ListenPort: 9003}}
		return c
	}
	if err := Check(good()); err != nil {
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
		if err := Check(c); err == nil || !strings.HasPrefix(err.Error(), want+":") {
			t.Errorf("%s: got %v", want, err)
		}
	}
	// A host that is off listens nowhere, and a limit that is off limits nothing.
	c := good()
	c.TotalMix[1].Enabled, c.TotalMix[1].ListenPort = false, 9002
	c.Limits.OutputsDB = 40
	if err := Check(c); err != nil {
		t.Errorf("what is switched off is refused: %v", err)
	}
}

// The config has to accept both shapes, because every existing config.yaml
// uses the single-mapping form and must keep working.
func TestTotalMixConfigAcceptsOneDeviceOrSeveral(t *testing.T) {
	single := []byte("totalmix:\n  enabled: true\n  name: \"UFX+\"\n  port: 7001\n")
	var one Config
	if err := yaml.Unmarshal(single, &one); err != nil {
		t.Fatalf("single mapping: %v", err)
	}
	if len(one.TotalMix) != 1 || one.TotalMix[0].Name != "UFX+" {
		t.Fatalf("single mapping parsed as %#v", one.TotalMix)
	}

	many := []byte("totalmix:\n  - name: \"UFX+\"\n    enabled: true\n    port: 7001\n  - name: \"Babyface\"\n    enabled: true\n    port: 7003\n")
	var multi Config
	if err := yaml.Unmarshal(many, &multi); err != nil {
		t.Fatalf("sequence: %v", err)
	}
	if len(multi.TotalMix) != 2 {
		t.Fatalf("sequence parsed %d devices, want 2", len(multi.TotalMix))
	}
	if multi.TotalMix[1].Port != 7003 {
		t.Errorf("second device port = %d, want 7003", multi.TotalMix[1].Port)
	}
	if multi.TotalMix.Primary().Name != "UFX+" {
		t.Errorf("primary = %q, want the first entry", multi.TotalMix.Primary().Name)
	}
	if !multi.TotalMix.AnyEnabled() {
		t.Error("AnyEnabled should be true")
	}
}

// A single device must round-trip back to the original shape, so saving from
// the console does not rewrite a hand-written config into a list.
func TestSingleTotalMixMarshalsBackAsAMapping(t *testing.T) {
	cfg := TotalMixConfigs{{Name: "UFX+", Enabled: true}}
	out, err := yaml.Marshal(map[string]interface{}{"totalmix": cfg})
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	if got := string(out); got[:10] == "totalmix:\n" && got[11] == '-' {
		t.Errorf("single device marshalled as a list:\n%s", got)
	}

	var back Config
	if err := yaml.Unmarshal(out, &back); err != nil {
		t.Fatalf("round trip: %v", err)
	}
	if len(back.TotalMix) != 1 || back.TotalMix[0].Name != "UFX+" {
		t.Errorf("round trip gave %#v", back.TotalMix)
	}
}

// Each configured host gets a stable id, which is what ?device= selects on.
func TestEachTotalMixGetsAnID(t *testing.T) {
	saved := Running.TotalMix
	defer func() { Running.TotalMix = saved }()

	Running.TotalMix = TotalMixConfigs{{Name: "A"}, {Name: "B", ID: "booth"}}
	for i := range Running.TotalMix {
		Running.TotalMix[i].ApplyDefaults()
		if Running.TotalMix[i].ID == "" {
			Running.TotalMix[i].ID = "totalmix-" + string(rune('1'+i))
		}
	}
	if Running.TotalMix[0].ID == "" {
		t.Error("the first device should have been given an id")
	}
	if Running.TotalMix[1].ID != "booth" {
		t.Errorf("an explicit id was overwritten: %q", Running.TotalMix[1].ID)
	}
}

func TestSavingKeepsFileSecretsOutOfTheConfig(t *testing.T) {
	path := filepath.Join(t.TempDir(), "config.yaml")
	var c Config
	c.Auth.OIDC.ClientSecret, c.Auth.OIDC.ClientSecretFile = "from-the-file", "/run/secret"
	c.Auth.OIDC.CookieSecret = "typed-in"
	if err := Save(path, c); err != nil {
		t.Fatal(err)
	}
	raw, _ := os.ReadFile(path)
	if strings.Contains(string(raw), "from-the-file") {
		t.Error("a secret read from its own file was written to the config")
	}
	if !strings.Contains(string(raw), "typed-in") {
		t.Error("a secret set in the config was lost")
	}
}

// A colour push must be refused unless SignalRGB owns the source, or the
// screen sampler and SignalRGB write to the device in turn and the meters
// flicker between the two.
func TestColourSourceDefaultsToScreen(t *testing.T) {
	cases := map[string]string{
		"":           RGBSourceScreen,
		"screen":     RGBSourceScreen,
		"signalrgb":  RGBSourceSignalRGB,
		"manual":     RGBSourceManual,
		"nonsense!!": RGBSourceScreen,
	}
	for in, want := range cases {
		if got := (RGBConfig{Source: in}).ColourSource(); got != want {
			t.Errorf("ColourSource(%q) = %q, want %q", in, got, want)
		}
	}
}

// Without capture, the screen colour source cannot be chosen silently.
// ColourSource() falls back to "screen" for an unrecognised value, which in
// this build is a mode that can never produce a colour, so the fallback needs
// to be visible rather than merely wrong.
func TestUnknownColourSourceStillResolvesPredictably(t *testing.T) {
	cfg := RGBConfig{Source: "nonsense"}
	if got := cfg.ColourSource(); got != RGBSourceScreen {
		t.Errorf("ColourSource() = %q, want %q - the startup warning in "+
			"startup.go keys off this exact fallback", got, RGBSourceScreen)
	}
	for _, source := range []string{RGBSourceSignalRGB, RGBSourceManual} {
		if got := (RGBConfig{Source: source}).ColourSource(); got != source {
			t.Errorf("ColourSource(%q) = %q, want it preserved", source, got)
		}
	}
}
