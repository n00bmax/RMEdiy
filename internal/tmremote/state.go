package tmremote

import (
	"bytes"
	"context"
	"math"
	"strings"
	"unicode/utf8"
)

// State is what RMEdiy reads from the mixer state a host sends once, at the
// start of a session. It is a picture of that moment and does not follow changes.
type State struct {
	Snapshots []string          // the names of the eight snapshots
	Names     [3]map[int]string // inputs, playback, outputs; only those with a name
	Sends     []Send            // the open ones
	Volumes   map[int]float32   // of the outputs, dB
}

type Send struct {
	Row, Source, Destination int // Row 0 is an input, 1 is playback
	DB                       float32
}

// off is where TotalMix's faders end.
const off = -65

func records(b []byte) map[uint32][4]byte {
	out := make(map[uint32][4]byte, len(b)/8)
	for ; len(b) >= 8; b = b[8:] {
		out[le.Uint32(b)&0x7fffffff] = [4]byte(b[4:8]) // the top bit is parity
	}
	return out
}

// text joins the pieces of a name, four bytes in each.
func text(rec map[uint32][4]byte, key uint32, pieces int) string {
	var s []byte
	for i := range pieces {
		v, ok := rec[key|uint32(i)<<8]
		if !ok {
			break
		}
		s = append(s, v[:]...)
	}
	s, _, _ = bytes.Cut(s, []byte{0})
	if !utf8.Valid(s) { // one byte a letter, as Windows writes it
		r := make([]rune, len(s))
		for i, c := range s {
			r[i] = rune(c)
		}
		return strings.TrimSpace(string(r))
	}
	return strings.TrimSpace(string(s))
}

func parseState(b []byte) State {
	rec := records(b)
	st := State{Volumes: map[int]float32{}}
	for slot := range uint32(8) {
		st.Snapshots = append(st.Snapshots, text(rec, 0x50000000|(20+slot), 8))
	}
	for row := range st.Names {
		st.Names[row] = map[int]string{}
	}
	for key, v := range rec {
		db := math.Float32frombits(le.Uint32(v[:]))
		kind, a, d, field := key>>24, int(key>>16&255), int(key>>8&255), key&255
		switch {
		case key>>28 < 3 && key&0xfffff == 1:
			if name := text(rec, key, 4); name != "" {
				st.Names[key>>28][int(key>>20&255)] = name
			}
		case field != 0 || !(db > off && db <= 12):
			// Closed, or not a level.
		case (kind == 0x40 || kind == 0x41) && d >= 2:
			st.Sends = append(st.Sends, Send{int(kind - 0x40), a, d - 2, db})
		case kind == 0x42:
			st.Volumes[a] = db
		}
	}
	return st
}

// ReadState asks for the state once more.
func ReadState(ctx context.Context, port int, device string) (State, error) {
	_, st, err := session(ctx, port, device)
	return st, err
}
