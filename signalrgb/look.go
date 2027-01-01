package signalrgb

import (
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

// Setting is one of our effect's own settings, as SignalRGB lists them.
type Setting struct {
	Property string   `json:"property"`
	Label    string   `json:"label"`
	Type     string   `json:"type"`
	Value    string   `json:"value"`
	Values   []string `json:"values,omitempty"`
	Min      float64  `json:"min"`
	Max      float64  `json:"max"`
}

var settingRE = regexp.MustCompile(`(?:^|,)(label|max|min|property|type|value|values): ([^,]*)`)

func parseSetting(line string) (s Setting, ok bool) {
	for _, m := range settingRE.FindAllStringSubmatch(line, -1) {
		switch m[1] {
		case "label":
			s.Label = m[2]
		case "property":
			s.Property = m[2]
		case "type":
			s.Type = m[2]
		case "value":
			s.Value = m[2]
		case "values":
			s.Values = slices.DeleteFunc(strings.Split(m[2], "|"), func(v string) bool { return v == "" })
		case "min":
			s.Min, _ = strconv.ParseFloat(m[2], 64)
		case "max":
			s.Max, _ = strconv.ParseFloat(m[2], 64)
		}
	}
	return s, s.Property != "" && s.Type != ""
}

// readLook gets the settings while our effect runs. Where it finds RMEdiy is left out.
func (a *app) readLook(s *State) {
	if s.Effect.ID != ourEffect {
		return
	}
	lines, err := a.tool("read_effectsettings", nil)
	if err != nil {
		return
	}
	for _, line := range lines {
		if one, ok := parseSetting(line); ok && !strings.HasPrefix(one.Property, "rmediy_") {
			s.Look = append(s.Look, one)
		}
	}
}

var hexColour = regexp.MustCompile(`^#[0-9a-fA-F]{6}$`)

// checkLook refuses whatever our effect does not have: SignalRGB gives the settings to
// the effect that is running, and that could be another by now.
func checkLook(has []Setting, want map[string]interface{}) error {
	if len(has) == 0 {
		return errors.New("our effect is not running")
	}
	for property, value := range want {
		i := slices.IndexFunc(has, func(s Setting) bool { return s.Property == property })
		if i < 0 {
			return fmt.Errorf("our effect has no setting %q", property)
		}
		s, ok := has[i], false
		switch v := value.(type) {
		case string:
			ok = s.Type == "color" && hexColour.MatchString(v) || slices.Contains(s.Values, v)
		case float64:
			ok = s.Type == "number" && v >= s.Min && v <= s.Max
		case bool:
			ok = s.Type == "boolean"
		}
		if !ok {
			return fmt.Errorf("%v does not fit %s", value, s.Label)
		}
	}
	return nil
}
