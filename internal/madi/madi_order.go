package madi

import (
	"bytes"
	"github.com/n00bmax/RMEdiy/internal/hub"
	"slices"
	"strings"
	"sync"
	"time"

	"k8s.io/klog/v2"
)

// Which converter comes first on a shared MADI line.
//
// No unit reports it, but it can be measured. The line is a ring: a message goes
// through every unit and comes back. A unit that is sending its settings, which
// takes about 30 ms, loses whatever reaches it meanwhile. So ask A, and while it
// answers ask B. If B never answers, the request died in A and B is behind it. If
// B does answer, B is in front of A. Both ways round have to agree.

const (
	madiOrderDelay = 10 * time.Millisecond  // well inside the first unit's answer
	madiOrderWait  = 110 * time.Millisecond // both answers, and quiet after them
	madiOrderTries = 4
	// How often to start over when a round settled nothing.
	madiOrderRounds = 3
	// Less than this beyond the first unit's own answer proves nothing.
	madiOrderExtra = 10
)

var (
	madiOrderMu sync.Mutex
	// madiOrders is the measured order by port. An entry with no order was
	// tried and stayed unknown.
	madiOrders = map[string]madiOrderFound{}
)

type madiOrderFound struct {
	units string // the units it was measured with
	keys  []string
}

// madiOrderTap takes everything a port receives while the order is measured. The
// answers run into each other then, and must not be read as settings.
type madiOrderTap struct {
	mu    sync.Mutex
	on    bool
	bytes int
	msgs  [][]byte
}

func (t *madiOrderTap) take(msg []byte) bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.on {
		t.bytes += len(msg)
		t.msgs = append(t.msgs, bytes.Clone(msg))
	}
	return t.on
}

func (t *madiOrderTap) set(on bool) (int, [][]byte) {
	t.mu.Lock()
	defer t.mu.Unlock()
	n, msgs := t.bytes, t.msgs
	t.on, t.bytes, t.msgs = on, 0, nil
	return n, msgs
}

// madiLoses asks a, then b while a answers, and counts how often b's answer was
// missing and how often it was there. ok is false when a did not answer.
func madiLoses(send func([]byte) error, tap *madiOrderTap, a, b MADIDevice) (lost, came int, ok bool) {
	ask := func(second bool) (int, bool) {
		tap.set(true)
		if send(madiRequest(a, rmeStatusRequest)) != nil {
			return 0, false
		}
		time.Sleep(madiOrderDelay)
		if second && send(madiRequest(b, rmeStatusRequest)) != nil {
			return 0, false
		}
		time.Sleep(madiOrderWait)
		n, msgs := tap.set(true)
		answered := slices.ContainsFunc(msgs, func(m []byte) bool {
			model, device, _, isStatus := parseMADIStatusReply(m)
			return isStatus && model == a.ModelID && device == a.DeviceID
		})
		return n, answered
	}
	alone, ok := ask(false)
	if !ok {
		return 0, 0, false
	}
	for i := 0; i < madiOrderTries; i++ {
		n, answered := ask(true)
		if !answered {
			return 0, 0, false
		}
		if n == alone {
			lost++
		} else if n-alone >= madiOrderExtra {
			came++
		}
	}
	return lost, came, true
}

// measureMADIOrder returns the units' keys from the first on the line to the
// last, or nil when the answers do not settle it.
func measureMADIOrder(send func([]byte) error, tap *madiOrderTap, devs []MADIDevice) []string {
	defer tap.set(false)
	behind := map[string]int{} // how many units come after this one
	for i, a := range devs {
		for _, b := range devs[i+1:] {
			lostB, cameB, ok1 := madiLoses(send, tap, a, b)
			lostA, cameA, ok2 := madiLoses(send, tap, b, a)
			switch {
			case !ok1 || !ok2:
				return nil
			case lostB == madiOrderTries && cameA >= 2:
				behind[madiKey(a)]++
			case lostA == madiOrderTries && cameB >= 2:
				behind[madiKey(b)]++
			default:
				return nil
			}
		}
	}
	keys := make([]string, len(devs))
	for _, d := range devs {
		at := len(devs) - 1 - behind[madiKey(d)]
		if keys[at] != "" {
			return nil // a before b before c before a
		}
		keys[at] = madiKey(d)
	}
	return keys
}

// settleMADIOrder tries again when the answers did not settle it: one lost answer
// just after a restart would otherwise leave the order unknown.
func settleMADIOrder(send func([]byte) error, tap *madiOrderTap, devs []MADIDevice, pause time.Duration) []string {
	for try := 0; ; try++ {
		keys := measureMADIOrder(send, tap, devs)
		if keys != nil || try == madiOrderRounds-1 {
			return keys
		}
		time.Sleep(pause)
	}
}

// findMADIOrder measures a port once for the units on it. A new unit, or a scan
// the user asked for, measures again.
func findMADIOrder(send func([]byte) error, tap *madiOrderTap, devs []MADIDevice) {
	if len(devs) < 2 {
		return
	}
	names := make([]string, len(devs))
	for i, d := range devs {
		names[i] = madiKey(d)
	}
	slices.Sort(names)
	units, port := strings.Join(names, " "), devs[0].PortName
	madiOrderMu.Lock()
	known := madiOrders[port].units == units
	madiOrderMu.Unlock()
	if known {
		return
	}
	keys := settleMADIOrder(send, tap, devs, time.Second)
	madiOrderMu.Lock()
	madiOrders[port] = madiOrderFound{units: units, keys: keys}
	madiOrderMu.Unlock()
	if keys == nil {
		klog.Infof("MADI order on %s could not be measured", port)
	} else {
		klog.Infof("MADI order on %s: %s", port, strings.Join(keys, ", "))
	}
	hub.Invalidate(hub.MADI)
}

func forgetMADIOrder() {
	madiOrderMu.Lock()
	defer madiOrderMu.Unlock()
	clear(madiOrders)
}

// madiLinePosition is a unit's measured place on its line, from 1, or 0.
func madiLinePosition(d MADIDevice) int {
	madiOrderMu.Lock()
	defer madiOrderMu.Unlock()
	return slices.Index(madiOrders[d.PortName].keys, madiKey(d)) + 1
}
