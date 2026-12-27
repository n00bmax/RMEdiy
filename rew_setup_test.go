package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func calFolder(t *testing.T, files map[string]string) string {
	t.Helper()
	dir := t.TempDir()
	for name, text := range files {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	old := calFolders
	calFolders = func() []string { return []string{dir} }
	t.Cleanup(func() { calFolders = old })
	return dir
}

const umikCal = "\"Sens Factor =0.053dB, SERNO: 1234567\"\n10.054\t-4.0007\n"

func TestOnlyCalibrationFilesAreOffered(t *testing.T) {
	calFolder(t, map[string]string{
		"1234567.txt": umikCal, "1234567 (1).txt": umikCal, "1234567_90deg.txt": umikCal,
		"7654321.txt": "an invoice", "notes.txt": umikCal,
	})
	if got := micCalFiles(); len(got) != 3 || got["7654321.txt"] != "" || got["notes.txt"] != "" {
		t.Errorf("found %v", got)
	}
}

func TestREWSetupIsConfirmed(t *testing.T) {
	dir := calFolder(t, map[string]string{"1234567.txt": umikCal})
	state := map[string]string{"/audio/java/input-device": "Default Device", "/audio/java/output-device": "Default Device"}
	driver, cal, takesCal, posts := "Java", "", true, []string{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Device string `json:"device"`
			Cal    struct {
				Path string `json:"calFilePath"`
			} `json:"calDataAllInputs"`
		}
		if r.Method != http.MethodGet {
			posts = append(posts, r.URL.Path)
			_ = json.NewDecoder(r.Body).Decode(&body)
			if body.Device != "" {
				state[r.URL.Path] = body.Device
			}
			if body.Cal.Path != "" && takesCal {
				cal = body.Cal.Path
			}
		}
		out := map[string]interface{}{"device": state[r.URL.Path], "channel": "L+R", "driver": driver}
		if r.URL.Path == "/audio/input-cal" {
			out = map[string]interface{}{"calDataAllInputs": map[string]string{"calFilePath": cal}}
		}
		_ = json.NewEncoder(w).Encode(out)
	}))
	old, settle := rewBase, rewSettle
	rewBase, rewSettle = server.URL, 0
	t.Cleanup(func() { rewBase, rewSettle = old, settle; server.Close() })

	want := rewAudio{Input: "Umik-1", Output: "Analog (11+12)", Channel: "L", Cal: "1234567.txt"}
	if err := setREWAudio(t.Context(), want); err != nil {
		t.Fatal(err)
	}
	if cal != filepath.Join(dir, "1234567.txt") || state["/audio/java/output-device"] != "Analog (11+12)" {
		t.Errorf("cal %q, state %v", cal, state)
	}
	if err := setREWAudio(t.Context(), rewAudio{Output: "Default Device"}); err != nil || state["/audio/java/output-device"] != "Primary Sound Driver" {
		t.Errorf("err %v, state %v: REW does not stay on Default Device", err, state)
	}
	cal, takesCal = "", false
	if err := setREWAudio(t.Context(), want); err == nil || !strings.Contains(err.Error(), "calibration") {
		t.Errorf("err = %v: a refused calibration file must be reported", err)
	}
	posts = nil
	if err := setREWAudio(t.Context(), rewAudio{Input: "x", Cal: "../secret.txt"}); err == nil || len(posts) != 0 {
		t.Errorf("err %v, posts %v: an unknown file must change nothing", err, posts)
	}
	driver = "ASIO"
	if err := setREWAudio(t.Context(), want); err == nil || !strings.Contains(err.Error(), "ASIO") {
		t.Errorf("err = %v", err)
	}
}
