package tmremote

import (
	"bufio"
	"bytes"
	"context"
	"fmt"
	"math"
	"net"
	"os"
	"sync/atomic"
	"testing"
	"time"
)

// A local fake mixer. Verify the request sequence and heartbeat, including
// the shared port on distinct IPs, and that the only setting sent is Post FX.
func TestRemoteSubscription(t *testing.T) {
	if c, err := net.ListenPacket("udp4", PostFX.ip()+":0"); err != nil {
		t.Skipf("this computer has no %s: %v", PostFX.ip(), err) // a Mac, unless somebody added it
	} else {
		c.Close()
	}
	host, err := net.ListenTCP("tcp4", &net.TCPAddr{IP: net.ParseIP(hostIP)})
	if err != nil {
		t.Fatal(err)
	}
	defer host.Close()
	port := host.Addr().(*net.TCPAddr).Port
	udp, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.ParseIP(hostIP), Port: port})
	if err != nil {
		t.Fatal(err)
	}
	defer udp.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	deadline, _ := ctx.Deadline()
	host.SetDeadline(deadline)
	udp.SetDeadline(deadline)
	done, names := make(chan error, 1), make(chan string, 9)
	var renamed atomic.Bool
	go func() {
		done <- Listen(ctx, PostFX, port, "Fireface UFX+ (1)", &Link{}, func(st State) {
			names <- st.Slots["layout"][0]
			renamed.Store(st.Slots["layout"][0] == "Layout test")
		}, func(rows Rows, post bool) {
			if rows[2][0].RMS != -36.5 || !post {
				t.Errorf("unexpected RMS: %+v, after the effects: %v", rows, post)
			}
			if renamed.Load() {
				cancel()
			}
		})
	}()
	dump := make([]byte, 8)
	le.PutUint32(dump, 0xd0000000)
	le.PutUint32(dump[4:], math.Float32bits(271))
	for _, req := range []struct{ path, body string }{
		{"?t=deviceList", `["Fireface UFX+ (1)",123]`},
		{"totalmix/Fireface-UFX+-(1)?t=all", string(dump)},
	} {
		c, err := host.AcceptTCP()
		if err != nil {
			t.Fatal(err)
		}
		c.SetDeadline(deadline)
		line, err := bufio.NewReader(c).ReadString('\n')
		if err != nil || line != "GET "+req.path+" HTTP/1.1\r\n" || c.RemoteAddr().(*net.TCPAddr).IP.String() != PostFX.ip() {
			c.Close()
			t.Fatalf("unexpected request %q, %v", line, err)
		}
		_, err = fmt.Fprintf(c, "HTTP/1.1 200 OK\r\nContent-length: %d\r\n\r\n%s", len(req.body), req.body)
		c.Close()
		if err != nil {
			t.Fatal(err)
		}
	}
	var packet [100]byte
	n, addr, err := udp.ReadFromUDP(packet[:])
	if err != nil || addr.Port != port || addr.IP.String() != PostFX.ip() || !bytes.Equal(packet[:n], []byte{1, 90, 15, 1, 0, 0, 8, 0}) {
		t.Fatalf("unexpected heartbeat %x from %v, %v", packet[:n], addr, err)
	}
	// An answer that got lost is asked for again.
	want := []byte{5, 90, 15, 1, 1, 0, 16, 0, 30, 0, 0, 176, 0, 0, 128, 63}
	for asked := 0; asked < 2; {
		if n, addr, err = udp.ReadFromUDP(packet[:]); err != nil {
			t.Fatal(err)
		}
		if bytes.Equal(packet[:n], want) {
			asked++
		} else if packet[0] != 1 {
			t.Fatalf("sent something else: %x", packet[:n])
		}
	}
	for _, answer := range [][]byte{{9, 90, 16, 1, 1, 0, 8, 0}, {9, 90, 15, 1, 1, 0, 8, 0}} { // another session's, and ours
		if _, err = udp.WriteToUDP(answer, addr); err != nil {
			t.Fatal(err)
		}
	}
	// A layout was renamed on the host, as recorded on a desk.
	rename := []byte{11, 90, 15, 1, 3, 0, 32, 0}
	rename = append(rename, "\x14\x20\x00\x50Layo\x14\x21\x00\x50ut t\x14\x22\x00\x50est\x00"...)
	if _, err = udp.WriteToUDP(rename, addr); err != nil {
		t.Fatal(err)
	}
	for !bytes.Equal(packet[:n], []byte{14, 90, 15, 1, 3, 0, 8, 0}) {
		if n, _, err = udp.ReadFromUDP(packet[:]); err != nil {
			t.Fatalf("a change was not acknowledged: %v", err)
		}
	}
	frame := []byte{3, 90, 15, 1, 0, 0, 24, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 7, 205, 54, 105}
	for ctx.Err() == nil {
		if _, err = udp.WriteToUDP(frame, addr); err != nil {
			t.Fatal(err)
		}
		time.Sleep(50 * time.Millisecond)
	}
	if err = <-done; err != context.Canceled {
		t.Fatalf("listener: %v", err)
	}
	if len(names) != 2 || <-names != "" || <-names != "Layout test" {
		t.Error("the new name of the layout was not passed on")
	}
}

func TestMeterFrame(t *testing.T) {
	// One channel per row. The output has flags, RMS -36.5 and held peak -30.7.
	b := []byte{3, 90, 15, 1, 0, 0, 32, 0, 1, 0, 0, 0, 0, 0, 8, 128, 1, 0, 0, 0, 0, 48, 0, 3, 1, 0, 0, 0, 7, 205, 54, 105}
	rows, ok := decode(b, 271)
	if !ok || rows[0][0] != (Reading{0, 0}) || rows[1][0] != (Reading{-200, -200}) || rows[2][0] != (Reading{-36.5, -30.7}) {
		t.Fatalf("unexpected decode %+v", rows)
	}
	if _, ok := decode(b, 272); ok {
		t.Fatal("accepted someone else's meter packet")
	}
	for i := 0; i < len(b); i++ {
		cut := append([]byte{}, b[:i]...)
		if i >= 8 {
			le.PutUint16(cut[6:], uint16(i))
		}
		if _, ok := decode(cut, 271); ok {
			t.Fatalf("accepted truncated frame %d", i)
		}
	}
	for _, at := range []int{0, 6, 8, 16, 24} {
		bad := append([]byte{}, b...)
		le.PutUint16(bad[at:], 65535)
		if _, ok := decode(bad, 271); ok {
			t.Fatalf("accepted invalid field at offset %d", at)
		}
	}
}

// Run only when explicitly requested on a local test rig. It never starts
// the RMEdiy server, opens MIDI, sends OSC, or changes mixer settings.
func TestLocalRemote(t *testing.T) {
	device := os.Getenv("RMEDIY_TEST_REMOTE_DEVICE")
	if device == "" {
		t.Skip("set RMEDIY_TEST_REMOTE_DEVICE to the exact device name to check port 7009")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	count := 0
	err := Listen(ctx, PostFX, 7009, device, &Link{}, func(State) {}, func(rows Rows, post bool) {
		count++
		if count == 20 && !post {
			t.Error("the levels are not taken after the effects")
		}
		if count == 1 {
			t.Logf("rows %d/%d/%d; first output %+v", len(rows[0]), len(rows[1]), len(rows[2]), rows[2][0])
		}
		if count == 20 {
			cancel()
		}
	})
	if count < 20 || err != context.Canceled {
		t.Fatalf("%d frames: %v", count, err)
	}
}

func TestStateNamesAndOpenSends(t *testing.T) {
	var b []byte
	put := func(key uint32, v []byte) { b = append(le.AppendUint32(b, key), v...) }
	level := func(key uint32, db float32) { put(key, le.AppendUint32(nil, math.Float32bits(db))) }
	put(0x50000014, []byte("Movi"))
	put(0xd0000114, []byte("e\x00xx")) // with the parity bit
	put(0x50000015, []byte("K\xfcch"))
	put(0x50002015, []byte("Live")) // the second layout shares its slot with a snapshot
	put(0x50000082, []byte("Vox\x00"))
	put(0x01a00001, []byte("Mic\x00"))
	level(0x401a0200, 0)     // input 26 to output 0
	level(0x411c1e00, -12.5) // playback 28 to output 28
	level(0x411c1f00, -65)   // closed
	level(0x411c0000, 0)     // the summary, not an output
	level(0x411c1e01, 0.5)   // its pan
	level(0x421c0000, -3)
	st := parseState(records(append(b, 1, 2, 3))) // and a record cut short
	if st.Slots["snapshot"][0] != "Movie" || st.Slots["snapshot"][1] != "K\u00fcch" || len(st.Slots["snapshot"]) != 8 || st.Names[0][26] != "Mic" {
		t.Errorf("names %q %v", st.Slots, st.Names)
	}
	if st.Slots["layout"][1] != "Live" || len(st.Slots["layout"]) != 6 || st.Slots["eq"][2] != "Vox" || len(st.Slots["roomeq"]) != 16 {
		t.Errorf("slots %q", st.Slots)
	}
	want := map[Send]bool{{0, 26, 0, 0, 0}: true, {1, 28, 28, -12.5, 0.5}: true}
	if len(st.Sends) != 2 || !want[st.Sends[0]] || !want[st.Sends[1]] || st.Volumes[28] != -3 {
		t.Errorf("sends %v, volumes %v", st.Sends, st.Volumes)
	}
}
