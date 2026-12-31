package rmenet

import (
	"fmt"
	"sort"
	"strconv"
	"strings"

	"github.com/n00bmax/RMEdiy/internal/converters"
)

// reportOf puts a unit's values into the report every converter has, so the page and MCP
// draw it without knowing the model. What a unit does not send has no line.
func reportOf(v tree) *converters.MADIReport {
	r := &converters.MADIReport{Facts: []converters.MADIReading{}}
	add := func(name, value, state string) {
		if value != "" {
			r.Facts = append(r.Facts, converters.MADIReading{Name: name, Value: value, State: state})
		}
	}
	name := text(at(v, "device", "entity_name"))
	if name == "" {
		name = text(at(v, "device", "device_name"))
	}
	add("name", name, "")
	add("firmware", strings.TrimPrefix(text(at(v, "device", "firmware_version")), "fw "), "")
	rate := at(v, "clock", "current_sampling_rate")
	if rate == nil {
		rate = at(v, "clock", "sampling_rate")
	}
	add("clock", join(source(text(at(v, "clock", "reference_clock"))), hertz(rate)), "")
	add("clock setting", source(text(at(v, "clock", "source"))), "")
	add("clock state", sound(at(v, "clock", "soundness")), tone(at(v, "clock", "soundness")))
	sources, _ := at(v, "clock", "sources").(tree)
	for _, key := range sorted(sources) {
		if key == "internal" {
			continue
		}
		if at(sources[key], "pri") == nil && at(sources[key], "sec") == nil {
			lockFact(add, source(key), sources[key])
			continue
		}
		for port, label := range map[string]string{"pri": "", "sec": ", secondary"} {
			if s := at(sources[key], port); s != nil && at(s, "sync") == true {
				lockFact(add, source(key)+label, s)
			}
		}
	}
	if list, ok := at(v, "device", "psu", "state").([]interface{}); ok {
		on := make([]bool, len(list))
		for i, one := range list {
			on[i] = one == true
		}
		r.Lamps = append(r.Lamps, converters.MADILamps{Name: "power supplies", Tone: "lock", On: on})
	}
	if k, ok := at(v, "device", "health", "temperatures", "core").(float64); ok && k > 200 {
		add("temperature", fmt.Sprintf("%.0f °C", k-273.15), "")
	}
	if n, ok := at(v, "device", "preset", "active").(float64); ok {
		preset := fmt.Sprintf("%.0f", n)
		if n == 0 {
			preset = "changed since it was loaded"
		}
		add("preset", preset, "")
	}
	for _, side := range []string{"input", "output"} {
		for _, port := range []string{"madi", "dante", "phones", "analog"} {
			for _, socket := range []string{"", "coaxial", "optical"} {
				path := []string{side, port}
				if socket != "" {
					path = append(path, socket)
				}
				s := at(v, append(path, "soundness")...)
				// An idle socket is nothing to report.
				if state := text(at(s, "state")); state != "" && state != "Inactive" && state != "Unrouted" {
					add(strings.TrimSpace(source(strings.TrimSuffix(port+"_"+socket, "_"))+" "+side), sound(s), tone(s))
				}
			}
		}
	}
	r.Table = channels(at(v, "input", "analog"))
	r.Routing = routing(at(v, "routing"))
	return r
}

func text(v interface{}) string {
	s, _ := v.(string)
	return s
}

func join(parts ...string) string {
	kept := []string{}
	for _, p := range parts {
		if p != "" {
			kept = append(kept, p)
		}
	}
	return strings.Join(kept, ", ")
}

func hertz(v interface{}) string {
	if n, ok := v.(float64); ok && n > 0 {
		return strconv.FormatFloat(n/1000, 'f', -1, 64) + " kHz"
	}
	return ""
}

// source writes "madi_coaxial" as the other converters' reports do.
func source(key string) string {
	names := map[string]string{"internal": "Internal", "wordclock": "Word clock", "madi": "MADI", "avb": "AVB", "dante": "Dante"}
	words := strings.Split(key, "_")
	for i, w := range words {
		if n := names[w]; n != "" {
			words[i] = n
		} else if i == 0 && len(w) > 3 && strings.HasPrefix(w, "avb") {
			words[i] = "AVB " + w[3:]
		} else if i == 0 && w != "" {
			words[i] = strings.ToUpper(w[:1]) + w[1:]
		}
	}
	return strings.Join(words, " ")
}

// sound writes RME's own word for how well a part works, with its cause.
func sound(v interface{}) string {
	state, cause := text(at(v, "state")), text(at(v, "cause"))
	return join(spaced(state), spaced(cause))
}

func tone(v interface{}) string {
	switch text(at(v, "state")) {
	case "Good":
		return "good"
	case "Warning", "RoutedButIssuesWithInput", "Error", "Caution":
		return "bad"
	}
	return ""
}

// spaced turns "ClockMasterNoSync" into words.
func spaced(s string) string {
	var b strings.Builder
	for i, c := range s {
		if c >= 'A' && c <= 'Z' {
			if i > 0 {
				b.WriteByte(' ')
			}
			c += 'a' - 'A'
		}
		b.WriteRune(c)
	}
	return b.String()
}

func lockFact(add func(name, value, state string), name string, s interface{}) {
	rate := hertz(at(s, "rate"))
	switch {
	case at(s, "sync") == true:
		add(name, join("locked and synced", rate), "good")
	case rate != "":
		add(name, join("locked, NOT synced", rate), "bad")
	default:
		add(name, "no lock", "")
	}
}

func sorted(t tree) []string {
	keys := make([]string, 0, len(t))
	for key := range t {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	return keys
}

func channels(v interface{}) *converters.MADITable {
	inputs, _ := v.(tree)
	numbers := numbersOf(inputs)
	if len(numbers) == 0 {
		return nil
	}
	columns := [][2]string{{"label", "Name"}, {"gain", "Gain"}, {"p48", "48V"}, {"type", "Jack"}, {"trs", "TRS"},
		{"hiz", "Hi Z"}, {"phase", "Phase"}, {"gain_autoset", "AutoSet"}, {"gain_group", "Group"}, {"reference_level", "Level"}}
	table := &converters.MADITable{Columns: []string{"In"}}
	used := []string{}
	for _, c := range columns {
		if at(inputs[numbers[0]], c[0]) != nil {
			table.Columns = append(table.Columns, c[1])
			used = append(used, c[0])
		}
	}
	for _, n := range numbers {
		row := []string{n}
		for _, key := range used {
			row = append(row, cell(key, at(inputs[n], key)))
		}
		table.Rows = append(table.Rows, row)
	}
	return table
}

func cell(key string, v interface{}) string {
	switch v := v.(type) {
	case bool:
		return converters.OnOff(v)
	case float64:
		n := strconv.FormatFloat(v, 'f', -1, 64)
		switch key {
		case "gain":
			return n + " dB"
		case "reference_level":
			return "+" + n + " dBu"
		case "gain_group":
			if v == 0 {
				return "none"
			}
		}
		return n
	case string:
		return v
	}
	return ""
}

// routing lists each output, consecutive channels fed from consecutive ones as one line.
func routing(v interface{}) []converters.MADIReading {
	ports, _ := v.(tree)
	out := []converters.MADIReading{}
	feed := func(port interface{}, n string) (string, int) {
		pair, _ := at(port, n).([]interface{})
		if len(pair) != 2 {
			return "", 0
		}
		ch, _ := pair[1].(float64)
		return text(pair[0]), int(ch)
	}
	span := func(name string, from, to int) string {
		if from == to {
			return fmt.Sprintf("%s %d", source(name), from)
		}
		return fmt.Sprintf("%s %d-%d", source(name), from, to)
	}
	for _, key := range sorted(ports) {
		channels, _ := ports[key].(tree)
		numbers := numbersOf(channels)
		for i := 0; i < len(numbers); {
			from, first := feed(ports[key], numbers[i])
			end := i + 1
			for ; end < len(numbers); end++ {
				if next, ch := feed(ports[key], numbers[end]); next != from || ch != first+end-i {
					break
				}
			}
			if from != "" && from != "unrouted" {
				a, _ := strconv.Atoi(numbers[i])
				b, _ := strconv.Atoi(numbers[end-1])
				out = append(out, converters.MADIReading{Name: span(key, a, b), Value: span(from, first, first+end-i-1)})
			}
			i = end
		}
	}
	return out
}
