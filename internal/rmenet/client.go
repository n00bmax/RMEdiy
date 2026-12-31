// Package rmenet reads and sets RME's newer converters over the network: 12Mic, 12Mic-D,
// AVB Tool, M-32 AD and DA Pro, M-1610 Pro and M-1620 Pro. They take JSON by HTTP POST, as
// chapter 150 of each unit's online manual describes (docs.rme-audio.com). A value of null
// asks for it, and any other sets it. Nothing is sent by the unit on its own.
//
// It follows the manuals and has not been tried on a unit.
package rmenet

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"time"
)

type tree = map[string]interface{}

// The whole schema of a unit with 64 routed channels on eight streams is far below this.
const maxReply = 4 << 20

var client = &http.Client{
	Timeout: 5 * time.Second,
	// A converter has no reason to send RMEdiy to another address.
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}

func call(ctx context.Context, host string, body tree) (tree, error) {
	sent, err := json.Marshal(body)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, "http://"+host+"/api/v2/self", bytes.NewReader(sent))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	got, err := io.ReadAll(io.LimitReader(res.Body, maxReply+1))
	if err != nil {
		return nil, err
	}
	if len(got) > maxReply {
		return nil, errors.New("the answer is too long")
	}
	if res.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("it answered %s", res.Status)
	}
	var out tree
	if err := json.Unmarshal(got, &out); err != nil {
		return nil, errors.New("it did not answer with JSON, so it may be another kind of device")
	}
	return out, nil
}

// schemaOf asks which values a unit has. The answer has null in the place of each one, so it
// is also the question for all of them.
func schemaOf(ctx context.Context, host string) (tree, error) {
	got, err := call(ctx, host, tree{"osc": tree{"schema": nil}})
	if err != nil {
		return nil, err
	}
	schema, ok := at(got, "osc", "schema").(tree)
	if !ok || schema["device"] == nil {
		return nil, errors.New("it does not describe itself as an RME device")
	}
	delete(schema, "osc")
	return schema, nil
}

func at(v interface{}, path ...string) interface{} {
	for _, key := range path {
		next, ok := v.(tree)
		if !ok {
			return nil
		}
		v = next[key]
	}
	return v
}

// nested puts a value at the end of a path of objects.
func nested(path []string, value interface{}) tree {
	out := tree{path[len(path)-1]: value}
	for i := len(path) - 2; i >= 0; i-- {
		out = tree{path[i]: out}
	}
	return out
}

func merge(into, from tree) {
	for key, value := range from {
		if deeper, ok := value.(tree); ok {
			if had, ok := into[key].(tree); ok {
				merge(had, deeper)
				continue
			}
		}
		into[key] = value
	}
}
