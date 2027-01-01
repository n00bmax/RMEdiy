package signalrgb

import "golang.org/x/sys/windows/registry"

// userDirectory is the folder SignalRGB's own settings name, or nothing.
func userDirectory() string {
	key, err := registry.OpenKey(registry.CURRENT_USER, `Software\WhirlwindFX\SignalRgb`, registry.QUERY_VALUE)
	if err != nil {
		return ""
	}
	defer key.Close()
	dir, _, err := key.GetStringValue("UserDirectory")
	if err != nil {
		return ""
	}
	return dir
}
