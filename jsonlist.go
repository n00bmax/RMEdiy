package main

import (
	"encoding/json"
	"fmt"
	"os"
)

// Small lists the user made, each in a file of its own beside the state file.

// readJSONList reports a file it cannot read rather than returning nothing:
// treating it as empty would let the next save overwrite somebody's work.
func readJSONList[T any](path string) ([]T, error) {
	data, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var list []T
	if err := json.Unmarshal(data, &list); err != nil {
		return nil, fmt.Errorf("%s is not readable: %w", path, err)
	}
	return list, nil
}

func writeJSONList[T any](path string, list []T) error {
	data, err := json.Marshal(list)
	if err != nil {
		return err
	}
	temp := path + ".tmp"
	if err := os.WriteFile(temp, data, 0o644); err != nil {
		return err
	}
	return os.Rename(temp, path)
}
