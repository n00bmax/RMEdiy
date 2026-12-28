package main

import (
	"context"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"io"
	"math"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/julienschmidt/httprouter"
)

const rewTestID = "8796faed-1003-48d1-ae32-778338974c06"

// standInREW answers as REW 5.40 beta 157 did: work is accepted, then reported
// under its number.
func standInREW(t *testing.T, outcome string) (calls *[]string, puts *[]string) {
	t.Helper()
	calls, puts = &[]string{}, &[]string{}
	raw := make([]byte, 8)
	binary.BigEndian.PutUint32(raw, math.Float32bits(75.5))
	binary.BigEndian.PutUint32(raw[4:], math.Float32bits(-3))
	curve := map[string]interface{}{"startFreq": 15.0, "ppo": 48, "magnitude": base64.StdEncoding.EncodeToString(raw)}
	job, polls := "", 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		*calls = append(*calls, r.Method+" "+r.URL.Path)
		reply := func(v interface{}) { _ = json.NewEncoder(w).Encode(v) }
		switch {
		case strings.HasSuffix(r.URL.Path, "/eq/command"):
			job, polls = "Match target ID 3", 0
			if strings.Contains(string(body), "level") {
				job = "Calculate target level ID 2"
			}
			w.WriteHeader(http.StatusAccepted)
			reply(map[string]string{"message": job + " in progress"})
		case r.URL.Path == "/measurements/process-result":
			// The first answer is still the job before this one.
			if polls++; polls == 1 {
				reply(map[string]string{"processName": "Something ID 1", "message": "Completed"})
				return
			}
			reply(map[string]string{"processName": job, "message": outcome})
		case r.URL.Path == "/eq/match-target-settings":
			if r.Method != http.MethodGet {
				*puts = append(*puts, r.Method+string(body))
			}
			reply(map[string]int{"startFrequency": 10})
		case strings.HasSuffix(r.URL.Path, "/filters"):
			reply([]map[string]interface{}{
				{"index": 1, "type": "PK", "enabled": true, "frequency": 42, "gaindB": -6, "q": 6.8},
				{"index": 2, "type": "None", "enabled": true},
			})
		case strings.HasSuffix(r.URL.Path, "-response"):
			reply(curve)
		default:
			reply(map[string]string{"message": "ok"})
		}
	}))
	old := rewBase
	rewBase = server.URL
	t.Cleanup(func() { rewBase = old; server.Close() })
	return calls, puts
}

func TestREWCorrectionWaitsAndPutsSettingsBack(t *testing.T) {
	_, puts := standInREW(t, "Completed")
	out, err := rewMatch(t.Context(), rewTestID, rewCorrection{From: 30, To: 300, Boost: 3})
	if err != nil {
		t.Fatal(err)
	}
	filters := out["filters"].([]rewFilter)
	if len(filters) != 1 || filters[0].Freq != 42 || filters[0].Gain != -6 {
		t.Errorf("filters = %+v, want the one that is in use", filters)
	}
	if got := out["measured"].(*rewCurve); got.DB[0] != 75.5 || got.DB[1] != -3 {
		t.Errorf("curve = %v", got.DB)
	}
	if len(*puts) != 2 || (*puts)[1] != `POST{"startFrequency":10}` {
		t.Errorf("REW's own match settings were not put back: %v", *puts)
	}
}

func TestREWFailureIsReported(t *testing.T) {
	_, puts := standInREW(t, "Failed: no data in range")
	_, err := rewMatch(t.Context(), rewTestID, rewCorrection{From: 30, To: 300, Boost: 3})
	if err == nil || !strings.Contains(err.Error(), "no data in range") {
		t.Errorf("err = %v, want REW's reason", err)
	}
	if len(*puts) != 2 {
		t.Errorf("settings must go back after a failure too: %v", *puts)
	}
}

func TestREWOfflineSaysWhatToDo(t *testing.T) {
	old := rewBase
	rewBase = "http://127.0.0.1:1"
	defer func() { rewBase = old }()
	w := httptest.NewRecorder()
	APIREW(w, httptest.NewRequest(http.MethodGet, "/api/rew", nil), nil)
	if !strings.Contains(w.Body.String(), `"available":false`) || !strings.Contains(w.Body.String(), "Preferences, API") {
		t.Errorf("body = %s", w.Body.String())
	}
}

func TestREWOnlyTakesItsOwnIDs(t *testing.T) {
	calls, _ := standInREW(t, "Completed")
	w := httptest.NewRecorder()
	APIREWCurve(w, httptest.NewRequest(http.MethodGet, "/", nil),
		httprouter.Params{{Key: "id", Value: "../application"}, {Key: "kind", Value: "measured"}})
	if w.Code != http.StatusNotFound || len(*calls) != 0 {
		t.Errorf("code %d, calls %v: a path must not reach REW", w.Code, *calls)
	}
	for _, c := range []rewCorrection{{From: 10, To: 300}, {From: 300, To: 30}, {From: 30, To: 300, Boost: 20}} {
		if c.check() == nil {
			t.Errorf("%+v was accepted", c)
		}
	}
}

func TestREWTargetCurveIsConfirmed(t *testing.T) {
	calls, _ := standInREW(t, "Completed")
	c := rewCorrection{From: 30, To: 300, Boost: 3, Target: "rise", Rise: 1.5, RiseBelow: 200}
	if err := c.check(); err != nil {
		t.Fatal(err)
	}
	// The stand-in answers yes and changes nothing, which must not pass.
	if _, err := rewMatch(context.Background(), "abc", c); err == nil || !strings.Contains(err.Error(), "target curve") {
		t.Fatalf("a target REW did not take was accepted: %v", err)
	}
	if len(*calls) == 0 {
		t.Fatal("REW was not asked")
	}
	for _, bad := range []rewCorrection{
		{From: 30, To: 300, Target: "rise", Rise: 9, RiseBelow: 200},
		{From: 30, To: 300, Target: "house"},
		{From: 30, To: 300, Smoothing: "1/5"},
	} {
		if bad.check() == nil {
			t.Errorf("accepted %+v", bad)
		}
	}
}

func TestREWStatusLeavesOutWhatIsRefused(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/audio/driver":
			_, _ = w.Write([]byte(`{"driver":"ASIO"}`))
		case "/measure/sweep/repetitions":
			_, _ = w.Write([]byte(`2`))
		default:
			http.Error(w, "no", http.StatusBadRequest)
		}
	}))
	old := rewBase
	rewBase = server.URL
	t.Cleanup(func() { rewBase = old; server.Close() })
	rec := httptest.NewRecorder()
	APIREWStatus(rec, httptest.NewRequest(http.MethodGet, "/api/rew/status", nil), nil)
	var got map[string]interface{}
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 || got["driver"] != "ASIO" || got["repetitions"] != 2.0 {
		t.Fatalf("got %v", got)
	}
}

func TestCalibrationPathIsNotPublished(t *testing.T) {
	for _, path := range []string{`C:\Users\someone\Downloads\7001234_90deg.txt`, "/home/someone/7001234_90deg.txt"} {
		if got := calName(path); got != "7001234_90deg.txt" {
			t.Errorf("%s became %s", path, got)
		}
	}
}
