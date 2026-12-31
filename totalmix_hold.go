package main

import (
	"github.com/n00bmax/RMEdiy/internal/hub"
	"math"
	"net"
	"sync"
	"sync/atomic"
	"time"

	"github.com/n00bmax/RMEdiy/internal/config"
	"github.com/n00bmax/RMEdiy/internal/osc"
	"k8s.io/klog/v2"
)

/* A second TotalMix remote slot, used only for its held peaks.
 *
 * Peak Hold in TotalMix's OSC settings is a property of each remote slot,
 * not of TotalMix: the workspace stores OSCLevelHold inside every
 * <OscRemoteN> block. So one slot can run with it off - about 20 level
 * updates a second, the fast feed the meters are drawn from - and another
 * with it on, which carries TotalMix's own held peaks. Measured on a UFX+
 * with both running: slot 1 kept its 22 Hz and its gaps, slot 2 sent
 * about 40 messages a second across the whole desk (a held value only
 * changes when the hold moves), its maxima matched slot 1's to within
 * 0.2 dB, and the hold itself sat about 2.4 s and then fell at 13-17 dB/s.
 *
 * What it adds over holding peaks locally is the peaks slot 1 drops: a
 * missed 20 Hz update can take a transient with it, and the held stream
 * still has it. And it is TotalMix's own hold, so the console matches the
 * TotalMix window.
 *
 * Nothing here is required. With hold_listen_port 0, or the slot disabled,
 * Holds() is empty and the console holds peaks itself as it always has.
 * "Send status cyclic" keeps a slot talking about once a second even when
 * no hold moves, which is what liveness is judged on. */

const holdFeedStale = 3 * time.Second

type holdFeed struct {
	mu       sync.RWMutex
	listener *net.UDPConn
	values   map[string]float32
	lastAt   time.Time
	watch    holdWatch
	packets  atomic.Uint64
	levels   atomic.Uint64
	dropped  atomic.Uint64
}

func (s *TotalMixService) startHoldFeed() {
	port := s.cfg.HoldListenPort
	if port <= 0 {
		return
	}
	// Classic level addresses are bank slots, mapped through slot 1's bank
	// position. A second slot keeps its own bank, so its holds would land on
	// whatever channels slot 1 happens to have in view.
	if s.cfg.Mode != config.TotalMixModeGlobal {
		klog.Warningf("TotalMix hold_listen_port needs Global OSC; in %s mode peaks are held locally", s.cfg.Mode)
		return
	}
	if port == s.cfg.ListenPort {
		klog.Warningf("TotalMix hold_listen_port %d is the main listen port; the hold feed needs a slot of its own", port)
		return
	}
	listener, err := net.ListenUDP("udp", &net.UDPAddr{Port: port})
	if err != nil {
		klog.Warningf("TotalMix peak hold feed disabled, holding peaks locally: %v", err)
		return
	}
	s.hold.mu.Lock()
	s.hold.listener = listener
	s.hold.values = map[string]float32{}
	s.hold.mu.Unlock()
	go s.listenHold(listener)
	klog.Infof("TotalMix peak hold feed: listening :%d", port)
}

func (s *TotalMixService) stopHoldFeed() {
	s.hold.mu.Lock()
	defer s.hold.mu.Unlock()
	if s.hold.listener != nil {
		_ = s.hold.listener.Close()
	}
}

func (s *TotalMixService) listenHold(listener *net.UDPConn) {
	readUDP(listener, func(packet []byte) {
		messages, err := osc.ParsePacket(packet)
		if err != nil {
			return
		}
		s.hold.packets.Add(1)
		s.hold.mu.Lock()
		s.hold.lastAt = time.Now()
		for _, msg := range messages {
			// Only levels. Everything else this slot sends duplicates slot 1,
			// and applying it twice would only race the main listener.
			key, normalised, ok := s.meterKey(msg.Address)
			if !ok {
				continue
			}
			value, ok := osc.FirstFloat(msg.Args)
			if !ok {
				continue
			}
			if normalised {
				value = totalMixOSCToDB(value)
			}
			// Bounded like the main mirror: the key is from the network. A
			// key meterKey accepted is a channel that can exist, so this only
			// refuses addresses past max_channels.
			if _, known := s.hold.values[key]; !known && len(s.hold.values) >= 4*max(s.cfg.MaxChannels, 1) {
				s.hold.dropped.Add(1)
				continue
			}
			s.hold.levels.Add(1)
			s.hold.values[key] = value
			s.hold.watch.note(key, value, s.hold.lastAt)
		}
		s.hold.mu.Unlock()
		// A frame on every packet, status included, so a page can tell a
		// live feed whose holds are not moving from a dead one. The hub
		// coalesces, so this costs one frame per tick at most.
		hub.Invalidate(hub.Holds)
	})
}

// HoldsLive says whether the hold slot has spoken recently.
func (s *TotalMixService) HoldsLive() bool {
	if s == nil {
		return false
	}
	s.hold.mu.RLock()
	defer s.hold.mu.RUnlock()
	return !s.hold.lastAt.IsZero() && time.Since(s.hold.lastAt) < holdFeedStale
}

// Holds returns TotalMix's held peaks. It returns nothing when the slot is not
// live, or when TotalMix's Peak Hold Time is so short that its marks do not stand
// still, so a client that falls back on an empty map does so when it should.
func (s *TotalMixService) Holds() map[string]float32 {
	out := map[string]float32{}
	if s == nil || !s.HoldsLive() {
		return out
	}
	s.hold.mu.RLock()
	defer s.hold.mu.RUnlock()
	if s.hold.watch.short {
		return out
	}
	for k, v := range s.hold.values {
		out[k] = v
	}
	return out
}

func (s *TotalMixService) holdStatus() map[string]interface{} {
	s.hold.mu.RLock()
	listening := s.hold.listener != nil
	last := s.hold.lastAt
	count := len(s.hold.values)
	short := s.hold.watch.short
	s.hold.mu.RUnlock()
	out := map[string]interface{}{
		"port":      s.cfg.HoldListenPort,
		"listening": listening,
		"live":      s.HoldsLive(),
		"packets":   s.hold.packets.Load(),
		"levels":    s.hold.levels.Load(),
		"channels":  count,
		"short":     short,
		"dropped":   s.hold.dropped.Load(),
	}
	if !last.IsZero() {
		out["silent_for_s"] = math.Round(time.Since(last).Seconds()*10) / 10
	}
	return out
}
