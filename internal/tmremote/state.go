package tmremote

import (
	"bytes"
	"context"
	"math"
	"strings"
	"unicode/utf8"
)

// State is what RMEdiy reads from the mixer state a host sends at the start of a
// session. While the session lasts, the host reports what changes (Listen).
type State struct {
	Slots   map[string][]string // the names of the snapshots, layouts and presets
	Names   [3]map[int]string   // inputs, playback, outputs; only those with a name
	Sends   []Send              // the open ones
	Volumes map[int]float32     // of the outputs, dB
}

type Send struct {
	Row, Source, Destination int // Row 0 is an input, 1 is playback
	DB, Pan                  float32
}

// slots is where each kind of stored setting keeps its names: the first slot, how
// many there are, and the number of the first piece of text.
var slots = map[string][3]uint32{
	"snapshot": {20, 8, 0}, "layout": {20, 6, 32}, "eq": {128, 16, 0}, "dynamics": {144, 16, 0},
	"reverb": {160, 16, 0}, "echo": {176, 16, 0}, "roomeq": {224, 16, 0},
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

// balance is the pan of a send, -1 to 1.
func balance(v [4]byte) float32 {
	p := math.Float32frombits(le.Uint32(v[:]))
	if !(p >= -1 && p <= 1) {
		return 0
	}
	return p
}

func parseState(rec map[uint32][4]byte) State {
	st := State{Volumes: map[int]float32{}, Slots: map[string][]string{}}
	for kind, at := range slots {
		for i := range at[1] {
			st.Slots[kind] = append(st.Slots[kind], text(rec, 0x50000000|at[2]<<8|(at[0]+i), 8))
		}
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
			st.Sends = append(st.Sends, Send{int(kind - 0x40), a, d - 2, db, balance(rec[key|1])})
		case kind == 0x42:
			st.Volumes[a] = db
		}
	}
	return st
}

// ReadState asks for the state once more.
func ReadState(ctx context.Context, port int, device string) (State, error) {
	_, rec, err := session(ctx, PostFX, port, device)
	return parseState(rec), err
}
