package httpjson

import (
	"encoding/json"
	"fmt"
	"github.com/n00bmax/RMEdiy/internal/osc"
	"net/http"
	"strconv"
	"strings"
	"time"
)

// timeOrNil leaves out a time that has not happened yet. As a date it reads
// as the year 1.
func TimeOrNil(at time.Time) interface{} {
	if at.IsZero() {
		return nil
	}
	return at
}

func Number(r *http.Request, field string) (float64, error) {
	var raw interface{}
	if err := json.NewDecoder(r.Body).Decode(&raw); err != nil {
		return 0, fmt.Errorf("invalid JSON request")
	}
	return AsNumber(raw, field)
}

func Bool(r *http.Request, field string) (bool, error) {
	var raw interface{}
	if err := json.NewDecoder(r.Body).Decode(&raw); err != nil {
		return false, fmt.Errorf("invalid JSON request")
	}
	return valueAsBool(raw, field)
}

func AsNumber(raw interface{}, field string) (float64, error) {
	switch v := raw.(type) {
	case float64:
		return v, nil
	case string:
		number, err := strconv.ParseFloat(strings.TrimSpace(v), 64)
		if err == nil && !osc.Finite(number) {
			err = fmt.Errorf("%q is not a number", v)
		}
		return number, err
	case map[string]interface{}:
		if value, ok := v[field]; ok {
			return AsNumber(value, field)
		}
		if value, ok := v["value"]; ok {
			return AsNumber(value, field)
		}
	}
	return 0, fmt.Errorf("missing numeric field %q", field)
}

func valueAsBool(raw interface{}, field string) (bool, error) {
	switch v := raw.(type) {
	case bool:
		return v, nil
	case float64:
		return v != 0, nil
	case string:
		switch strings.ToUpper(strings.TrimSpace(v)) {
		case "ON", "TRUE", "1", "YES":
			return true, nil
		case "OFF", "FALSE", "0", "NO":
			return false, nil
		}
	case map[string]interface{}:
		if value, ok := v[field]; ok {
			return valueAsBool(value, field)
		}
		if value, ok := v["value"]; ok {
			return valueAsBool(value, field)
		}
	}
	return false, fmt.Errorf("missing boolean field %q", field)
}

// maxBody is the largest request any handler reads: a batch of writes.
const MaxBody = 2 << 20
