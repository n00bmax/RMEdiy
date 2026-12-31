package rmenet

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/n00bmax/RMEdiy/internal/config"
)

// Values as chapter 150 of the AVB Tool's manual prints them.
const avbTool = `{
 "device":{"entity_name":"Studio","vendor_name":"RME Audio","model_name":"AVB Tool","firmware_version":"fw 2.0.1",
  "identify":false,"psu":{"state":[true,false]},"levelmeters":{"mode":"rms"},"health":{"temperatures":{"core":339.0}},"preset":{"active":0}},
 "clock":{"sampling_rate":44100,"current_sampling_rate":48000,"source":"internal","reference_clock":"madi_coaxial",
  "soundness":{"state":"Warning","cause":"ClockMasterNoSync"},
  "sources":{"internal":{"rate":48000,"sync":true},"madi_coaxial":{"rate":44100,"sync":true},"madi_optical":{"rate":"NoLock","sync":false},
   "avb_stream_1":{"pri":{"rate":48000,"sync":true}},"avb_stream_8":{"pri":{"rate":"NoLock","sync":false}}}},
 "input":{"analog":{"1":{"type":"combo","p48":false,"phase":true,"gain":0,"gain_group":0,"label":"Mic 1"},
   "2":{"type":"combo","p48":true,"phase":false,"gain":12.5,"gain_group":1,"label":"Mic 2"}},
  "madi":{"auto_input":false,"coaxial":{"soundness":{"state":"Good"}},"optical":{"soundness":{"state":"Inactive"}}}},
 "output":{"phones":{"soundness":{"state":"RoutedButIssuesWithInput","cause":"InputNoLock"},"1":{"gain":-126.5,"mute":false}}},
 "routing":{"madi_coaxial":{"1":["analog",1],"2":["analog",2],"3":["unrouted",1],"10":["avb1",1]}}}`

func blank(v interface{}) interface{} {
	t, ok := v.(tree)
	if !ok {
		return nil
	}
	out := tree{}
	for k, one := range t {
		out[k] = blank(one)
	}
	return out
}

// fill answers a question, as the unit does: null is a question and anything else a change.
func fill(asked, have interface{}) interface{} {
	t, ok := asked.(tree)
	if !ok {
		if asked == nil {
			return have
		}
		return asked
	}
	out := tree{}
	for k, one := range t {
		out[k] = fill(one, at(have, k))
	}
	return out
}

func fakeUnit(t *testing.T, sent *[]string) *Unit {
	t.Helper()
	var values tree
	if err := json.Unmarshal([]byte(avbTool), &values); err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		*sent = append(*sent, string(raw))
		if r.Method != http.MethodPost || r.URL.Path != "/api/v2/self" {
			http.NotFound(w, r)
			return
		}
		var asked tree
		_ = json.Unmarshal(raw, &asked)
		if asked["osc"] != nil {
			schema := blank(values).(tree)
			schema["osc"] = tree{"version": nil, "schema": []string{}}
			_ = json.NewEncoder(w).Encode(tree{"osc": tree{"schema": schema}})
			return
		}
		_ = json.NewEncoder(w).Encode(fill(asked, values))
	}))
	t.Cleanup(server.Close)
	return &Unit{host: strings.TrimPrefix(server.URL, "http://")}
}

func TestAUnitDescribesItself(t *testing.T) {
	var sent []string
	u := fakeUnit(t, &sent)
	if err := u.poll(context.Background()); err != nil {
		t.Fatal(err)
	}
	info := u.info(time.Now())
	if !info.Online || info.Name != "AVB Tool" {
		t.Fatalf("got %+v", info)
	}
	facts := map[string]string{}
	for _, f := range info.Report.Facts {
		facts[f.Name] = f.Value + "|" + f.State
	}
	for name, want := range map[string]string{
		"firmware": "2.0.1|", "clock": "MADI coaxial, 48 kHz|", "clock setting": "Internal|",
		"clock state": "warning, clock master no sync|bad", "MADI coaxial": "locked and synced, 44.1 kHz|good",
		"MADI optical": "no lock|", "AVB stream 1": "locked and synced, 48 kHz|good", "temperature": "66 °C|",
		"preset": "changed since it was loaded|", "Phones output": "routed but issues with input, input no lock|bad",
	} {
		if facts[name] != want {
			t.Errorf("%s: got %q, want %q", name, facts[name], want)
		}
	}
	if _, listed := facts["AVB stream 8"]; listed {
		t.Error("a stream that carries nothing is listed")
	}
	if got := info.Report.Routing; len(got) != 2 || got[0].Name != "MADI coaxial 1-2" || got[0].Value != "Analog 1-2" || got[1].Value != "AVB 1 1" {
		t.Errorf("routing: %+v", got)
	}
	if rows := info.Report.Table.Rows; len(rows) != 2 || rows[1][1] != "Mic 2" || rows[1][2] != "12.5 dB" {
		t.Errorf("inputs: %+v", rows)
	}
}

func TestReadingNeverChangesAUnit(t *testing.T) {
	var sent []string
	u := fakeUnit(t, &sent)
	for i := 0; i < 2; i++ {
		if err := u.poll(context.Background()); err != nil {
			t.Fatal(err)
		}
	}
	for _, body := range sent {
		var asked tree
		_ = json.Unmarshal([]byte(body), &asked)
		if !same(asked, blank(asked)) {
			t.Errorf("a poll sent a value: %s", body)
		}
	}
}

func TestOnlyReportedSettingsAreSet(t *testing.T) {
	var sent []string
	u := fakeUnit(t, &sent)
	ctx := context.Background()
	if err := u.poll(ctx); err != nil {
		t.Fatal(err)
	}
	before := len(sent)
	for _, bad := range []struct {
		path  string
		value interface{}
	}{
		{"input/analog/3/p48", true}, {"input/analog/1/p48", "yes"}, {"output/phones/1/gain", 3.0},
		{"clock/source", "avb_stream_1"}, {"device/preset/recall", 5.0}, {"device/entity_name", "x"},
	} {
		if err := u.Set(ctx, bad.path, bad.value); err == nil {
			t.Errorf("%s = %v was accepted", bad.path, bad.value)
		}
	}
	if len(sent) != before {
		t.Fatalf("a refused setting was sent: %v", sent[before:])
	}
	if err := u.Set(ctx, "input/analog/1/phase", false); err != nil {
		t.Fatal(err)
	}
	if got := sent[len(sent)-1]; got != `{"input":{"analog":{"1":{"phase":false}}}}` {
		t.Errorf("sent %s", got)
	}
	if at(u.values, "input", "analog", "1", "phase") != false || at(u.values, "input", "analog", "1", "label") != "Mic 1" {
		t.Error("the change did not reach the kept values, or removed others")
	}
}

func TestASilentUnitIsNotOnline(t *testing.T) {
	u := &Unit{host: "127.0.0.1:1"}
	if u.poll(context.Background()) == nil {
		t.Fatal("nothing listens there")
	}
	if i := u.info(time.Now()); i.Online || i.Trouble == "" || i.Report != nil {
		t.Errorf("got %+v", i)
	}
	if u.Set(context.Background(), "device/identify", true) == nil {
		t.Error("a unit that never answered took a setting")
	}
}

func TestAddresses(t *testing.T) {
	for text, want := range map[string]string{"avbtool.local": "avbtool.local", " http://172.20.0.1/ ": "172.20.0.1", "unit:8080": "unit:8080"} {
		if got, err := config.DeviceAddress(text); err != nil || got != want {
			t.Errorf("%q: %q, %v", text, got, err)
		}
	}
	for _, text := range []string{"", "a b", "host/path", "user@host", "https://host", "0.0.0.0", "host?x=1", "host#x"} {
		if got, err := config.DeviceAddress(text); err == nil {
			t.Errorf("%q was accepted as %q", text, got)
		}
	}
}
