package oscmcp

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"strings"
	"testing"
	"time"

	"github.com/n00bmax/RMEdiy/pkg/osc"
)

// desk is a pretended device: it notes what it gets and can send.
type desk struct {
	t     *testing.T
	in    net.PacketConn
	link  *osc.Link
	rules Rules
}

func newDesk(t *testing.T, o osc.LinkOptions, r Rules) *desk {
	t.Helper()
	in, err := net.ListenPacket("udp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	link, err := osc.Open(in.LocalAddr().String(), "127.0.0.1:0", o)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { link.Close(); in.Close() })
	return &desk{t, in, link, r}
}

func (d *desk) says(address string, args ...interface{}) {
	d.t.Helper()
	packet, err := osc.Marshal(address, args...)
	if err != nil {
		d.t.Fatal(err)
	}
	if _, err := d.in.WriteTo(packet, d.link.Addr()); err != nil {
		d.t.Fatal(err)
	}
}

func (d *desk) knows(n int) {
	d.t.Helper()
	for end := time.Now().Add(3 * time.Second); len(d.link.Controls()) != n; time.Sleep(5 * time.Millisecond) {
		if time.Now().After(end) {
			d.t.Fatalf("%d addresses are known, not %d", len(d.link.Controls()), n)
		}
	}
}

// hears is the next message the device got, or "" when none comes.
func (d *desk) hears() string {
	buf := make([]byte, 2048)
	_ = d.in.SetReadDeadline(time.Now().Add(150 * time.Millisecond))
	n, _, err := d.in.ReadFrom(buf)
	if err != nil {
		return ""
	}
	list, _ := osc.ParsePacket(buf[:n])
	return fmt.Sprintf("%s %T %v", list[0].Address, list[0].Args[0], list[0].Args[0])
}

func (d *desk) call(tool, args string) string {
	d.t.Helper()
	raw := Server("test", d.link, d.rules).Handle(context.Background(),
		[]byte(`{"id":1,"method":"tools/call","params":{"name":"`+tool+`","arguments":`+args+`}}`))
	var said struct {
		Result struct{ Content []struct{ Text string } }
		Error  struct{ Message string }
	}
	if err := json.Unmarshal(raw, &said); err != nil {
		d.t.Fatal(err)
	}
	if len(said.Result.Content) == 0 {
		return said.Error.Message
	}
	return said.Result.Content[0].Text
}

func TestFindAndSet(t *testing.T) {
	d := newDesk(t, TotalMixLink(), TotalMix())
	if got := d.hears(); got != "/sendall float32 1" {
		t.Errorf("at the start the device got %q", got)
	}
	if got := d.call("osc_find", `{}`); !strings.Contains(got, "not sent anything") {
		t.Errorf("before anything came: %s", got)
	}
	d.says("/input/0/name", "Voice")
	d.says("/input/0/mute", int32(0))
	d.says("/input/0/48v", float32(0))
	d.says("/output/0/volume", float32(-20))
	d.says("/level/in/0", float32(-9))
	d.knows(4)
	if got := d.call("osc_find", `{}`); !strings.Contains(got, `"/input/N/mute":1`) {
		t.Errorf("the kinds are %s", got)
	}
	if got := d.call("osc_find", `{"search":"voice"}`); !strings.Contains(got, "/input/0/name") || strings.Contains(got, "mute") {
		t.Errorf("found %s", got)
	}
	for _, c := range []struct{ changes, says, hears string }{
		{`[{"address":"/input/0/mute","value":true}]`, "/input/0/mute: 1, was 0", "/input/0/mute int32 1"},
		{`[{"address":"/output/0/volume","value":-18}]`, "-18, was -20", "/output/0/volume float32 -18"},
		{`[{"address":"/output/0/volume","value":-5}]`, "from -18 to -5 dB", ""},
		{`[{"address":"/input/0/48v","value":1}]`, "48 V", ""},
		{`[{"address":"/input/0/mute","value":0},{"address":"/input/9/mute","value":1}]`, "has not reported", ""},
		{`[{"address":"/input/0/mute","value":0.5}]`, "whole number", ""},
		{`[{"address":"/input/0/mute","value":"on"}]`, "takes a number", ""},
		{`[{"address":"/input/0/name","value":4}]`, "takes text", ""},
		{`[{"address":"/input/0/mute"}]`, "give a number", ""},
		{`[]`, "must be a list", ""},
	} {
		if got := d.call("osc_set", `{"changes":`+c.changes+`}`); !strings.Contains(got, c.says) {
			t.Errorf("%s: %s", c.changes, got)
		}
		if got := d.hears(); got != c.hears {
			t.Errorf("%s: the device got %q, not %q", c.changes, got, c.hears)
		}
	}
	d.call("osc_set", `{"confirm":true,"changes":[{"address":"/output/0/volume","value":-5}]}`)
	if got := d.hears(); got != "/output/0/volume float32 -5" {
		t.Errorf("once confirmed the device got %q", got)
	}
}

func TestLimits(t *testing.T) {
	d := newDesk(t, osc.LinkOptions{Most: 3}, Rules{ReadOnly: true})
	for i := 0; i < 20; i++ {
		d.says(fmt.Sprintf("/a/%d", i), float32(1))
	}
	d.knows(3)
	if got := d.call("osc_set", `{}`); !strings.Contains(got, "no tool") {
		t.Errorf("a read only link has osc_set: %s", got)
	}
	if d.link.Send("/a/0") == nil {
		t.Error("an address without a value was sent")
	}
}

func TestTotalMixAsks(t *testing.T) {
	for _, c := range []struct {
		address  string
		from, to interface{}
		asks     bool
	}{
		{"/output/0/volume", float32(-20), float32(-15), false},
		{"/output/0/volume", float32(-5), float32(-30), false},
		{"/output/0/volume", float32(-1), float32(1), true},
		{"/output/0/volume", nil, float32(-5), true}, // not reported, so it may be off
		{"/mix/in/0/0/fader", float32(-300), float32(-20), true},
		{"/mix/in/0/0/fader", float32(3), float32(2), false},
		{"/input/0/gain", float32(10), float32(11), true},
		{"/output/0/reflevel", float32(0), float32(1), true},
		{"/input/0/eq/band1gain", float32(0), float32(3), false},
		{"/input/0/eq/band1gain", float32(0), float32(9), true},
		{"/input/0/48v", float32(1), float32(0), false},
		{"/snapshot/load/1", float32(0), float32(1), true},
		{"/input/0/mute", int32(0), int32(1), false},
	} {
		if got := CheckTotalMix(c.address, c.from, c.to) != nil; got != c.asks {
			t.Errorf("%s from %v to %v asks: %v", c.address, c.from, c.to, got)
		}
	}
}
