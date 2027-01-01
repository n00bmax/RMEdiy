//go:build !windows

package signalrgb

func readSaved(string) saved { return saved{} }
