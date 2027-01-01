package mcp

import (
	"github.com/n00bmax/RMEdiy/internal/testkit/rig"
	"path/filepath"
	"strings"
	"testing"

	"github.com/n00bmax/RMEdiy/internal/store"
	"github.com/n00bmax/RMEdiy/pkg/tmremote"
)

// mcpScenes keeps a test's scenes out of the real file.
func mcpScenes(t *testing.T) {
	t.Helper()
	store.Settle()
	was := store.StatePath
	store.StatePath = filepath.Join(t.TempDir(), "state.json")
	t.Cleanup(func() { store.Settle(); store.StatePath = was })
}

func TestMCPDeskToolsWrite(t *testing.T) {
	s, sent := rig.Mixer(t)
	for address, v := range map[string]float32{
		"/input/0/eq/enable": 0, "/input/0/eq/band1gain": 0, "/input/0/eq/band1freq": 100, "/controlroom/phones1": 1,
		"/controlroom/linkab": 0, "/reverb/enable": 0, "/globalmute": 1,
	} {
		s.TestFeed(address, []interface{}{v})
	}
	for _, c := range []struct{ tool, args, address string }{
		{"rename_channel", `{"channel":"mic","name":"Vocal"}`, "/input/0/name"},
		{"assign_output", `{"role":"phones_1","channel":"phones 2"}`, "/controlroom/phones1"},
		{"assign_output", `{"role":"main","channel":"phones 2","confirm":true}`, "/controlroom/mainout"},
		{"set_switch", `{"switch":"link_ab","on":true}`, "/controlroom/linkab"},
		{"load_preset", `{"what":"eq","channel":"input 1","number":2,"confirm":true}`, "/input/0/eq/loadpreset"},
		{"load_preset", `{"what":"reverb","number":1,"confirm":true}`, "/reverb/loadpreset"},
		{"load_layout", `{"number":2,"confirm":true}`, "/layout/load/2"},
		{"desk_action", `{"action":"undo","confirm":true}`, "/undo"},
		{"desk_action", `{"action":"save_snapshot","confirm":true}`, "/snapshot/save"},
		{"desk_action", `{"action":"show_window"}`, "/showwindow"},
	} {
		text, failed := mcpCall(t, c.tool, c.args)
		if got := sent(); failed || got != c.address {
			t.Errorf("%s %s sent %q, want %s (%s)", c.tool, c.args, got, c.address, text)
		}
	}
	s.TestDevice("UFX")
	s.TestState("UFX", tmremote.State{Slots: map[string][]string{"eq": {"EQ Preset 1", "Vox"}}})
	if text, _ := mcpCall(t, "load_preset", `{"what":"eq","channel":"input 1","number":2}`); !strings.Contains(text, "2 (Vox)") {
		t.Errorf("a named preset is asked about as %q", text)
	}
	if got := sent(); got != "" {
		t.Errorf("asking sent %s", got)
	}
	if ch, _ := mcpChannel(s, "vocal", ""); ch == nil {
		t.Error("the new name is not known here")
	}
	for _, c := range []struct{ tool, args string }{
		{"desk_action", `{"action":"undo"}`}, {"desk_action", `{"action":"save_snapshot"}`},
		{"load_preset", `{"what":"reverb","number":1}`}, {"load_layout", `{"number":1}`},
		{"assign_output", `{"role":"main","channel":"phones 1"}`}, {"set_switch", `{"switch":"global_mute","on":false}`},
	} {
		if text, _ := mcpCall(t, c.tool, c.args); sent() != "" || !strings.Contains(text, "Needs confirmation") {
			t.Errorf("%s %s did not ask: %s", c.tool, c.args, text)
		}
	}
	for _, c := range []struct{ tool, args string }{
		{"load_layout", `{"number":1.5,"confirm":true}`}, {"load_preset", `{"what":"echo","number":1,"confirm":true}`},
		{"load_preset", `{"what":"eq","channel":"main","number":1,"confirm":true}`}, {"rename_channel", `{"channel":"main","name":" "}`},
		{"assign_output", `{"role":"cue","channel":"main"}`}, {"desk_action", `{"action":"explode","confirm":true}`},
	} {
		if text, failed := mcpCall(t, c.tool, c.args); !failed || sent() != "" {
			t.Errorf("%s %s should be refused, said %q", c.tool, c.args, text)
		}
	}
}

// A batch is checked before any of it is written.
func TestMCPBatchIsAllOrNothing(t *testing.T) {
	s, sent := rig.Mixer(t)
	s.TestFeed("/input/0/eq/band1gain", []interface{}{float32(0)})
	s.TestFeed("/input/0/eq/band1freq", []interface{}{float32(100)})
	good := `{"address":"/input/0/eq/band1gain","value":3}`
	if text, failed := mcpCall(t, "set_controls", `{"changes":[`+good+`,{"address":"/nope","value":1}]}`); !failed || sent() != "" {
		t.Errorf("wrote half a bad batch: %s", text)
	}
	if text, _ := mcpCall(t, "set_controls", `{"changes":[`+good+`,{"address":"/input/0/48v","value":1}]}`); sent() != "" || !strings.Contains(text, "48 V") {
		t.Errorf("a batch slipped 48 V past the question: %s", text)
	}
	if text, failed := mcpCall(t, "set_controls", `{"changes":[`+good+`,{"address":"/input/0/eq/band1freq","value":200}]}`); failed ||
		sent() != "/input/0/eq/band1gain" || sent() != "/input/0/eq/band1freq" {
		t.Errorf("the batch was not written in order: %s", text)
	}
	// A batch cannot carry its own yes.
	if text, _ := mcpCall(t, "set_controls", `{"changes":[{"address":"/input/0/48v","value":1,"confirm":true}]}`); sent() != "" {
		t.Errorf("confirm inside a change was accepted: %s", text)
	}
}

func TestMCPCopiesASubmixAndKeepsTheOldOne(t *testing.T) {
	mcpScenes(t)
	s, sent := rig.Mixer(t)
	for address, v := range map[string]float32{
		"/mix/in/0/1/fader": -6, "/mix/in/0/2/fader": -20, "/mix/in/0/1/balpan": 0, "/mix/in/0/2/balpan": 0, "/mix/in/0/1/solo": 1, "/mix/in/0/2/solo": 0,
	} {
		s.TestFeed(address, []interface{}{v})
	}
	if text, _ := mcpCall(t, "copy_submix", `{"from":"phones 1","to":"phones 2"}`); sent() != "" || !strings.Contains(text, "Needs confirmation") {
		t.Fatalf("did not ask: %s", text)
	}
	text, failed := mcpCall(t, "copy_submix", `{"from":"phones 1","to":"phones 2","confirm":true}`)
	if failed || sent() != "/mix/in/0/2/fader" || sent() != "" {
		t.Fatalf("copied something other than the one level that differs: %s", text)
	}
	if _, failed := mcpCall(t, "scenes", `{"recall":"Before copying to Phones 2","confirm":true}`); failed || sent() != "/mix/in/0/2/fader" {
		t.Error("the mix it replaced cannot be put back")
	}
	if v, _ := s.ControlValue("/mix/in/0/2/fader"); v != -20 {
		t.Errorf("put back %v", v)
	}
}

func TestMCPScenes(t *testing.T) {
	mcpScenes(t)
	rig.Mixer(t)
	if text, failed := mcpCall(t, "save_scene", `{"name":"Night","include":"outputs"}`); failed {
		t.Fatal(text)
	}
	if text, _ := mcpCall(t, "scenes", `{}`); !strings.Contains(text, "Night") {
		t.Errorf("not listed: %s", text)
	}
	if text, _ := mcpCall(t, "delete_scene", `{"name":"night"}`); !strings.Contains(text, "Needs confirmation") {
		t.Errorf("deleted without asking: %s", text)
	}
	if text, failed := mcpCall(t, "delete_scene", `{"name":"night","confirm":true}`); failed {
		t.Error(text)
	}
	if text, _ := mcpCall(t, "scenes", `{}`); strings.Contains(text, "Night") {
		t.Errorf("still there: %s", text)
	}
}
