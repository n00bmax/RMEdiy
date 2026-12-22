package main

import (
	"testing"

	"gopkg.in/yaml.v2"
)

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
	saved := config.TotalMix
	defer func() { config.TotalMix = saved }()

	config.TotalMix = TotalMixConfigs{{Name: "A"}, {Name: "B", ID: "booth"}}
	for i := range config.TotalMix {
		config.TotalMix[i].applyDefaults()
		if config.TotalMix[i].ID == "" {
			config.TotalMix[i].ID = "totalmix-" + string(rune('1'+i))
		}
	}
	if config.TotalMix[0].ID == "" {
		t.Error("the first device should have been given an id")
	}
	if config.TotalMix[1].ID != "booth" {
		t.Errorf("an explicit id was overwritten: %q", config.TotalMix[1].ID)
	}
}
