package main

import (
	"context"
	"strings"
	"time"

	"github.com/n00bmax/RMEdiy/internal/tmremote"
)

// Guarded by totalMixCore.mu. A Remote feed never discovers channels,
// changes OSC liveness, or overwrites the peak/hold maps.
type rmsFeed struct {
	device  string
	rows    tmremote.Rows
	at      time.Time
	problem string
	frames  uint64
	post    bool // taken after low cut, EQ and dynamics, as OSC's peaks are
	hold    holdWatch
	heard   map[string]bool
	// The mixer as the host sent it, once. Its device is in stateOf.
	state   tmremote.State
	stateOf string
	stateAt time.Time
	check   remoteCheck
	asked   time.Time // when a difference last led to a refresh
}

func (s *TotalMixService) rmsLiveLocked() bool {
	return s.online && s.device != "" && s.rms.device == s.device && time.Since(s.rms.at) < tmremote.Stale
}

func (s *TotalMixService) rmsStatus() map[string]any {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return map[string]any{"port": s.cfg.RMSPort, "live": s.rmsLiveLocked(), "frames": s.rms.frames, "error": s.rms.problem, "post_fx": s.rms.post, "levels": s.remoteLevelsLocked()}
}

// rmsSnapshot is the RMS and the held peak of every channel, in that order.
func (s *TotalMixService) rmsSnapshot() map[string][2]float32 {
	if s == nil {
		return nil
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := map[string][2]float32{}
	if !s.rmsLiveLocked() {
		return out
	}
	s.eachRemoteLocked(func(key string, rms, peak float32) { out[key] = [2]float32{rms, peak} })
	return out
}

// eachRemoteLocked goes through the last frame, channel by channel.
func (s *TotalMixService) eachRemoteLocked(do func(key string, rms, peak float32)) {
	for _, ch := range s.channels {
		var row []tmremote.Reading
		switch ch.Bus {
		case busInput:
			row = s.rms.rows[0]
		case busPlayback:
			row = s.rms.rows[1]
		case busOutput:
			row = s.rms.rows[2]
		}
		if ch.Index >= 0 && ch.Index < len(row) {
			do(ch.Key, row[ch.Index].RMS, row[ch.Index].Peak)
		}
	}
}

func (s *TotalMixService) startRMSFeed() {
	if s.cfg.RMSPort == 0 {
		return
	}
	if (s.cfg.Host != "127.0.0.1" && !strings.EqualFold(s.cfg.Host, "localhost")) || s.cfg.Mode != TotalMixModeGlobal || !s.cfg.MetersEnabled() {
		s.mu.Lock()
		s.rms.problem = "Use local Global OSC with meters enabled"
		s.mu.Unlock()
		return
	}
	ctx, cancel := context.WithCancel(context.Background())
	go func() { <-s.stopCh; cancel() }()
	go s.runRMS(ctx)
	go s.runRemoteChecks(ctx)
}

func (s *TotalMixService) runRMS(ctx context.Context) {
	for ctx.Err() == nil {
		s.mu.RLock()
		device, online := s.device, s.online
		s.mu.RUnlock()
		delay := time.Second
		if online && device != "" {
			session, end := context.WithCancel(ctx)
			err := tmremote.Listen(session, s.cfg.RMSPort, device, func(st tmremote.State) { s.keepRemoteState(device, st) }, func(rows tmremote.Rows, post bool) {
				s.mu.Lock()
				if !s.online || s.device != device {
					s.mu.Unlock()
					end()
					return
				}
				first := s.rms.frames == 0 || s.rms.device == "" || s.rms.post != post
				s.rms.post = post
				s.rms.device, s.rms.rows, s.rms.at, s.rms.problem = device, rows, time.Now(), ""
				s.rms.frames++
				had := s.remoteLevelsLocked()
				s.noteRemoteLevelsLocked(s.rms.at)
				levels := s.remoteLevelsLocked()
				s.mu.Unlock()
				levelPast.keepRMS(s)
				if levels {
					hub.Invalidate(topicMeters)
				}
				if first || had != levels {
					hub.Invalidate(topicStatus)
				}
				hub.Invalidate(topicRMS)
				hub.FlushNow()
			})
			end()
			s.mu.Lock()
			s.rms.device, s.rms.rows, s.rms.at, s.rms.problem, s.rms.post = "", tmremote.Rows{}, time.Time{}, "", false
			s.rms.hold = holdWatch{}
			if err != nil && err != context.Canceled {
				s.rms.problem = err.Error()
			}
			s.mu.Unlock()
			hub.Invalidate(topicRMS)
			hub.Invalidate(topicMeters)
			hub.Invalidate(topicStatus)
			delay = 5 * time.Second
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(delay):
		}
	}
}
