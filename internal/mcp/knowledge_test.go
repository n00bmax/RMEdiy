package mcp

import (
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/n00bmax/RMEdiy/internal/testkit/rig"
)

func TestEndpointsThroughMCP(t *testing.T) {
	rig.Mixer(t)
	var got string
	Endpoints = []Endpoint{{"GET", "/api/things", "Lists things", "", false}, {"POST", "/api/things/:id/go", "Starts one", `{"n":1}`, true},
		{"GET", "/metercolor/:color", "Sets a colour", "", true}, {"PUT", "/api/config", "Configuration", "", true}, {"GET", "/ws", "Stream", "", false}}
	Router = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		got = fmt.Sprintf("%s %s %s key=%s from=%s", r.Method, r.RequestURI, body, r.Header.Get("X-RMEdiy-Key"), r.RemoteAddr)
		if r.URL.Path == "/api/things" {
			_, _ = io.WriteString(w, `{"list":[{"name":"Red"},{"name":"Blue"}],"total":2}`)
			return
		}
		http.Error(w, "too loud", http.StatusConflict)
	})
	defer func() { Endpoints, Router = nil, nil }()

	if said, failed := mcpCall(t, "call_endpoint", `{"method":"GET","path":"/api/things?all=1","search":"blue"}`); failed || said != `{"list":[{"name":"Blue"}]}` {
		t.Errorf("a search gave %s", said)
	}
	if !strings.Contains(got, "GET /api/things?all=1") || !strings.Contains(got, "key=a-key from=192.0.2.1") {
		t.Errorf("the endpoint saw %s", got)
	}
	for _, c := range []struct{ args, says string }{
		{`{"method":"POST","path":"/api/things/3/go","body":{"n":2}}`, "Needs confirmation"},
		{`{"method":"GET","path":"/metercolor/red"}`, "Needs confirmation"},
		{`{"method":"PUT","path":"/api/config","confirm":true}`, "not open here"},
		{`{"method":"GET","path":"/ws"}`, "not open here"},
		{`{"method":"GET","path":"/auth/login"}`, "not open here"},
		{`{"method":"POST","path":"/mcp","confirm":true}`, "not open here"},
		{`{"method":"GET","path":"/api/things/../config"}`, "give a path"},
		{`{"method":"GET","path":"/api/%2e%2e/auth/login"}`, "give a path"},
		{`{"method":"GET","path":"http://example.com/api/things"}`, "give a path"},
		{`{"method":"GET","path":"//example.com/api/things"}`, "give a path"},
		{`{"method":"DELETE","path":"/api/things"}`, "there is no"},
		{`{"method":"GET","path":"/api/other"}`, "there is no"},
	} {
		got = ""
		if said, _ := mcpCall(t, "call_endpoint", c.args); !strings.Contains(said, c.says) || got != "" {
			t.Errorf("%s: %s, and the endpoint saw %q", c.args, said, got)
		}
	}
	said, failed := mcpCall(t, "call_endpoint", `{"method":"POST","path":"/api/things/3/go","body":{"n":2},"confirm":true}`)
	if !failed || said != "409: too loud" || !strings.Contains(got, `/api/things/3/go {"n":2}`) {
		t.Errorf("once confirmed: %s, and the endpoint saw %s", said, got)
	}
	if said, _ := mcpCall(t, "list_endpoints", `{"search":"things"}`); strings.Count(said, `"path"`) != 2 {
		t.Errorf("the list is %s", said)
	}
}

func TestReadDocs(t *testing.T) {
	guide := "# Guide\nHello.\n## Trim\nMoves every send.\n```\n# not a heading\n```\n## Mute\nSilence, also with trim.\n" + strings.Repeat("Long line.\n\n", 2000)
	list := cut("a.md", guide)
	if len(list) < 5 || list[1].title != "Trim" || !strings.Contains(list[1].text, "# not a heading") {
		t.Fatalf("%d sections, the second is %+v", len(list), list[1])
	}
	for _, s := range list {
		if len(s.text) > sectionMost+200 {
			t.Errorf("%s has %d characters", s.id, len(s.text))
		}
	}
	before := sections
	sections = func() []section { return list }
	defer func() { sections = before }()
	rig.Mixer(t)
	said, _ := mcpCall(t, "read_docs", `{"search":"trim"}`)
	if !strings.HasPrefix(said, `[{"begins":"## Trim`) {
		t.Errorf("a search for trim gave %s", said)
	}
	if said, _ := mcpCall(t, "read_docs", `{"section":"a.md#2"}`); !strings.Contains(said, "Moves every send") {
		t.Errorf("the section is %s", said)
	}
	for _, args := range []string{`{}`, `{"section":"a.md#999"}`} {
		if _, failed := mcpCall(t, "read_docs", args); !failed {
			t.Errorf("%s was answered", args)
		}
	}
}

func TestDocuments(t *testing.T) {
	rig.Mixer(t)
	Guides = fstest.MapFS{"README.md": {Data: []byte("# RMEdiy")}, "static/x.csv": {Data: []byte("a,b")}}
	defer func() { Guides = nil }()
	w := mcpPost(`{"id":1,"method":"resources/list"}`)
	for _, want := range []string{"rmediy://api", "rmediy://README.md", "text/csv"} {
		if !strings.Contains(w.Body.String(), want) {
			t.Errorf("no %s in %s", want, w.Body)
		}
	}
	if w := mcpPost(`{"id":1,"method":"resources/read","params":{"uri":"rmediy://README.md"}}`); !strings.Contains(w.Body.String(), "# RMEdiy") {
		t.Errorf("the document is %s", w.Body)
	}
}
