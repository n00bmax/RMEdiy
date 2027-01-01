package mcp_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/n00bmax/RMEdiy/pkg/mcp"
)

func lamp(seen *bool) *mcp.Server {
	return &mcp.Server{Name: "lamp", Version: "1", Instructions: "One lamp.",
		Tools: func(ctx context.Context) []mcp.Tool {
			return []mcp.Tool{{
				Name: "set_lamp", Description: "Switch the lamp.", Required: []string{"on"},
				Properties: map[string]interface{}{"on": mcp.Bool("true is on."), "confirm": mcp.Confirm()},
				Run: func(a mcp.Args) (interface{}, error) {
					on, err := a.On()
					if err != nil {
						return nil, err
					}
					if on {
						if err := mcp.Confirmed(a, "It is bright."); err != nil {
							return nil, err
						}
					}
					if seen != nil {
						*seen = mcp.Request(ctx) != nil
					}
					return map[string]bool{"on": on}, nil
				},
			}}
		},
		Documents: func(context.Context) []mcp.Document {
			return []mcp.Document{{URI: "lamp://manual", Name: "Manual", Read: func() (string, error) { return "Turn it on.", nil }},
				{URI: "lamp://lost", Name: "Lost", Read: func() (string, error) { return "", errors.New("lost") }}}
		}}
}

func ask(t *testing.T, s *mcp.Server, method, params string) string {
	t.Helper()
	got := s.Handle(context.Background(), []byte(`{"jsonrpc":"2.0","id":1,"method":"`+method+`","params":`+params+`}`))
	if !json.Valid(got) {
		t.Fatalf("%s answered %q", method, got)
	}
	return string(got)
}

func TestWhatAClientAsks(t *testing.T) {
	s := lamp(nil)
	for _, c := range []struct{ method, params, want string }{
		{"initialize", `{"protocolVersion":"2025-03-26"}`, `"protocolVersion":"2025-03-26"`},
		{"initialize", `{"protocolVersion":"1999-01-01"}`, `"protocolVersion":"2025-06-18"`},
		{"initialize", `{}`, `"resources":{}`},
		{"tools/list", `{}`, `"required":["on"]`},
		{"tools/call", `{"name":"set_lamp","arguments":{"on":false}}`, `{\"on\":false}`},
		{"tools/call", `{"name":"set_lamp","arguments":{"on":true,"confirm":true}}`, `{\"on\":true}`},
		{"tools/call", `{"name":"set_lamp","arguments":{"on":true}}`, `"isError":false`},
		{"tools/call", `{"name":"set_lamp","arguments":{"on":true}}`, `Needs confirmation`},
		{"tools/call", `{"name":"set_lamp","arguments":{"on":true,"confirm":"yes"}}`, `Needs confirmation`},
		{"tools/call", `{"name":"set_lamp"}`, `"isError":true`},
		{"tools/call", `{"name":"lost"}`, `-32602`},
		{"resources/list", `{}`, `"mimeType":"text/markdown"`},
		{"resources/read", `{"uri":"lamp://manual"}`, `Turn it on.`},
		{"resources/read", `{"uri":"lamp://lost"}`, `-32603`},
		{"resources/read", `{"uri":"lamp://other"}`, `-32002`},
		{"prompts/list", `{}`, `-32601`},
	} {
		if got := ask(t, s, c.method, c.params); !strings.Contains(got, c.want) {
			t.Errorf("%s %s: no %s in %s", c.method, c.params, c.want, got)
		}
	}
	if got := s.Handle(context.Background(), []byte(`{"jsonrpc":"2.0","method":"notifications/initialized"}`)); got != nil {
		t.Errorf("a notification was answered with %s", got)
	}
	if got := s.Handle(context.Background(), []byte(`nonsense`)); !strings.Contains(string(got), "-32700") {
		t.Errorf("nonsense was answered with %s", got)
	}
	if got := ask(t, &mcp.Server{Name: "empty"}, "tools/list", "{}"); !strings.Contains(got, `"tools":[]`) {
		t.Errorf("no tools are %s", got)
	}
}

func TestHTTPAndTheBridgeToIt(t *testing.T) {
	seen := false
	s, key := lamp(&seen), ""
	web := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		key = r.Header.Get("X-Key")
		s.ServeHTTP(w, r)
	}))
	defer web.Close()
	in := `{"id":1,"method":"tools/call","params":{"name":"set_lamp","arguments":{"on":false}}}` + "\n\n" +
		`{"method":"notifications/initialized"}` + "\n" + `{"id":2,"method":"ping"}` + "\n"
	var out bytes.Buffer
	if err := mcp.Bridge(web.URL, http.Header{"X-Key": {"k"}}, strings.NewReader(in), &out); err != nil {
		t.Fatal(err)
	}
	if got := out.String(); strings.Count(got, "\n") != 2 || !strings.Contains(got, `"id":2`) || key != "k" || !seen {
		t.Errorf("the bridge printed %q, with key %q, and the request was seen: %v", got, key, seen)
	}
	out.Reset()
	web.Close()
	_ = mcp.Bridge(web.URL, nil, strings.NewReader(`{"id":3,"method":"ping"}`), &out)
	if !strings.Contains(out.String(), "-32000") {
		t.Errorf("a server that is gone gave %q", out.String())
	}
	w := httptest.NewRecorder()
	s.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/", nil))
	if w.Code != http.StatusMethodNotAllowed {
		t.Errorf("GET gave %d", w.Code)
	}
}

func TestLists(t *testing.T) {
	long := make([]interface{}, mcp.MaxList+1)
	for _, bad := range []interface{}{nil, "x", []interface{}{}, []interface{}{1.0}, long} {
		if _, err := (mcp.Args{"l": bad}).List("l"); err == nil {
			t.Errorf("%T was taken as a list", bad)
		}
	}
	got, err := (mcp.Args{"l": []interface{}{map[string]interface{}{"a": 1.5}}}).List("l")
	if err != nil || got[0].Text("a") != "1.5" {
		t.Errorf("got %v, %v", got, err)
	}
}

func ExampleServer() {
	lit := false
	s := &mcp.Server{Name: "lamp", Version: "1", Tools: func(context.Context) []mcp.Tool {
		return []mcp.Tool{{
			Name: "set_lamp", Description: "Switch the lamp.",
			Properties: map[string]interface{}{"on": mcp.Bool("true is on.")}, Required: []string{"on"},
			Run: func(a mcp.Args) (interface{}, error) {
				on, err := a.On()
				if err == nil {
					lit = on
				}
				return "Done.", err
			},
		}}
	}}
	_ = s.ServeStdio(context.Background(),
		strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"set_lamp","arguments":{"on":true}}}`), os.Stdout)
	fmt.Println(lit)
	// Output:
	// {"id":1,"jsonrpc":"2.0","result":{"content":[{"text":"Done.","type":"text"}],"isError":false}}
	// true
}
