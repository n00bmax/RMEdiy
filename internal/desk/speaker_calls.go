package desk

import (
	"errors"

	"github.com/n00bmax/RMEdiy/internal/totalmix"
)

// What the MCP server needs of the speaker sets.

// SpeakerNow is a set and what its outputs do.
type SpeakerNow struct {
	ID, Name     string
	Chosen       bool
	Dimmed       bool
	Level        *float64 // of the main speakers
	Muted, Known int      // how many outputs are muted, of those that report it
	Subwoofer    bool     // it has one
	SubOff       bool     // and it is kept muted
}

// SpeakersNow is every set of a mixer.
func SpeakersNow(s *totalmix.Service) ([]SpeakerNow, error) {
	speakerMu.Lock()
	defer speakerMu.Unlock()
	c, err := loadSpeakers(s.ID())
	if err != nil {
		return nil, err
	}
	list := make([]SpeakerNow, 0, len(c.Sets))
	for _, set := range c.Sets {
		now := SpeakerNow{ID: set.ID, Name: set.Name, Chosen: set.ID == c.Selected, SubOff: set.SubOff}
		dim := dimOf(s, c)
		now.Dimmed = dim != nil && dim.Set == set.ID
		levels := map[string]float64{}
		for _, sp := range set.Speakers {
			now.Subwoofer = now.Subwoofer || sp.Role == speakerRoleLFE
			if v, ok := speakerValue(s, sp.Target, "volume"); ok {
				levels[sp.Target] = v
			}
			if v, ok := speakerValue(s, sp.Target, "mute"); ok {
				now.Known++
				if v > 0.5 {
					now.Muted++
				}
			}
		}
		lead := set.leadAt(levels)
		if v, ok := levels[lead.Target]; ok {
			v -= lead.Trim
			now.Level = &v
		}
		list = append(list, now)
	}
	return list, nil
}

// ActSpeakers does one thing to a speaker set. When it would get much louder, rise says by
// how much, and nothing was done.
func ActSpeakers(s *totalmix.Service, act SpeakerAct) (rise float64, err error) {
	_, err = actSpeakers(s, act)
	var louder errRise
	if errors.As(err, &louder) {
		return float64(louder), nil
	}
	return 0, err
}
