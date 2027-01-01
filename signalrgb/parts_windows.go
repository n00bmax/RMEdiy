package signalrgb

import (
	"encoding/json"
	"strings"

	"golang.org/x/sys/windows/registry"
)

const settingsKey = `Software\WhirlwindFX\SignalRgb`

// readSaved reads the places in a layout and the parts of every controller.
func readSaved(layout string) saved {
	out := saved{places: map[string]savedPlace{}, parts: map[string][]savedPart{}}
	if layout == "" || strings.Contains(layout, `\`) {
		return out
	}
	eachValue(settingsKey+`\layouts\`+layout, func(k registry.Key, name string) {
		if raw, _, err := k.GetBinaryValue(name); err == nil {
			if p, ok := parsePlace(raw); ok {
				out.places[name] = p
			}
		}
	})
	devices, err := registry.OpenKey(registry.CURRENT_USER, settingsKey+`\devices`, registry.ENUMERATE_SUB_KEYS)
	if err != nil {
		return out
	}
	defer devices.Close()
	ids, _ := devices.ReadSubKeyNames(-1)
	for _, id := range ids {
		eachValue(settingsKey+`\devices\`+id, func(k registry.Key, name string) {
			text, _, err := k.GetStringValue(name)
			var parts []savedPart
			if err != nil || !strings.HasPrefix(text, "[{") || json.Unmarshal([]byte(text), &parts) != nil {
				return
			}
			for _, p := range parts {
				if p.ID != "" {
					out.parts[id] = append(out.parts[id], p)
				}
			}
		})
	}
	return out
}

func eachValue(path string, do func(k registry.Key, name string)) {
	k, err := registry.OpenKey(registry.CURRENT_USER, path, registry.QUERY_VALUE)
	if err != nil {
		return
	}
	defer k.Close()
	names, _ := k.ReadValueNames(-1)
	for _, name := range names {
		do(k, name)
	}
}
