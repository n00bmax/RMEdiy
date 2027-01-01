package mcp

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io/fs"
	"net/http"
	"net/url"
	"path"
	"sort"
	"strings"
	"sync"
	"unicode/utf8"

	"github.com/n00bmax/RMEdiy/pkg/mcp"
)

// What an assistant can look up, and every endpoint of RMEdiy for what no tool is made for.
// The main package fills these in: it has the documents, the list of routes and the router.

// Endpoint is one line of the API list.
type Endpoint struct {
	Method  string `json:"method"`
	Path    string `json:"path"`
	Does    string `json:"does"`
	Body    string `json:"body,omitempty"`
	Changes bool   `json:"changes,omitempty"`
}

var (
	Guides    fs.FS
	Endpoints []Endpoint
	Router    http.Handler
)

/* ---- documents ------------------------------------------------------------ */

// A section is a piece of a guide that fits in an answer.
type section struct{ id, title, text string }

const sectionMost = 6000

var sections = sync.OnceValue(func() []section {
	var list []section
	if Guides == nil {
		return nil
	}
	_ = fs.WalkDir(Guides, ".", func(file string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		raw, err := fs.ReadFile(Guides, file)
		if err == nil {
			list = append(list, cut(file, strings.ReplaceAll(string(raw), "\r\n", "\n"))...)
		}
		return nil
	})
	return list
})

// cut divides a guide at its headings, and a long part between two paragraphs.
func cut(file, text string) (list []section) {
	heading, title, code := "", path.Base(file), false
	var body strings.Builder
	flush := func() {
		if strings.TrimSpace(body.String()) != "" {
			list = append(list, section{fmt.Sprintf("%s#%d", file, len(list)+1), title, strings.TrimSpace(body.String())})
		}
		body.Reset()
	}
	for _, line := range strings.SplitAfter(text, "\n") {
		if strings.HasPrefix(line, "```") {
			code = !code
		}
		text := strings.TrimLeft(line, "#")
		bold, _, lead := strings.Cut(strings.TrimPrefix(line, "**"), "**")
		if !code && len(line) > len(text) && strings.HasPrefix(text, " ") && strings.HasSuffix(file, ".md") {
			flush()
			heading = strings.TrimSpace(text)
			title = heading
		} else if lead && !code && body.Len() > sectionMost/3 && strings.HasPrefix(line, "**") {
			// A note of its own, which says in bold what it is about.
			flush()
			title = heading + ": " + bold
		} else if body.Len() > sectionMost && (strings.TrimSpace(line) == "" || strings.HasSuffix(file, ".csv")) && !code {
			flush()
		}
		body.WriteString(line)
	}
	flush()
	return list
}

// lookUp finds the sections with the most of the words, those in a title first.
func lookUp(search string, most int) []map[string]string {
	words := strings.Fields(strings.ToLower(search))
	type hit struct {
		section
		points int
	}
	var hits []hit
	for _, s := range sections() {
		title, text, points, all := strings.ToLower(s.title), strings.ToLower(s.text), 0, true
		for _, w := range words {
			n := min(strings.Count(text, w), 5)
			all = all && n > 0
			if strings.Contains(title, w) {
				n += 8
			}
			if n > 0 {
				points += n + 5
			}
		}
		if all {
			points += 20
		}
		if points > 0 {
			hits = append(hits, hit{s, points})
		}
	}
	sort.SliceStable(hits, func(i, j int) bool { return hits[i].points > hits[j].points })
	out := []map[string]string{}
	for _, h := range hits[:min(len(hits), most)] {
		out = append(out, map[string]string{"section": h.id, "title": h.title, "begins": clip(around(h.text, words), 400)})
	}
	return out
}

// around is the text from the line where one of the words stands first.
func around(text string, words []string) string {
	at := len(text)
	lower := strings.ToLower(text)
	for _, w := range words {
		if i := strings.Index(lower, w); i >= 0 && i < at {
			at = i
		}
	}
	if at >= len(text) || len(lower) != len(text) {
		return text
	}
	return text[strings.LastIndex(text[:at], "\n")+1:]
}

func clip(text string, most int) string {
	if len(text) <= most {
		return text
	}
	for most > 0 && !utf8.RuneStart(text[most]) {
		most--
	}
	return text[:most] + " …"
}

func documents(context.Context) []mcp.Document {
	list := []mcp.Document{{URI: "rmediy://api", Name: "API", Description: "Every endpoint of RMEdiy", MIME: "application/json",
		Read: func() (string, error) { b, err := json.Marshal(Endpoints); return string(b), err }}}
	if Guides == nil {
		return list
	}
	about := map[string]string{"README.md": "What RMEdiy does", "SETUP.md": "Setting it up, every feature, the API and MCP",
		"AGENTS.md":               "Design, and what is known of RME's protocols: OSC addresses, SysEx, MADI converters",
		"docs/totalmix-remote.md": "TotalMix's Network Remote protocol", "docs/ufx-metering.md": "Where the levels come from"}
	_ = fs.WalkDir(Guides, ".", func(file string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		kind, says := "text/markdown", about[file]
		if strings.HasSuffix(file, ".csv") {
			kind, says = "text/csv", "RME's MIDI table for the ADI-2: "+strings.TrimSuffix(path.Base(file), ".csv")
		}
		list = append(list, mcp.Document{URI: "rmediy://" + file, Name: file, Description: says, MIME: kind,
			Read: func() (string, error) { b, err := fs.ReadFile(Guides, file); return string(b), err }})
		return nil
	})
	return list
}

/* ---- endpoints ------------------------------------------------------------ */

// Not for an assistant: who may come in, this server itself, and streams. The configuration
// can be read but not written, because it holds the login and the key.
func closed(method, at string) string {
	switch {
	case at == "/ws":
		return "that is a stream; ask the endpoints for the same data"
	case strings.HasPrefix(at, "/auth/"), at == "/mcp", strings.HasPrefix(at, "/mcp/"), at == "/set", strings.HasPrefix(at, "/set/"):
		return "logins and other ways in are not for an assistant"
	case strings.HasPrefix(at, "/api/config") && method != http.MethodGet:
		return "the configuration holds the login, so the user changes it on the Setup page"
	case at == "/api/displays/preview":
		return "a picture of the user's screen is not for an assistant"
	}
	return ""
}

// endpointFor finds the line of the list that a path belongs to.
func endpointFor(method, at string) (Endpoint, bool) {
	parts := strings.Split(at, "/")
	for _, e := range Endpoints {
		want := strings.Split(e.Path, "/")
		if e.Method != method || len(want) != len(parts) {
			continue
		}
		same := true
		for i := range want {
			same = same && (want[i] == parts[i] || strings.HasPrefix(want[i], ":") && parts[i] != "")
		}
		if same {
			return e, true
		}
	}
	return Endpoint{}, false
}

const answerMost = 40000

func knowledgeTools(ctx context.Context) []mcp.Tool {
	tools := []mcp.Tool{{
		Name: "read_docs", ReadOnly: true,
		Description: "RMEdiy's guides and what is known of RME's protocols: setup, every feature, OSC addresses, the ADI-2's MIDI table, MADI converters. " +
			"Search first, then read a section. Use it before saying that something cannot be done.",
		Properties: map[string]interface{}{"search": mcp.String("Words to look for, such as \"room eq delay\"."),
			"section": mcp.String("A section that a search named, to read all of it.")},
		Run: func(a mcp.Args) (interface{}, error) {
			if id := a.Text("section"); id != "" {
				for _, s := range sections() {
					if s.id == id {
						return s.title + "\n\n" + clip(s.text, answerMost), nil
					}
				}
				return nil, fmt.Errorf("there is no section %q", id)
			}
			if a.Text("search") == "" {
				return nil, fmt.Errorf("give search or section")
			}
			return lookUp(a.Text("search"), 8), nil
		},
	}, {
		Name: "list_endpoints", ReadOnly: true,
		Description: "Every endpoint of RMEdiy's own API, with what it does and an example of what to send.",
		Properties:  map[string]interface{}{"search": mcp.String("Only those with these words.")},
		Run: func(a mcp.Args) (interface{}, error) {
			out := []Endpoint{}
			for _, e := range Endpoints {
				in, all := strings.ToLower(e.Method+" "+e.Path+" "+e.Does), true
				for _, w := range strings.Fields(strings.ToLower(a.Text("search"))) {
					all = all && strings.Contains(in, w)
				}
				if all && closed(e.Method, e.Path) == "" {
					out = append(out, e)
				}
			}
			return out, nil
		},
	}}
	caller := mcp.Request(ctx)
	if Router == nil || caller == nil {
		return tools
	}
	return append(tools, mcp.Tool{
		Name: "call_endpoint",
		Description: "Call any endpoint from list_endpoints, for what no other tool does. Prefer the other tools: they know names and check levels. " +
			"Every call that changes something needs confirmation.",
		Properties: map[string]interface{}{"method": mcp.String("", "GET", "POST", "PUT", "DELETE"),
			"path":   mcp.String("With its values filled in, such as /api/scenes/12/recall. A query is allowed."),
			"body":   map[string]interface{}{"type": "object", "description": "What to send, as the list shows."},
			"search": mcp.String("Only the entries of a long list that contain this."), "confirm": mcp.Confirm()},
		Required: []string{"method", "path"},
		Run:      func(a mcp.Args) (interface{}, error) { return callEndpoint(caller, a) },
	})
}

func callEndpoint(caller *http.Request, a mcp.Args) (interface{}, error) {
	method := strings.ToUpper(a.Text("method"))
	to, err := url.Parse(a.Text("path"))
	if err != nil || to.Host != "" || to.Scheme != "" || path.Clean(to.Path) != to.Path {
		return nil, fmt.Errorf("give a path as list_endpoints has it")
	}
	if why := closed(method, to.Path); why != "" {
		return nil, fmt.Errorf("%s is not open here: %s", to.Path, why)
	}
	e, known := endpointFor(method, to.Path)
	if !known {
		return nil, fmt.Errorf("there is no %s %s. Look with list_endpoints", method, to.Path)
	}
	if e.Changes || method != http.MethodGet {
		if err := mcp.Confirmed(a, fmt.Sprintf("%s %s: %s.", method, to.Path, e.Does)); err != nil {
			return nil, err
		}
	}
	var body []byte
	if b, ok := a["body"]; ok {
		body, _ = json.Marshal(b)
	}
	r, err := http.NewRequestWithContext(caller.Context(), method, to.RequestURI(), bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	// The same caller with the same rights, whatever the endpoint asks for.
	r.Header = caller.Header.Clone()
	r.Header.Del("Accept-Encoding")
	r.Header.Set("Content-Type", "application/json")
	r.Host, r.RemoteAddr, r.RequestURI, r.TLS = caller.Host, caller.RemoteAddr, to.RequestURI(), caller.TLS
	w := &answer{header: http.Header{}, code: http.StatusOK}
	Router.ServeHTTP(w, r)
	text := w.body.String()
	if w.code >= 300 {
		return nil, fmt.Errorf("%d: %s", w.code, clip(strings.TrimSpace(text), 2000))
	}
	if !utf8.ValidString(text) {
		return nil, fmt.Errorf("the answer is a file, not text")
	}
	if words := strings.ToLower(a.Text("search")); words != "" {
		text = only(text, words)
	}
	if len(text) > answerMost {
		return fmt.Sprintf("The first part of %d characters. Use search to see less.\n%s", len(text), clip(text, answerMost)), nil
	}
	return text, nil
}

// only keeps the entries of a list that contain the text, also of a list inside an object.
func only(text, search string) string {
	var v interface{}
	if json.Unmarshal([]byte(text), &v) != nil {
		return text
	}
	has := func(v interface{}) bool {
		b, _ := json.Marshal(v)
		return strings.Contains(strings.ToLower(string(b)), search)
	}
	var keep func(interface{}) interface{}
	keep = func(v interface{}) interface{} {
		switch v := v.(type) {
		case []interface{}:
			out := []interface{}{}
			for _, one := range v {
				if has(one) {
					out = append(out, one)
				}
			}
			return out
		case map[string]interface{}:
			out := map[string]interface{}{}
			for k, one := range v {
				switch one.(type) {
				case []interface{}, map[string]interface{}:
					out[k] = keep(one)
				default:
					if strings.Contains(strings.ToLower(k), search) || has(one) {
						out[k] = one
					}
				}
			}
			return out
		}
		return v
	}
	b, _ := json.Marshal(keep(v))
	return string(b)
}

// answer collects what a handler writes.
type answer struct {
	header http.Header
	body   bytes.Buffer
	code   int
	begun  bool
}

func (w *answer) Header() http.Header { return w.header }
func (w *answer) WriteHeader(code int) {
	if !w.begun {
		w.code, w.begun = code, true
	}
}
func (w *answer) Write(b []byte) (int, error) {
	w.begun = true
	return w.body.Write(b)
}
