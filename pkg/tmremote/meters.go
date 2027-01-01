// Package tmremote reads meter frames from a local TotalMix Network Remote
// host. The wire format is unofficial, observed on TotalMix FX 2.1 / UFX+.
// This client sends the two GETs that open a session, the heartbeat, one setting of
// its own session (Post FX), and Trim (trim.go). It sends no other mixer control.
package tmremote

import (
	"bufio"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net"
	"net/http"
	"runtime"
	"strings"
	"time"
)

const (
	hostIP = "127.0.0.1"
	period = 50 * time.Millisecond
	Stale  = time.Second

	postFXKey   = 0xb000001e
	postFXTries = 20 // a try goes out with every fifth heartbeat
)

// postFX asks for levels after low cut, EQ and dynamics, which is where OSC takes its
// own. It is what the Post FX button in RME's Remote app sends. TotalMix keeps it for
// each session, so its own window and other clients stay as they are.
func postFX(id uint16) []byte {
	b := []byte{5, 0x5a, 0, 0, 1, 0, 16, 0}
	le.PutUint16(b[2:], id)
	b = le.AppendUint32(b, postFXKey)
	return le.AppendUint32(b, math.Float32bits(1))
}

// postFXSet says whether a packet is TotalMix's answer to that.
func postFXSet(b []byte, id uint16) bool {
	return len(b) == 8 && le.Uint16(b) == 0x5a09 && le.Uint16(b[2:]) == id && le.Uint16(b[4:]) == 1
}

// Point is where in a channel the levels are taken.
type Point string

const (
	PostFX Point = "127.0.0.2" // after low cut, EQ and dynamics
	PreFX  Point = "127.0.0.3" // before them, as every new session has it
)

// TotalMix answers at the port it listens on itself, so two sessions need two addresses.
func (p Point) ip() string { return string(p) }

// changes reads a packet with values that changed on the host, and gives the answer
// RME's Remote app sends for it. A name comes whole, a fader several times a second.
func changes(b []byte, id uint16) (map[uint32][4]byte, []byte) {
	if len(b) < 16 || le.Uint16(b) != 0x5a0b || le.Uint16(b[2:]) != id || int(le.Uint16(b[6:])) != len(b) {
		return nil, nil
	}
	return records(b[8:]), []byte{0x0e, 0x5a, b[2], b[3], b[4], b[5], 8, 0}
}

// Reading keeps the bar and peak from the same point in the mixer.
// The second field follows TotalMix's peak hold on the tested desk.
type Reading struct {
	RMS  float32 `json:"rms"`
	Peak float32 `json:"peak"`
}

// Rows are inputs, playback, hardware outputs, in absolute channel order.
// They can include padding and FX slots, so only use known OSC channels.
type Rows [3][]Reading

var le = binary.LittleEndian

func decode(b []byte, id uint16) (Rows, bool) {
	if len(b) < 8 || le.Uint16(b) != 0x5a03 || le.Uint16(b[2:]) != id || int(le.Uint16(b[6:])) != len(b) || len(b)%4 != 0 {
		return Rows{}, false
	}
	b = b[8:]
	var rows Rows
	for i := range rows {
		if len(b) < 4 {
			return Rows{}, false
		}
		n := int(le.Uint32(b))
		b = b[4:]
		if n < 0 || n > 258 || n > len(b)/4 {
			return Rows{}, false
		}
		rows[i] = make([]Reading, n)
		for j := range rows[i] {
			w := le.Uint32(b)
			b = b[4:]
			// Two biased 12-bit values in tenths of a dB. Low byte is flags.
			rows[i][j] = Reading{float32(int(w>>20)-2048) / 10, float32(int((w>>8)&4095)-2048) / 10}
		}
	}
	// Some devices append MIDI indicators. Never read those as levels.
	return rows, len(rows[2]) > 0
}

// TotalMix emits HTTP-like replies but expects a request target without
// a leading slash. No redirects, credential handling or proxy discovery.
func query(ctx context.Context, from Point, port int, target string, limit int64) ([]byte, error) {
	d := net.Dialer{LocalAddr: &net.TCPAddr{IP: net.ParseIP(from.ip())}, Timeout: 2 * time.Second}
	c, err := d.DialContext(ctx, "tcp4", net.JoinHostPort(hostIP, fmt.Sprint(port)))
	if err != nil {
		return nil, err
	}
	defer c.Close()
	if err = c.SetDeadline(time.Now().Add(2 * time.Second)); err != nil {
		return nil, err
	}
	if _, err = fmt.Fprintf(c, "GET %s HTTP/1.1\r\n\r\n", target); err != nil {
		return nil, err
	}
	r, err := http.ReadResponse(bufio.NewReader(io.LimitReader(c, limit+4096)), nil)
	if err != nil {
		return nil, err
	}
	if r.StatusCode != http.StatusOK || r.ContentLength <= 0 || r.ContentLength > limit {
		return nil, errors.New("unexpected TotalMix Remote response")
	}
	defer r.Body.Close()
	return io.ReadAll(r.Body)
}

func session(ctx context.Context, from Point, port int, device string) (uint16, map[uint32][4]byte, error) {
	if len(device) == 0 || len(device) > 99 || strings.IndexFunc(device, func(c rune) bool {
		return !(c >= 'A' && c <= 'Z' || c >= 'a' && c <= 'z' || c >= '0' && c <= '9' || strings.ContainsRune(" ._+()-", c))
	}) >= 0 {
		return 0, nil, errors.New("unsupported TotalMix device name")
	}
	list, err := query(ctx, from, port, "?t=deviceList", 16384)
	if err != nil {
		return 0, nil, err
	}
	var items []json.RawMessage
	if json.Unmarshal(list, &items) != nil {
		return 0, nil, errors.New("invalid TotalMix Remote device list")
	}
	matches := 0
	for _, item := range items {
		var name string
		if json.Unmarshal(item, &name) == nil && name == device {
			matches++
		}
	}
	if matches != 1 {
		return 0, nil, errors.New("OSC device has no unique TotalMix Remote match")
	}
	// The first record of the initial mixer dump identifies this session.
	// The rest gives names and open sends (state.go).
	b, err := query(ctx, from, port, "totalmix/"+strings.ReplaceAll(device, " ", "-")+"?t=all", 4<<20)
	if err != nil {
		return 0, nil, err
	}
	if len(b) < 8 || le.Uint32(b) != 0xd0000000 {
		return 0, nil, errors.New("missing TotalMix Remote session record")
	}
	id := math.Float32frombits(le.Uint32(b[4:]))
	if !(id >= 1 && id <= 65535 && float32(uint16(id)) == id) {
		return 0, nil, errors.New("invalid TotalMix Remote session number")
	}
	return uint16(id), records(b), nil
}

// Listen runs one session. Replies arrive from an ephemeral source port
// at the same port number the host listens on. Keep the two IPs distinct.
// publish also gets whether the levels are taken after the effects. state gets the
// mixer as it is at the start, and again no more than once a second while it changes.
// link can send over the session while it lasts.
func Listen(ctx context.Context, from Point, port int, device string, link *Link, state func(State), publish func(Rows, bool)) error {
	if port < 1 || port > 65535 {
		return errors.New("invalid TotalMix Remote port")
	}
	lc := listenConfig()
	c, err := lc.ListenPacket(ctx, "udp4", net.JoinHostPort(from.ip(), fmt.Sprint(port)))
	if err != nil {
		if runtime.GOOS == "darwin" {
			return fmt.Errorf("%w: a Mac has this address only after: sudo ifconfig lo0 alias %s", err, from.ip())
		}
		return err
	}
	defer c.Close()
	id, mixer, err := session(ctx, from, port, device)
	if err != nil {
		return err
	}
	host := &net.UDPAddr{IP: net.ParseIP(hostIP), Port: port}
	link.open(id, mixer, func(b []byte) error { _, err := c.WriteTo(b, host); return err })
	defer link.close()
	state(link.state())
	told, changed := time.Now(), false
	beat := []byte{1, 0x5a, 0, 0, 0, 0, 8, 0}
	le.PutUint16(beat[2:], id)
	buf := make([]byte, 8192)
	last, post := time.Now(), false
	for n := 0; ctx.Err() == nil; n++ {
		if time.Since(last) > Stale {
			return errors.New("TotalMix Remote meter timeout")
		}
		if _, err = c.WriteTo(beat, host); err != nil {
			return err
		}
		if changed && time.Since(told) >= time.Second {
			state(link.state())
			told, changed = time.Now(), false
		}
		if from == PostFX && !post && n%5 == 0 && n/5 < postFXTries {
			if _, err = c.WriteTo(postFX(id), host); err != nil {
				return err
			}
		}
		next := time.Now().Add(period)
		if err = c.SetReadDeadline(next); err != nil {
			return err
		}
		for time.Now().Before(next) {
			n, addr, err := c.ReadFrom(buf)
			if err != nil {
				if e, ok := err.(net.Error); ok && e.Timeout() {
					break
				}
				return err
			}
			if !addr.(*net.UDPAddr).IP.Equal(host.IP) {
				continue
			}
			if postFXSet(buf[:n], id) {
				post = true
			} else if rec, answer := changes(buf[:n], id); rec != nil {
				if _, err = c.WriteTo(answer, host); err != nil {
					return err
				}
				link.merge(rec)
				changed = true
			} else if rows, ok := decode(buf[:n], id); ok {
				last = time.Now()
				publish(rows, post)
			}
		}
	}
	return ctx.Err()
}
