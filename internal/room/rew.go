// Package room corrects a room with Room EQ Wizard: routing, measurement and filters.
package room

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/julienschmidt/httprouter"
	"github.com/n00bmax/RMEdiy/internal/auth"
	"github.com/n00bmax/RMEdiy/internal/httpjson"
)

// Room EQ Wizard has a web API of its own, on by request and only on the
// machine REW runs on. RMEdiy reads measurements from it and has it work out
// the filters. Starting a sweep over the API needs REW Pro, so Measure is
// pressed in REW.

// rewBase is where REW listens. REW accepts no other address, so this is not a
// setting; tests point it at a stand-in.
var rewBase = "http://127.0.0.1:4735"

var rewClient = &http.Client{Transport: &http.Transport{
	DialContext: (&net.Dialer{Timeout: time.Second}).DialContext,
}}

var errREWOffline = errors.New("REW does not answer. Start REW 5.40 or later on the computer RMEdiy runs on, and start its API in Preferences, API")

var rewID = regexp.MustCompile(`^[0-9a-fA-F-]{36}$`)

func rewCall(ctx context.Context, method, path string, body, out interface{}) error {
	var send io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			return err
		}
		send = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, method, rewBase+path, send)
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := rewClient.Do(req)
	if err != nil {
		var dial *net.OpError
		if errors.As(err, &dial) && dial.Op == "dial" {
			return errREWOffline
		}
		return fmt.Errorf("REW: %w", err)
	}
	defer res.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(res.Body, 16<<20))
	if err != nil {
		return fmt.Errorf("REW: %w", err)
	}
	if res.StatusCode >= 300 {
		var said struct {
			Message string `json:"message"`
		}
		if json.Unmarshal(raw, &said) != nil || said.Message == "" {
			said.Message = strings.TrimSpace(string(raw))
		}
		return fmt.Errorf("REW answered %d: %.300s", res.StatusCode, said.Message)
	}
	if out == nil {
		return nil
	}
	if err := json.Unmarshal(raw, out); err != nil {
		return fmt.Errorf("REW sent an answer RMEdiy cannot read: %w", err)
	}
	return nil
}

type rewMeasurement struct {
	Index     int     `json:"index"`
	UUID      string  `json:"uuid"`
	Title     string  `json:"title"`
	Date      string  `json:"date"`
	StartFreq float64 `json:"startFreq"`
	EndFreq   float64 `json:"endFreq"`
	// Not in every measurement, such as one that was imported.
	Rate   float64  `json:"sampleRate,omitempty"`
	SNR    *float64 `json:"signalToNoisedB,omitempty"`
	Timing string   `json:"timingReference,omitempty"`
	Notes  string   `json:"notes,omitempty"`
	Cal    string   `json:"micCalPath,omitempty"`
}

func rewMeasurements(ctx context.Context) ([]rewMeasurement, error) {
	var byIndex map[string]rewMeasurement
	if err := rewCall(ctx, http.MethodGet, "/measurements", nil, &byIndex); err != nil {
		return nil, err
	}
	list := make([]rewMeasurement, 0, len(byIndex))
	for key, m := range byIndex {
		m.Index, _ = strconv.Atoi(key)
		if m.Cal != "" {
			m.Cal = calName(m.Cal)
		}
		list = append(list, m)
	}
	sort.Slice(list, func(i, j int) bool { return list[i].Index < list[j].Index })
	return list, nil
}

// rewInput names the input REW measures with and its calibration file, both as
// REW reports them.
func rewInput(ctx context.Context) (input, cal string) {
	type calData struct {
		Path string `json:"calFilePath"`
	}
	var c struct {
		Selection string             `json:"currentInputSelection"`
		Separate  bool               `json:"separateCalFileForEachInput"`
		All       calData            `json:"calDataAllInputs"`
		Per       map[string]calData `json:"perInputCalData"`
	}
	if rewCall(ctx, http.MethodGet, "/audio/input-cal", nil, &c) != nil {
		return "", ""
	}
	if c.Separate {
		return c.Selection, c.Per[c.Selection].Path
	}
	return c.Selection, c.All.Path
}

type rewCurve struct {
	Start float64   `json:"start"`
	PPO   int       `json:"ppo"`
	DB    []float64 `json:"db"`
}

// rewResponse reads one curve. REW packs the levels as big-endian 32 bit
// floats in Base64, at start*2^(i/ppo) Hz.
func rewResponse(ctx context.Context, path string) (*rewCurve, error) {
	var got struct {
		Start     float64 `json:"startFreq"`
		PPO       int     `json:"ppo"`
		Magnitude string  `json:"magnitude"`
	}
	if err := rewCall(ctx, http.MethodGet, path, nil, &got); err != nil {
		return nil, err
	}
	raw, err := base64.StdEncoding.DecodeString(got.Magnitude)
	if err != nil || len(raw)%4 != 0 || got.PPO <= 0 || got.Start <= 0 {
		return nil, errors.New("REW sent a curve RMEdiy cannot read")
	}
	curve := &rewCurve{Start: got.Start, PPO: got.PPO, DB: make([]float64, len(raw)/4)}
	for i := range curve.DB {
		v := float64(math.Float32frombits(binary.BigEndian.Uint32(raw[4*i:])))
		if math.IsNaN(v) || math.IsInf(v, 0) {
			return nil, errors.New("REW sent a curve with gaps in it")
		}
		curve.DB[i] = math.Round(v*100) / 100
	}
	return curve, nil
}

type rewFilter struct {
	Index   int     `json:"index"`
	Type    string  `json:"type"`
	Enabled bool    `json:"enabled"`
	Auto    bool    `json:"isAuto"`
	Freq    float64 `json:"frequency,omitempty"`
	Gain    float64 `json:"gaindB,omitempty"`
	Q       float64 `json:"q,omitempty"`
}

var rewJobID = regexp.MustCompile(`ID \d+`)

// rewEQCommand runs an EQ command and waits for it. REW answers at once and
// reports the end under the job's number.
func rewEQCommand(ctx context.Context, id, command string) error {
	var started struct {
		Message string `json:"message"`
	}
	if err := rewCall(ctx, http.MethodPost, "/measurements/"+id+"/eq/command",
		map[string]string{"command": command}, &started); err != nil {
		return err
	}
	job := rewJobID.FindString(started.Message)
	if job == "" || !strings.Contains(started.Message, "in progress") {
		return nil // REW was set to answer only when done
	}
	for {
		var result struct {
			Name    string `json:"processName"`
			Message string `json:"message"`
		}
		if err := rewCall(ctx, http.MethodGet, "/measurements/process-result", nil, &result); err != nil {
			return err
		}
		if strings.HasSuffix(result.Name, job) {
			if strings.HasPrefix(result.Message, "Completed") {
				return nil
			}
			return fmt.Errorf("REW could not finish %q: %s", command, result.Message)
		}
		select {
		case <-ctx.Done():
			return fmt.Errorf("REW did not finish %q in time", command)
		case <-time.After(100 * time.Millisecond):
		}
	}
}

type rewCorrection struct {
	From  int `json:"from"`
	To    int `json:"to"`
	Boost int `json:"boost"`
	// Target is "" for the one set in REW, "flat", or "rise" for bass that
	// rises by Rise dB an octave below RiseBelow Hz.
	Target    string  `json:"target"`
	Rise      float64 `json:"rise"`
	RiseBelow int     `json:"rise_below"`
	Smoothing string  `json:"smoothing"`
}

func (c rewCorrection) check() error {
	if c.From < 20 || c.To > 20000 || c.From >= c.To {
		return errors.New("the range must lie between 20 and 20000 Hz, lowest first")
	}
	if c.Boost < 0 || c.Boost > 12 {
		return errors.New("the boost limit must be between 0 and 12 dB")
	}
	switch c.Target {
	case "", "flat":
	case "rise":
		if !(c.Rise > 0 && c.Rise <= 6) || c.RiseBelow < 40 || c.RiseBelow > 1000 {
			return errors.New("the bass rise must be up to 6 dB an octave, below 40 to 1000 Hz")
		}
	default:
		return errors.New("no such target")
	}
	_, err := rewCurvePath("measured", c.Smoothing)
	return err
}

// rewMu keeps two calculations from changing REW's shared settings under each
// other.
var rewMu sync.Mutex

// rewMatch has REW work out filters for one measurement. Its Configurable PEQ
// starts out with TotalMix's limits: 9 bands, 20 Hz to 20 kHz, 20 dB, Q 0.4 to
// 9.9.
func rewMatch(ctx context.Context, id string, c rewCorrection) (map[string]interface{}, error) {
	rewMu.Lock()
	defer rewMu.Unlock()
	at := "/measurements/" + id
	if err := rewCall(ctx, http.MethodPost, at+"/equaliser",
		map[string]string{"manufacturer": "Generic", "model": "Configurable PEQ"}, nil); err != nil {
		return nil, err
	}
	var filters []rewFilter
	if err := rewCall(ctx, http.MethodGet, at+"/filters", nil, &filters); err != nil {
		return nil, err
	}
	// Filters from an earlier run would be kept and built on.
	for i := range filters {
		filters[i] = rewFilter{Index: filters[i].Index, Type: "None", Enabled: true, Auto: true}
	}
	if err := rewCall(ctx, http.MethodPost, at+"/filters", map[string]interface{}{"filters": filters}, nil); err != nil {
		return nil, err
	}

	if err := c.setRoomCurve(ctx, at); err != nil {
		return nil, err
	}

	// The match settings belong to REW as a whole, so they are put back.
	var before json.RawMessage
	if err := rewCall(ctx, http.MethodGet, "/eq/match-target-settings", nil, &before); err != nil {
		return nil, err
	}
	defer func() {
		restore, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = rewCall(restore, http.MethodPost, "/eq/match-target-settings", before, nil)
	}()
	if err := rewCall(ctx, http.MethodPut, "/eq/match-target-settings", map[string]int{
		"startFrequency": c.From, "endFrequency": c.To, "individualMaxBoostdB": c.Boost, "overallMaxBoostdB": c.Boost,
	}, nil); err != nil {
		return nil, err
	}
	for _, command := range []string{"Calculate target level", "Match target"} {
		if err := rewEQCommand(ctx, id, command); err != nil {
			return nil, err
		}
	}

	filters = nil
	if err := rewCall(ctx, http.MethodGet, at+"/filters", nil, &filters); err != nil {
		return nil, err
	}
	used := []rewFilter{}
	for _, f := range filters {
		if f.Enabled && f.Type != "None" && f.Type != "" {
			used = append(used, f)
		}
	}
	out := map[string]interface{}{"filters": used}
	for _, kind := range []string{"measured", "predicted", "target"} {
		path, err := rewCurvePath(kind, c.Smoothing)
		if err != nil {
			return nil, err
		}
		curve, err := rewResponse(ctx, at+path)
		if err != nil {
			return nil, err
		}
		out[kind] = curve
	}
	return out, nil
}

func writeREWError(w http.ResponseWriter, err error) {
	status := http.StatusBadGateway
	if errors.Is(err, errREWOffline) {
		status = http.StatusServiceUnavailable
	}
	httpjson.Error(w, status, err.Error())
}

// APIREW says whether REW can be reached and what it has measured.
func APIREW(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	var version struct {
		Message string `json:"message"`
	}
	if err := rewCall(ctx, http.MethodGet, "/version", nil, &version); err != nil {
		httpjson.Write(w, http.StatusOK, map[string]interface{}{"available": false, "reason": err.Error()})
		return
	}
	measurements, err := rewMeasurements(ctx)
	if err != nil {
		writeREWError(w, err)
		return
	}
	input, cal := rewInput(ctx)
	if cal != "" {
		cal = calName(cal)
	}
	var sim struct {
		Sources []string `json:"sources"`
	}
	_ = rewCall(ctx, http.MethodGet, "/roomsim/sources", nil, &sim)
	rewSessionMu.Lock()
	prepared, speaker := rewSessionNow != nil, ""
	if prepared {
		speaker = rewSessionNow.Enable
	}
	rewSessionMu.Unlock()
	httpjson.Write(w, http.StatusOK, map[string]interface{}{
		"available": true, "prepared": prepared, "prepared_for": speaker, "version": version.Message, "measurements": measurements,
		"input": input, "calibration": cal, "room_sources": sim.Sources,
	})
}

// APIREWCurve returns one measurement's response, target or prediction.
func APIREWCurve(w http.ResponseWriter, r *http.Request, p httprouter.Params) {
	path, err := rewCurvePath(p.ByName("kind"), r.URL.Query().Get("smoothing"))
	if err != nil || !rewID.MatchString(p.ByName("id")) {
		httpjson.Error(w, http.StatusNotFound, "no such curve")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()
	curve, err := rewResponse(ctx, "/measurements/"+p.ByName("id")+path)
	if err != nil {
		writeREWError(w, err)
		return
	}
	httpjson.Write(w, http.StatusOK, curve)
}

// APIREWRoom returns what REW's room simulator calculates at the listening
// position, for one of its speakers or for all of them together.
func APIREWRoom(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	path := "/roomsim/frequency-response"
	if source := r.URL.Query().Get("source"); source != "" {
		path = "/roomsim/" + url.PathEscape(source) + "/frequency-response"
	}
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()
	curve, err := rewResponse(ctx, path+"?micposition=Main")
	if err != nil {
		writeREWError(w, err)
		return
	}
	httpjson.Write(w, http.StatusOK, curve)
}

// APIREWCorrect has REW calculate filters. Nothing is written to a device.
func APIREWCorrect(w http.ResponseWriter, r *http.Request, p httprouter.Params) {
	if !auth.RequireAPIKey(w, r) {
		return
	}
	if !rewID.MatchString(p.ByName("id")) {
		httpjson.Error(w, http.StatusNotFound, "no such measurement")
		return
	}
	var c rewCorrection
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10)).Decode(&c); err != nil {
		httpjson.Error(w, http.StatusBadRequest, "invalid JSON request")
		return
	}
	if err := c.check(); err != nil {
		httpjson.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), time.Minute)
	defer cancel()
	out, err := rewMatch(ctx, p.ByName("id"), c)
	if err != nil {
		writeREWError(w, err)
		return
	}
	httpjson.Write(w, http.StatusOK, out)
}
