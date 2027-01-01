package mcp

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/n00bmax/RMEdiy/internal/store"
	"github.com/n00bmax/RMEdiy/internal/testkit/rig"
)

func TestMCPSpeakerSets(t *testing.T) {
	mcpScenes(t)
	s, sent := rig.Mixer(t)
	s.TestFeed("/output/0/mute", []interface{}{float32(0)})
	s.TestFeed("/output/1/mute", []interface{}{float32(1)})
	s.TestFeed("/globalmute", []interface{}{float32(1)})
	if strings.Contains(toolNames(), "speaker_sets") || strings.Contains(toolNames(), " trim ") {
		t.Fatal("tools are offered for sets nobody made, or a feed that is not there")
	}
	file := `[{"device":"ufx","selected":"a","dim_db":20,"sets":[
		{"id":"a","name":"Desk","speakers":[{"target":"ch:out/0","trim":0}]},
		{"id":"b","name":"Cans","speakers":[{"target":"ch:out/1","trim":0}]}]}]`
	if err := os.WriteFile(filepath.Join(filepath.Dir(store.StatePath), "rmediy-speakers.json"), []byte(file), 0o600); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(toolNames(), "speaker_sets") {
		t.Fatal("the sets are not offered")
	}
	text, failed := mcpCall(t, "speaker_sets", `{}`)
	if failed || !strings.Contains(text, "Desk: chosen, -20.0 dB") || !strings.Contains(text, "Cans: -30.0 dB, muted") || sent() != "" {
		t.Errorf("looking says %q", text)
	}
	for _, c := range []struct{ args, want string }{
		{`{"change":-3}`, "/output/0/volume"},
		{`{"mute":true}`, "/output/0/mute"},
		{`{"dim":true}`, "/output/0/volume"},
	} {
		text, failed := mcpCall(t, "speaker_sets", c.args)
		if got := sent(); failed || got != c.want {
			t.Errorf("%s sent %q: %s", c.args, got, text)
		}
	}
	for args, want := range map[string]string{
		`{"change":9}`: "Needs confirmation", `{"level":3}`: "Needs confirmation", `{"play":"Attic"}`: "no speaker set",
		`{"mute":true,"level":-20}`: "one of", `{"mute":"yes"}`: "true or false", `{"level":"loud"}`: "numbers",
	} {
		text, _ := mcpCall(t, "speaker_sets", args)
		if got := sent(); !strings.Contains(text, want) || got != "" {
			t.Errorf("%s sent %q and says %q", args, got, text)
		}
	}
	if text, failed := mcpCall(t, "speaker_sets", `{"play":"cans","confirm":true}`); failed || !strings.Contains(text, "Cans: chosen") || sent() == "" {
		t.Errorf("switching: %s", text)
	}
}
