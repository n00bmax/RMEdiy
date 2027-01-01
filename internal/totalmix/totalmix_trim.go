package totalmix

import (
	"context"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"time"
)

// Trim moves all open sends of one input or playback channel together. TotalMix does
// it, over its Network Remote (pkg/tmremote/trim.go). What it reports back goes
// into the mirror like any other write, so undo and the history know about it.

var TrimKey = regexp.MustCompile(`^(in|pb)/(\d{1,3})$`)

// Trim moves the sends of a channel such as pb/62 by a number of dB, and gives their
// levels afterwards, by output. See tmremote.Link for drag.
func (s *Service) Trim(ctx context.Context, key string, by float32, drag string) (map[int]float32, error) {
	at := TrimKey.FindStringSubmatch(key)
	if at == nil {
		return nil, fmt.Errorf("trim needs an input or playback channel, such as pb/0")
	}
	if err := s.Answering(); err != nil {
		return nil, err
	}
	row, source := slices.Index([]string{"in", "pb"}, at[1]), 0
	source, _ = strconv.Atoi(at[2])
	now, err := s.remote.Trim(ctx, row, source, by, drag)
	if err != nil {
		return nil, err
	}
	return s.KeepTrimmed(at[1], source, now), nil
}

// KeepTrimmed puts what TotalMix reported into the mirror. Outputs OSC does not show
// are left out.
func (s *Service) KeepTrimmed(bus string, source int, now map[int]float32) map[int]float32 {
	shown := map[int]float32{}
	for output, db := range now {
		address := fmt.Sprintf("/mix/%s/%d/%d/fader", bus, source, output)
		s.mu.RLock()
		_, known := s.controls[address]
		s.mu.RUnlock()
		if known { // the right side of a pair has no address of its own
			s.reflectWrite(address, []interface{}{db})
			s.history.ours(address, time.Now())
			shown[output] = db
		}
	}
	return shown
}

// CanTrim says whether TotalMix's Network Remote is connected, which does the moving.
func (s *Service) CanTrim() bool {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.rmsLiveLocked()
}
