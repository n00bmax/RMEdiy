// Package mcp is a small MCP server: give it a list of tools and documents, and an assistant
// such as Claude can use them over HTTP or over a program's standard input and output.
//
// It uses the standard library only and knows nothing of audio. A server has no sessions and
// no streams: one JSON-RPC message in, one answer out.
//
//	s := &mcp.Server{Name: "lamp", Version: "1", Tools: func(context.Context) []mcp.Tool {
//		return []mcp.Tool{{
//			Name: "set_lamp", Description: "Switch the lamp.",
//			Properties: map[string]interface{}{"on": mcp.Bool("true is on.")}, Required: []string{"on"},
//			Run: func(a mcp.Args) (interface{}, error) { on, err := a.On(); return setLamp(on), err },
//		}}
//	}}
//	http.Handle("/mcp", s)            // or: s.ServeStdio(ctx, os.Stdin, os.Stdout)
package mcp

import (
	"fmt"
	"math"
	"strconv"
	"strings"
)

// Tool is one thing an assistant can do.
type Tool struct {
	Name        string
	Description string
	Properties  map[string]interface{} // the arguments, as made by String, Number, Bool and List
	Required    []string
	ReadOnly    bool
	// Run does it. A string is given to the assistant as it is, anything else as JSON. An
	// error is given to it too, so its text should say what to do about it.
	Run func(Args) (interface{}, error)
}

// Args are the arguments of a call.
type Args map[string]interface{}

// NeedsConfirm is an answer, not a failure: the call was understood and nothing was done.
type NeedsConfirm string

func (n NeedsConfirm) Error() string {
	return "Needs confirmation, nothing was changed. " + string(n) +
		" Ask the user, then call again with confirm=true if they agree."
}

// Confirmed asks before a risky change: it returns an error until the call has confirm=true.
// This guards against mistakes. It is not a lock, since an assistant can confirm by itself.
func Confirmed(a Args, why string) error {
	if yes, _ := a["confirm"].(bool); yes {
		return nil
	}
	return NeedsConfirm(why)
}

// Text is an argument as text, empty when it is missing.
func (a Args) Text(name string) string {
	switch v := a[name].(type) {
	case string:
		return strings.TrimSpace(v)
	case float64:
		return strconv.FormatFloat(v, 'f', -1, 64)
	}
	return ""
}

// Number is an argument that has to be a real number.
func (a Args) Number(name string) (float64, bool) {
	v, ok := a[name].(float64)
	return v, ok && !math.IsNaN(v) && !math.IsInf(v, 0)
}

// On is the argument "on".
func (a Args) On() (bool, error) {
	v, ok := a["on"].(bool)
	if !ok {
		return false, fmt.Errorf("on must be true or false")
	}
	return v, nil
}

// MaxList is how many entries a list may have.
const MaxList = 200

// List is an argument that is a list of objects.
func (a Args) List(name string) ([]Args, error) {
	raw, _ := a[name].([]interface{})
	if len(raw) == 0 || len(raw) > MaxList {
		return nil, fmt.Errorf("%s must be a list of 1 to %d", name, MaxList)
	}
	out := make([]Args, len(raw))
	for i, one := range raw {
		m, ok := one.(map[string]interface{})
		if !ok {
			return nil, fmt.Errorf("%s must be a list of objects", name)
		}
		out[i] = m
	}
	return out, nil
}

// String describes an argument that is text, or one of the given choices.
func String(description string, choices ...string) map[string]interface{} {
	p := map[string]interface{}{"type": "string"}
	if description != "" {
		p["description"] = description
	}
	if len(choices) > 0 {
		p["enum"] = choices
	}
	return p
}

// Number describes an argument that is a number.
func Number(description string) map[string]interface{} {
	return map[string]interface{}{"type": "number", "description": description}
}

// Bool describes an argument that is true or false.
func Bool(description string) map[string]interface{} {
	return map[string]interface{}{"type": "boolean", "description": description}
}

// List describes an argument that is a list of objects with these properties.
func List(description string, properties map[string]interface{}, required ...string) map[string]interface{} {
	return map[string]interface{}{"type": "array", "minItems": 1, "maxItems": MaxList, "description": description,
		"items": map[string]interface{}{"type": "object", "properties": properties, "required": required}}
}

// Confirm describes the argument that Confirmed looks at.
func Confirm() map[string]interface{} {
	return Bool("Only after the user has agreed to what an earlier call said needs confirmation.")
}
