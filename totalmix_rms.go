package main

import (
	"context"
	"github.com/n00bmax/RMEdiy/internal/hub"
	"strings"
	"time"

	"github.com/n00bmax/RMEdiy/internal/config"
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
	// From before the effects, over a session of its own.
	pre   tmremote.Rows
	preAt time.Time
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

// preSnapshot is the same from before low cut, EQ and dynamics. It is empty while no
// page shows it. With a long Peak Hold Time only its RMS is a level (see levelSource).
func (s *TotalMixService) preSnapshot() map[string][2]float32 {
	out := map[string][2]float32{}
	if s == nil {
		return out
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	if time.Since(s.rms.preAt) > tmremote.Stale {
		return out
	}
	s.eachRowLocked(s.rms.pre, func(key string, rms, peak float32) { out[key] = [2]float32{rms, max(peak, levelSilence)} })
	return out
}

// eachRemoteLocked goes through the last frame, channel by channel.
func (s *TotalMixService) eachRemoteLocked(do func(key string, rms, peak float32)) {
	s.eachRowLocked(s.rms.rows, do)
}

func (s *TotalMixService) eachRowLocked(rows tmremote.Rows, do func(key string, rms, peak float32)) {
	for _, ch := range s.channels {
		var row []tmremote.Reading
		switch ch.Bus {
		case busInput:
			row = rows[0]
		case busPlayback:
			row = rows[1]
		case busOutput:
			row = rows[2]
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
	if (s.cfg.Host != "127.0.0.1" && !strings.EqualFold(s.cfg.Host, "localhost")) || s.cfg.Mode != config.TotalMixModeGlobal || !s.cfg.MetersEnabled() {
		s.mu.Lock()
		s.rms.problem = "Use local Global OSC with meters enabled"
		s.mu.Unlock()
		return
	}
	ctx, cancel := context.WithCancel(context.Background())
	go func() { <-s.stopCh; cancel() }()
	go s.runRMS(ctx)
	go s.runPre(ctx)
	go s.runRemoteChecks(ctx)
}

// runPre has a second session open while a page shows levels from before the effects.
// The first one goes on, so nobody else's meters change.
func (s *TotalMixService) runPre(ctx context.Context) {
	const idle = 5 * time.Second
	var asked, retry time.Time
	for {
		select {
		case <-ctx.Done():
			return
		case <-time.After(250 * time.Millisecond):
		}
		if !hub.Asked().Pre || time.Now().Before(retry) {
			continue
		}
		s.mu.RLock()
		device, ready := s.device, s.rmsLiveLocked()
		s.mu.RUnlock()
		if !ready {
			continue
		}
		asked = time.Now()
		session, end := context.WithCancel(ctx)
		_ = tmremote.Listen(session, tmremote.PreFX, s.cfg.RMSPort, device, &tmremote.Link{}, func(tmremote.State) {}, func(rows tmremote.Rows, _ bool) {
			if hub.Asked().Pre {
				asked = time.Now()
			}
			s.mu.Lock()
			gone := !s.online || s.device != device || time.Since(asked) > idle
			s.rms.pre, s.rms.preAt = rows, time.Now()
			s.mu.Unlock()
			if gone {
				end()
				return
			}
			hub.Invalidate(hub.Pre)
			hub.FlushNow()
		})
		end()
		s.mu.Lock()
		s.rms.pre, s.rms.preAt = tmremote.Rows{}, time.Time{}
		s.mu.Unlock()
		hub.Invalidate(hub.Pre)
		retry = time.Now().Add(2 * time.Second)
	}
}

func (s *TotalMixService) runRMS(ctx context.Context) {
	for ctx.Err() == nil {
		s.mu.RLock()
		device, online := s.device, s.online
		s.mu.RUnlock()
		delay := time.Second
		if online && device != "" {
			session, end := context.WithCancel(ctx)
			err := tmremote.Listen(session, tmremote.PostFX, s.cfg.RMSPort, device, &s.remote, func(st tmremote.State) { s.keepRemoteState(device, st) }, func(rows tmremote.Rows, post bool) {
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
					hub.Invalidate(hub.Meters)
				}
				if first || had != levels {
					hub.Invalidate(hub.Status)
				}
				hub.Invalidate(hub.RMS)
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
			hub.Invalidate(hub.RMS)
			hub.Invalidate(hub.Meters)
			hub.Invalidate(hub.Status)
			delay = 5 * time.Second
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(delay):
		}
	}
}
