package tmremote

import (
	"context"
	"errors"
	"math"
	"testing"
	"time"
)

func db(v float32) [4]byte { return [4]byte(le.AppendUint32(nil, math.Float32bits(v))) }

// fakeHost answers a trim as a desk was recorded doing it: every send but the one into
// a No Trim output moves by what the highest moved. It ignores the first `lost` packets.
func fakeHost(l *Link, lost int, sent *[]float32) {
	mixer := map[uint32][4]byte{
		0x413e0000: db(0), 0x413e0200: db(-0.12), 0x413e0400: db(-7.45), 0x413e2c00: db(-39.5),
		0x413e2e00: db(0), 0x413e3000: db(0), 0x413e3200: db(-65),
	}
	const noTrim = 0x413e3000
	host := map[uint32][4]byte{}
	for k, v := range mixer {
		host[k] = v
	}
	l.open(271, mixer, func(b []byte) error {
		if lost > 0 {
			lost--
			return nil
		}
		if len(b) != 16 || le.Uint16(b) != 0x5a05 || le.Uint16(b[2:]) != 271 || le.Uint16(b[4:]) < 2 || le.Uint16(b[6:]) != 16 || le.Uint32(b[8:]) != 0x413e0000 {
			return errors.New("not a trim")
		}
		to := math.Float32frombits(le.Uint32(b[12:]))
		*sent = append(*sent, to)
		by := to - level(host[0x413e0000])
		host[0x413e0000] = db(to)
		rec := map[uint32][4]byte{}
		for k, v := range host {
			if k&0xff00 != 0 && k != noTrim && level(v) > off {
				host[k] = db(max(level(v)+by, off))
				rec[k] = host[k]
			}
		}
		go l.merge(rec)
		return nil
	})
}

func near(a, b float32) bool { return math.Abs(float64(a-b)) < 0.01 }

func TestTrimMovesEverySendByTheSame(t *testing.T) {
	var l Link
	var sent []float32
	fakeHost(&l, 1, &sent) // the first packet is lost
	ctx := context.Background()
	got, err := l.Trim(ctx, 1, 62, -2, "a")
	if err != nil || !near(got[0], -2.12) || !near(got[2], -9.45) || !near(got[42], -41.5) || !near(got[44], -2) {
		t.Fatalf("%v, %v", got, err)
	}
	if !near(got[46], 0) {
		t.Errorf("a No Trim output moved to %v", got[46])
	}
	if _, open := got[48]; open {
		t.Error("a closed send was opened")
	}
	// The same drag counts from where it began, a new one from here.
	if got, err = l.Trim(ctx, 1, 62, -3, "a"); err != nil || !near(got[44], -3) {
		t.Errorf("same drag: %v, %v", got, err)
	}
	if got, err = l.Trim(ctx, 1, 62, 1, "b"); err != nil || !near(got[44], -2) {
		t.Errorf("new drag: %v, %v", got, err)
	}
	n := len(sent)
	if _, err = l.Trim(ctx, 1, 62, 1, "b"); err != nil || len(sent) != n {
		t.Errorf("a repeated value was sent again: %v", err)
	}
	if got, err = l.Trim(ctx, 1, 62, 30, ""); err != nil || !near(got[44], 6) || sent[len(sent)-1] != 6 {
		t.Errorf("past the top of the fader: %v, %v", got, err)
	}
}

func TestTrimIsRefusedRatherThanGuessed(t *testing.T) {
	var l Link
	ctx := context.Background()
	if _, err := l.Trim(ctx, 1, 62, -2, ""); err != ErrNoSession {
		t.Errorf("without a session: %v", err)
	}
	var sent []float32
	fakeHost(&l, 1000, &sent)
	began := time.Now()
	if _, err := l.Trim(ctx, 1, 62, -2, ""); err != ErrNoAnswer || time.Since(began) > time.Second {
		t.Errorf("a host that does not answer: %v after %v", err, time.Since(began))
	}
	if _, err := l.Trim(ctx, 1, 61, -2, ""); err != ErrClosed {
		t.Errorf("a channel without sends: %v", err)
	}
	for _, bad := range [][3]float64{{2, 0, 1}, {0, 300, 1}, {0, 0, math.NaN()}} {
		if _, err := l.Trim(ctx, int(bad[0]), int(bad[1]), float32(bad[2]), ""); err == nil {
			t.Errorf("accepted %v", bad)
		}
	}
	l.close()
	if _, err := l.Trim(ctx, 1, 62, -2, ""); err != ErrNoSession {
		t.Errorf("after the session: %v", err)
	}
}

// On the live desk a report came after the wait was over. Every step after it was then
// refused, although TotalMix followed them all, until it repeated the summary.
func TestALateReportDoesNotStopTheDrag(t *testing.T) {
	var l Link
	var sent []float32
	fakeHost(&l, 0, &sent)
	host, first := l.write, true
	l.write = func(b []byte) error {
		if !first {
			return host(b)
		}
		first = false
		time.AfterFunc(trimTries*trimWait+50*time.Millisecond, func() { _ = host(b) })
		l.mu.Lock()
		l.write = func([]byte) error { return nil }
		l.mu.Unlock()
		return nil
	}
	ctx := context.Background()
	if _, err := l.Trim(ctx, 1, 62, -2, "a"); err != ErrNoAnswer {
		t.Fatalf("the late step: %v", err)
	}
	time.Sleep(100 * time.Millisecond)
	l.mu.Lock()
	l.write = host
	l.mu.Unlock()
	for _, by := range []float32{-3, -4.5, -1} {
		began := time.Now()
		got, err := l.Trim(ctx, 1, 62, by, "a")
		if err != nil || !near(got[0], -0.12+by) || time.Since(began) > trimWait {
			t.Fatalf("%v dB after a late report: %v, %v after %v", by, got, err, time.Since(began))
		}
	}
	if got, err := l.Trim(ctx, 1, 62, -1, "b"); err != nil || !near(got[0], -2.12) {
		t.Errorf("the next drag: %v, %v", got, err)
	}
	// Back to where the drag began is a move too.
	if got, err := l.Trim(ctx, 1, 62, 0, "b"); err != nil || !near(got[0], -1.12) {
		t.Errorf("back to the start: %v, %v", got, err)
	}
}
