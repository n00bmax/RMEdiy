package osc_test

import (
	"net"
	"testing"
	"time"

	"github.com/n00bmax/RMEdiy/pkg/osc"
)

func TestLinkKeepsWhatTheDeviceSays(t *testing.T) {
	device, err := net.ListenPacket("udp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer device.Close()
	heard := make(chan string, 20)
	link, err := osc.Open(device.LocalAddr().String(), "127.0.0.1:0", osc.LinkOptions{Most: 2,
		Hello: []osc.Message{{Address: "/all", Args: []interface{}{int32(1)}}},
		Hide:  func(a string) bool { return a == "/level" },
		Heard: func(m osc.Message) { heard <- m.Address }})
	if err != nil {
		t.Fatal(err)
	}
	defer link.Close()
	got := func() string {
		buf := make([]byte, 512)
		_ = device.SetReadDeadline(time.Now().Add(2 * time.Second))
		n, _, err := device.ReadFrom(buf)
		if err != nil {
			t.Fatal(err)
		}
		list, _ := osc.ParsePacket(buf[:n])
		return list[0].Address
	}
	if a := got(); a != "/all" {
		t.Errorf("at the start the device got %s", a)
	}
	for _, a := range []string{"/level", "/a", "/b", "/c"} {
		packet, _ := osc.Marshal(a, float32(2))
		if _, err := device.WriteTo(packet, link.Addr()); err != nil {
			t.Fatal(err)
		}
		select {
		case h := <-heard:
			if h != a {
				t.Errorf("heard %s, not %s", h, a)
			}
		case <-time.After(2 * time.Second):
			t.Fatalf("%s was not heard", a)
		}
	}
	if all := link.Controls(); len(all) != 2 || all[0].Address != "/a" || all[1].Address != "/b" {
		t.Errorf("it keeps %v, where two were allowed and a level is hidden", all)
	}
	if link.Send("/a") == nil {
		t.Error("an address without a value was sent")
	}
	if err := link.Send("/a", float32(3)); err != nil || got() != "/a" {
		t.Errorf("sending failed: %v", err)
	}
	if c, ok := link.Control("/a"); !ok || c.Values[0] != float32(3) {
		t.Errorf("after sending 3 it has %v", c.Values)
	}
}
