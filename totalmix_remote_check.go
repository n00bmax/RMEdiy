package main

import (
	"context"
	"fmt"
	"github.com/n00bmax/RMEdiy/internal/hub"
	"math"
	"time"

	"github.com/n00bmax/RMEdiy/internal/osc"
	"github.com/n00bmax/RMEdiy/internal/tmremote"
)

// OSC says nothing about a message that got lost, so a level here can be wrong
// until it moves again. TotalMix's Network Remote sends the whole matrix from
// another side. While a page is open the two are compared now and then, and when
// they disagree TotalMix is asked for everything again. Nothing is written.

const (
	remoteCheckEvery = 5 * time.Minute
	remoteCheckSoon  = time.Minute      // after one that settled nothing
	remoteCheckAgain = 2 * time.Second  // a level that is being moved differs once
	remoteAskEvery   = 30 * time.Minute // a difference that stays is not asked about each time
	remoteSameDB     = 0.1
)

type remoteCheck struct {
	At        time.Time `json:"at"`
	Compared  int       `json:"compared"`
	Different int       `json:"different"`
	Asked     bool      `json:"asked"`   // TotalMix was asked for everything because of it
	Pending   bool      `json:"pending"` // it could not be finished, or what TotalMix sent since is not compared yet
}

func (s *TotalMixService) remoteCheck() *remoteCheck {
	s.mu.RLock()
	defer s.mu.RUnlock()
	if s.rms.check.At.IsZero() || s.rms.stateOf != s.device {
		return nil
	}
	c := s.rms.check
	return &c
}

// remoteDiffers compares the levels both sides know. A channel that OSC leaves out
// is not a difference. The value is what Remote says.
func (s *TotalMixService) remoteDiffers(st tmremote.State) (compared int, differ map[string]float32) {
	remote := map[string]float32{}
	for _, send := range st.Sends {
		remote[fmt.Sprintf("/mix/%s/%d/%d/fader", [2]string{"in", "pb"}[send.Row], send.Source, send.Destination)] = send.DB
	}
	for n, db := range st.Volumes {
		remote[fmt.Sprintf("/output/%d/volume", n)] = db
	}
	differ = map[string]float32{}
	compare := func(address string, here float32) {
		there, open := remote[address]
		if !open {
			there = totalMixMinDB
		}
		compared++
		if math.Abs(float64(max(here, totalMixMinDB)-there)) > remoteSameDB {
			differ[address] = there
		}
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	for _, send := range s.sends {
		address := fmt.Sprintf("/mix/%s/%d/%d/fader", send.Bus, send.Source, send.Destination)
		if _, sent := s.controls[address]; sent {
			compare(address, send.Level)
		}
	}
	for _, ch := range s.channels {
		if ch.Bus != busOutput {
			continue
		}
		address := fmt.Sprintf("/output/%d/volume", ch.Index)
		if c, sent := s.controls[address]; sent {
			if v, ok := osc.FirstFloat([]interface{}{c.Value}); ok {
				compare(address, v)
			}
		}
	}
	return compared, differ
}

func (s *TotalMixService) runRemoteChecks(ctx context.Context) {
	tick := time.NewTicker(10 * time.Second)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
		s.mu.RLock()
		every := remoteCheckEvery
		if s.rms.check.Pending {
			every = remoteCheckSoon
		}
		due := s.rmsLiveLocked() && len(s.sends) > 0 && time.Since(s.rms.check.At) >= every
		device := s.device
		s.mu.RUnlock()
		if due && hub.Counters().Browser > 0 {
			s.checkRemote(ctx, func() (tmremote.State, error) {
				one, cancel := context.WithTimeout(ctx, 5*time.Second)
				defer cancel()
				return tmremote.ReadState(one, s.cfg.RMSPort, device)
			}, device, remoteCheckAgain)
		}
	}
}

func (s *TotalMixService) checkRemote(ctx context.Context, read func() (tmremote.State, error), device string, again time.Duration) {
	note := remoteCheck{At: time.Now(), Pending: true}
	defer func() {
		s.mu.Lock()
		s.rms.check = note
		s.mu.Unlock()
		hub.Invalidate(hub.Status)
	}()
	st, err := read()
	if err != nil {
		return
	}
	s.keepRemoteState(device, st)
	var first map[string]float32
	if note.Compared, first = s.remoteDiffers(st); len(first) == 0 {
		note.Pending = false
		return
	}
	select {
	case <-ctx.Done():
		return
	case <-time.After(again):
	}
	if st, err = read(); err != nil {
		return
	}
	_, second := s.remoteDiffers(st)
	for address, there := range second {
		if was, ok := first[address]; ok && was == there {
			note.Different++
		}
	}
	s.mu.Lock()
	note.Asked = note.Different > 0 && time.Since(s.rms.asked) > remoteAskEvery
	note.Pending = note.Asked
	if note.Asked {
		s.rms.asked = time.Now()
	}
	s.mu.Unlock()
	if note.Asked {
		s.RequestRefresh(fmt.Sprintf("%d levels differ from TotalMix's Network Remote", note.Different))
	}
}
