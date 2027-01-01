package mcp

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"time"
)

const newest = "2025-06-18"

var versions = map[string]bool{"2024-11-05": true, "2025-03-26": true, "2025-06-18": true, "2025-11-25": true}

const maxMessage = 1 << 20

// Document is something an assistant can read, such as a manual.
type Document struct {
	URI, Name, Description string
	MIME                   string // text/markdown when empty
	Read                   func() (string, error)
}

// Server answers MCP messages. Tools and Documents are asked for every message, so a list can
// follow what is connected. The context is the request's own: see Request.
type Server struct {
	Name, Title, Version string
	Instructions         string // what an assistant should know before it calls anything
	Tools                func(context.Context) []Tool
	Documents            func(context.Context) []Document
}

type requestKey struct{}

// Request is the HTTP request a call came with, or nil. A tool can use it to see who asks.
func Request(ctx context.Context) *http.Request {
	r, _ := ctx.Value(requestKey{}).(*http.Request)
	return r
}

type message struct {
	ID     json.RawMessage `json:"id"`
	Method string          `json:"method"`
	Params struct {
		ProtocolVersion string `json:"protocolVersion"`
		Name            string `json:"name"`
		Arguments       Args   `json:"arguments"`
		URI             string `json:"uri"`
	} `json:"params"`
}

type object = map[string]interface{}

// Handle answers one JSON-RPC message. A notification has no answer: nil.
func (s *Server) Handle(ctx context.Context, raw []byte) []byte {
	var m message
	if err := json.Unmarshal(raw, &m); err != nil {
		return failure(nil, -32700, "one JSON-RPC message expected")
	}
	if len(m.ID) == 0 {
		return nil
	}
	switch m.Method {
	case "initialize":
		version := newest
		if versions[m.Params.ProtocolVersion] {
			version = m.Params.ProtocolVersion
		}
		can := object{"tools": object{}}
		if s.Documents != nil {
			can["resources"] = object{}
		}
		title := s.Title
		if title == "" {
			title = s.Name
		}
		return result(m.ID, object{"protocolVersion": version, "capabilities": can, "instructions": s.Instructions,
			"serverInfo": object{"name": s.Name, "title": title, "version": s.Version}})
	case "ping":
		return result(m.ID, object{})
	case "tools/list":
		list := []object{}
		for _, t := range s.tools(ctx) {
			schema := object{"type": "object", "properties": object{}, "additionalProperties": false}
			if t.Properties != nil {
				schema["properties"] = t.Properties
			}
			if len(t.Required) > 0 {
				schema["required"] = t.Required
			}
			list = append(list, object{"name": t.Name, "description": t.Description, "inputSchema": schema,
				"annotations": object{"readOnlyHint": t.ReadOnly, "openWorldHint": false}})
		}
		return result(m.ID, object{"tools": list})
	case "tools/call":
		for _, t := range s.tools(ctx) {
			if t.Name == m.Params.Name {
				return result(m.ID, call(t, m.Params.Arguments))
			}
		}
		return failure(m.ID, -32602, fmt.Sprintf("there is no tool called %q now", m.Params.Name))
	case "resources/list":
		list := []object{}
		for _, d := range s.documents(ctx) {
			list = append(list, object{"uri": d.URI, "name": d.Name, "description": d.Description, "mimeType": d.mime()})
		}
		return result(m.ID, object{"resources": list})
	case "resources/read":
		for _, d := range s.documents(ctx) {
			if d.URI != m.Params.URI {
				continue
			}
			text, err := d.Read()
			if err != nil {
				return failure(m.ID, -32603, err.Error())
			}
			return result(m.ID, object{"contents": []object{{"uri": d.URI, "mimeType": d.mime(), "text": text}}})
		}
		return failure(m.ID, -32002, fmt.Sprintf("there is no document %q", m.Params.URI))
	}
	return failure(m.ID, -32601, "method not supported")
}

func (s *Server) tools(ctx context.Context) []Tool {
	if s.Tools == nil {
		return nil
	}
	return s.Tools(ctx)
}

func (s *Server) documents(ctx context.Context) []Document {
	if s.Documents == nil {
		return nil
	}
	return s.Documents(ctx)
}

func (d Document) mime() string {
	if d.MIME == "" {
		return "text/markdown"
	}
	return d.MIME
}

// call runs a tool. One that failed is a result too, so the assistant can read why.
func call(t Tool, a Args) object {
	said, err := t.Run(a)
	if err != nil {
		var asks NeedsConfirm
		return content(err.Error(), !errors.As(err, &asks))
	}
	text, plain := said.(string)
	if !plain {
		encoded, err := json.Marshal(said)
		if err != nil {
			return content("the answer cannot be written as JSON: "+err.Error(), true)
		}
		text = string(encoded)
	}
	return content(text, false)
}

func content(text string, failed bool) object {
	return object{"content": []object{{"type": "text", "text": text}}, "isError": failed}
}

func result(id json.RawMessage, v interface{}) []byte {
	return encode(object{"jsonrpc": "2.0", "id": id, "result": v})
}

func failure(id json.RawMessage, code int, text string) []byte {
	return encode(object{"jsonrpc": "2.0", "id": id, "error": object{"code": code, "message": text}})
}

func encode(v object) []byte {
	b, _ := json.Marshal(v)
	return b
}

// ServeHTTP is MCP's streamable HTTP in its simplest form: one message for each POST. It checks
// no key and no origin. Put a handler that does in front of it if others can reach the port,
// and refuse requests from web pages even on this computer only.
func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		http.Error(w, "send a message with POST", http.StatusMethodNotAllowed)
		return
	}
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxMessage))
	if err != nil {
		raw = nil // answered as a message that cannot be read
	}
	answer := s.Handle(context.WithValue(r.Context(), requestKey{}, r), raw)
	if answer == nil {
		w.WriteHeader(http.StatusAccepted)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write(answer)
}

// ServeStdio answers one message a line until in ends, for clients that start a program.
// Nothing else may write to out.
func (s *Server) ServeStdio(ctx context.Context, in io.Reader, out io.Writer) error {
	return eachLine(in, out, func(line []byte) []byte { return s.Handle(ctx, line) })
}

// Bridge connects a client that can only start a program to a server that answers over HTTP.
// The header is sent along with each message, for a key.
func Bridge(target string, header http.Header, in io.Reader, out io.Writer) error {
	client := &http.Client{Timeout: 30 * time.Second}
	return eachLine(in, out, func(line []byte) []byte {
		answer, err := post(client, target, header, line)
		var m message
		_ = json.Unmarshal(line, &m)
		if len(m.ID) == 0 {
			return nil // a notification gets no answer, whatever happened
		}
		if err != nil {
			return failure(m.ID, -32000, err.Error())
		}
		return answer
	})
}

func eachLine(in io.Reader, out io.Writer, answer func([]byte) []byte) error {
	lines := bufio.NewScanner(in)
	lines.Buffer(make([]byte, 64<<10), maxMessage)
	for lines.Scan() {
		line := bytes.TrimSpace(lines.Bytes())
		if len(line) == 0 {
			continue
		}
		if said := answer(line); said != nil {
			_, err := fmt.Fprintf(out, "%s\n", bytes.TrimSpace(said))
			if err != nil {
				return err
			}
		}
	}
	return lines.Err()
}

func post(client *http.Client, target string, header http.Header, body []byte) ([]byte, error) {
	req, err := http.NewRequest(http.MethodPost, target, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	for name, values := range header {
		req.Header[name] = values
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	answer, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err == nil && resp.StatusCode >= 300 {
		err = fmt.Errorf("%s: %s", resp.Status, bytes.TrimSpace(answer))
	}
	return answer, err
}
