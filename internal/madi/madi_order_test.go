package madi

import (
	"strings"
	"sync"
	"testing"
	"time"
)

// fakeLine is units on a ring. A unit that is answering loses what reaches it,
// and its answer is lost in a busy unit behind it, except for the end.
type fakeLine struct {
	mu    sync.Mutex
	units []MADIDevice
	busy  map[string]time.Time
	side  bool // side by side on a splitter, not one after the other
	tap   *madiOrderTap
}

func (l *fakeLine) send(msg []byte) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := time.Now()
	for i, u := range l.units {
		if now.Before(l.busy[madiKey(u)]) {
			if l.side {
				continue
			}
			return nil // lost in this unit, and nothing after it hears it
		}
		if int(msg[4]) != u.ModelID || int(msg[5]) != u.DeviceID {
			continue
		}
		l.busy[madiKey(u)] = now.Add(30 * time.Millisecond)
		answer := append(append([]byte{}, msg[:6]...), 0x30)
		answer = append(answer, make([]byte, 80)...)
		for _, behind := range l.units[i+1:] {
			if now.Before(l.busy[madiKey(behind)]) && !l.side {
				answer = answer[60:]
			}
		}
		l.tap.take(answer)
	}
	return nil
}

func TestMADIOrderIsMeasured(t *testing.T) {
	t.Parallel()
	qs, big := MADIDevice{ModelID: 0x41, DeviceID: 4}, MADIDevice{ModelID: 0x63}
	for _, c := range []struct {
		name string
		line []MADIDevice
		side bool
		want string
	}{
		{"QS first", []MADIDevice{qs, big}, false, "65/4 99/0"},
		{"QS last", []MADIDevice{big, qs}, false, "99/0 65/4"},
		{"side by side", []MADIDevice{qs, big}, true, ""},
	} {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()
			tap := &madiOrderTap{}
			line := &fakeLine{units: c.line, side: c.side, tap: tap, busy: map[string]time.Time{}}
			got := ""
			// It goes by milliseconds, so a busy computer may measure nothing. Only that is tried again.
			for try := 0; try < 4 && got == "" && (try == 0 || c.want != ""); try++ {
				got = strings.Join(measureMADIOrder(line.send, tap, []MADIDevice{qs, big}), " ")
			}
			if got != c.want {
				t.Errorf("measured %q, want %q", got, c.want)
			}
			if tap.take([]byte{1}) {
				t.Error("the port's answers are still being held back")
			}
		})
	}
}

func TestMADIOrderIsTriedAgain(t *testing.T) {
	t.Parallel()
	qs, big := MADIDevice{ModelID: 0x41, DeviceID: 4}, MADIDevice{ModelID: 0x63}
	tap := &madiOrderTap{}
	line := &fakeLine{units: []MADIDevice{qs, big}, tap: tap, busy: map[string]time.Time{}}
	sent := 0
	send := func(msg []byte) error {
		if sent++; sent == 3 {
			return nil // one request goes missing
		}
		return line.send(msg)
	}
	if got := strings.Join(settleMADIOrder(send, tap, []MADIDevice{qs, big}, 0), " "); got != "65/4 99/0" {
		t.Errorf("measured %q after a lost request", got)
	}
}

func TestMADIOrderNeedsAnAnswer(t *testing.T) {
	t.Parallel()
	silent := func([]byte) error { return nil }
	if got := measureMADIOrder(silent, &madiOrderTap{}, []MADIDevice{{ModelID: 0x41}, {ModelID: 0x63}}); got != nil {
		t.Errorf("a silent line gave the order %v", got)
	}
}
