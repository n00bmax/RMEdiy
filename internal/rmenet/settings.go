package rmenet

import (
	"fmt"
	"sort"
	"strconv"
	"strings"
)

// Setting is one value that can be changed from here, with what the manual allows.
type Setting struct {
	Path    string        `json:"path"`
	Name    string        `json:"name"`
	Group   string        `json:"group"`
	Value   interface{}   `json:"value"`
	Kind    string        `json:"kind"` // "switch", "choice", "number" or "text"
	Choices []interface{} `json:"choices,omitempty"`
	Min     float64       `json:"min,omitempty"`
	Max     float64       `json:"max,omitempty"`
	Unit    string        `json:"unit,omitempty"`
	// Confirm is asked before the change.
	Confirm string `json:"confirm,omitempty"`
}

// The settings offered. "*" stands for a channel. Presets, stream formats and routing stay
// in RME's own web remote: a wrong one interrupts every connected stream.
var offered = []struct {
	path string
	Setting
}{
	{"device/identify", Setting{Name: "Identify", Group: "Device", Kind: "switch"}},
	{"device/levelmeters/mode", Setting{Name: "Meters on the unit", Group: "Device", Kind: "choice", Choices: []interface{}{"peak", "rms"}}},
	{"device/dark_mode/display", Setting{Name: "Display off", Group: "Device", Kind: "switch"}},
	{"device/dark_mode/power_led", Setting{Name: "Power light off", Group: "Device", Kind: "switch"}},
	{"clock/source", Setting{Name: "Clock source", Group: "Clock", Kind: "choice", Confirm: "Change the clock source? Audio through this unit can drop out."}},
	{"clock/word_clock_single_speed", Setting{Name: "Word clock out at single speed", Group: "Clock", Kind: "switch"}},
	{"input/analog/*/p48", Setting{Name: "48 V", Group: "Analog inputs", Kind: "switch", Confirm: "Turn 48 V on for this input? It can damage gear that does not expect it."}},
	{"input/analog/*/phase", Setting{Name: "Phase", Group: "Analog inputs", Kind: "switch"}},
	{"input/analog/*/hiz", Setting{Name: "Hi-Z", Group: "Analog inputs", Kind: "switch"}},
	{"input/analog/*/gain_autoset", Setting{Name: "AutoSet", Group: "Analog inputs", Kind: "switch"}},
	{"input/analog/*/reference_level", Setting{Name: "Reference level", Group: "Analog inputs", Kind: "choice", Choices: []interface{}{13.0, 19.0, 24.0}, Unit: "dBu", Confirm: "Change the reference level? The level jumps."}},
	{"input/analog/*/label", Setting{Name: "Name", Group: "Analog inputs", Kind: "text"}},
	{"input/madi/auto_input", Setting{Name: "MADI redundancy", Group: "MADI", Kind: "switch"}},
	{"output/analog/*/mute", Setting{Name: "Mute", Group: "Analog outputs", Kind: "switch"}},
	{"output/analog/*/label", Setting{Name: "Name", Group: "Analog outputs", Kind: "text"}},
	{"output/phones/*/mute", Setting{Name: "Mute", Group: "Phones", Kind: "switch"}},
	{"output/phones/*/gain", Setting{Name: "Volume", Group: "Phones", Kind: "number", Min: -126.5, Max: 0, Unit: "dB"}},
}

// settingsOf lists what this unit really reports of them.
func settingsOf(values tree) []Setting {
	out := []Setting{}
	for _, o := range offered {
		before, after, each := strings.Cut(o.path, "/*/")
		if !each {
			if v := at(values, strings.Split(o.path, "/")...); v != nil {
				s := o.Setting
				s.Path, s.Value = o.path, v
				if o.path == "clock/source" {
					s.Choices = clockSources(values)
				}
				out = append(out, s)
			}
			continue
		}
		channels, _ := at(values, strings.Split(before, "/")...).(tree)
		for _, ch := range numbersOf(channels) {
			if v := at(channels[ch], after); v != nil {
				s := o.Setting
				s.Path, s.Value, s.Name = before+"/"+ch+"/"+after, v, ch+" · "+s.Name
				out = append(out, s)
			}
		}
	}
	return out
}

// clockSources are the names under clock/sources. A stream has its ports one level deeper,
// and what the setting is called then is not in the manual, so those are not offered.
func clockSources(values tree) []interface{} {
	names := []string{}
	sources, _ := at(values, "clock", "sources").(tree)
	for name, v := range sources {
		if at(v, "pri") == nil {
			names = append(names, name)
		}
	}
	sort.Strings(names)
	out := make([]interface{}, len(names))
	for i, name := range names {
		out[i] = name
	}
	return out
}

// numbersOf gives the keys that are numbers, in order.
func numbersOf(t tree) []string {
	keys := []string{}
	for key := range t {
		if _, err := strconv.Atoi(key); err == nil {
			keys = append(keys, key)
		}
	}
	sort.Slice(keys, func(i, j int) bool {
		a, _ := strconv.Atoi(keys[i])
		b, _ := strconv.Atoi(keys[j])
		return a < b
	})
	return keys
}

// check refuses what the manual does not allow, or what this unit has not reported.
func (s Setting) check(value interface{}) error {
	switch s.Kind {
	case "switch":
		if _, ok := value.(bool); ok {
			return nil
		}
		return fmt.Errorf("%s is on or off", s.Name)
	case "text":
		if t, ok := value.(string); ok && len(t) <= 63 {
			return nil
		}
		return fmt.Errorf("%s is a text of at most 63 characters", s.Name)
	case "number":
		if n, ok := value.(float64); ok && n >= s.Min && n <= s.Max {
			return nil
		}
		return fmt.Errorf("%s goes from %g to %g %s", s.Name, s.Min, s.Max, s.Unit)
	}
	for _, c := range s.Choices {
		if c == value {
			return nil
		}
	}
	return fmt.Errorf("%s has no choice %v", s.Name, value)
}
