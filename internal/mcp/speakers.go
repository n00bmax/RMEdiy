package mcp

import (
	"context"
	"fmt"
	"github.com/n00bmax/RMEdiy/pkg/mcp"
	"strings"
	"time"

	"github.com/n00bmax/RMEdiy/internal/desk"
	"github.com/n00bmax/RMEdiy/internal/totalmix"
)

// speakerTools are there once the user has made speaker sets.
func speakerTools(pick func(mcp.Args) (*totalmix.Service, error), mixer *totalmix.Service) []mcp.Tool {
	sets, err := desk.SpeakersNow(mixer)
	if err != nil || len(sets) == 0 {
		return nil
	}
	names := make([]string, len(sets))
	for i, set := range sets {
		names[i] = set.Name
	}
	return []mcp.Tool{{
		Name: "speaker_sets",
		Description: "The user's speaker sets, such as main speakers and headphones amplifier: " + strings.Join(names, ", ") +
			". Without anything to change, says what each does now. This is the listening volume of the room: prefer it to set_level for \"turn it down\". " +
			"The level moves all speakers of a set together and keeps their balance.",
		Properties: map[string]interface{}{
			"play":      mcp.String("Name of the set to switch to. The others are muted."),
			"level":     mcp.Number("Listening level of the set that plays, in dB."),
			"change":    mcp.Number("Or how much to move it by, such as -3."),
			"dim":       mcp.Bool("Lower it for a moment, or end that."),
			"mute":      mcp.Bool("Mute or open the set that plays."),
			"subwoofer": mcp.Bool("Its subwoofer on or off."),
			"confirm":   mcp.Confirm(),
		},
		Run: func(a mcp.Args) (interface{}, error) {
			s, err := pick(a)
			if err != nil {
				return nil, err
			}
			if err := changeSpeakers(s, a); err != nil {
				return nil, err
			}
			return saySpeakers(s)
		},
	}}
}

func changeSpeakers(s *totalmix.Service, a mcp.Args) error {
	sets, err := desk.SpeakersNow(s)
	if err != nil {
		return err
	}
	asked := 0
	for _, name := range []string{"play", "level", "change", "dim", "mute", "subwoofer"} {
		if _, given := a[name]; given {
			asked++
		}
	}
	if asked == 0 {
		return nil
	}
	if asked > 1 {
		return fmt.Errorf("give one of play, level, change, dim, mute and subwoofer at a time")
	}
	yes, _ := a["confirm"].(bool)
	act := desk.SpeakerAct{Confirm: yes}
	var playing *desk.SpeakerNow
	for i := range sets {
		if sets[i].Chosen {
			playing = &sets[i]
		}
	}
	if want := a.Text("play"); want != "" {
		for _, set := range sets {
			if strings.EqualFold(set.Name, want) {
				if act.Set != "" {
					return fmt.Errorf("two sets are called %q, use the console to pick one", want)
				}
				act.Set, act.Select = set.ID, true
			}
		}
		if act.Set == "" {
			return fmt.Errorf("no speaker set called %q", want)
		}
	} else if playing == nil {
		return fmt.Errorf("no speaker set was chosen yet. Use play first")
	}
	for name, to := range map[string]**bool{"dim": &act.Dim, "mute": &act.Mute, "subwoofer": &act.Sub} {
		if raw, given := a[name]; given {
			on, ok := raw.(bool)
			if !ok {
				return fmt.Errorf("%s must be true or false", name)
			}
			*to = &on
		}
	}
	level, exact := a.Number("level")
	by, moved := a.Number("change")
	if !act.Select && act.Dim == nil && act.Mute == nil && act.Sub == nil {
		if !exact && !moved {
			return fmt.Errorf("level and change must be numbers")
		}
		if playing.Level == nil {
			return fmt.Errorf("%s does not report its level now", playing.Name)
		}
		if moved {
			level = *playing.Level + by
		}
		if err := louder(a, playing.Name, *playing.Level, level); err != nil {
			return err
		}
		act.Level = &level
	}
	rise, err := desk.ActSpeakers(s, act)
	if rise > 0 {
		return mcp.NeedsConfirm(fmt.Sprintf("That would be %.0f dB louder.", rise))
	}
	return err
}

func saySpeakers(s *totalmix.Service) (interface{}, error) {
	sets, err := desk.SpeakersNow(s)
	if err != nil {
		return nil, err
	}
	out := []string{}
	for _, set := range sets {
		parts := []string{}
		if set.Chosen {
			parts = append(parts, "chosen")
		}
		if set.Level != nil {
			parts = append(parts, fmt.Sprintf("%.1f dB", *set.Level))
		}
		switch {
		case set.Known == 0:
			parts = append(parts, "its mutes are not reported")
		case set.Muted == set.Known:
			parts = append(parts, "muted")
		case set.Muted > 0:
			parts = append(parts, fmt.Sprintf("%d of %d outputs muted", set.Muted, set.Known))
		}
		if set.Dimmed {
			parts = append(parts, "dimmed")
		}
		if set.Subwoofer && set.SubOff {
			parts = append(parts, "subwoofer off")
		}
		out = append(out, set.Name+": "+strings.Join(parts, ", "))
	}
	return out, nil
}

// trimTool moves all open sends of a channel. TotalMix does the moving, so it is only there
// with its Network Remote.
func trimTool(pick func(mcp.Args) (*totalmix.Service, error), channel, kind map[string]interface{}) mcp.Tool {
	return mcp.Tool{
		Name:        "trim",
		Description: "Make an input or playback channel louder or quieter in every mix it plays in, by the same amount. Outputs set to No Trim in TotalMix stay as they are.",
		Properties: map[string]interface{}{"channel": channel, "type": kind,
			"change": mcp.Number("How much to move it by in dB, such as -3."), "confirm": mcp.Confirm()},
		Required: []string{"channel", "change"},
		Run: func(a mcp.Args) (interface{}, error) {
			s, err := pick(a)
			if err != nil {
				return nil, err
			}
			ch, err := mcpChannel(s, a.Text("channel"), a.Text("type"))
			if err != nil {
				return nil, err
			}
			by, ok := a.Number("change")
			if !ok || by < -71 || by > 71 || by == 0 {
				return nil, fmt.Errorf("change must be a number of dB up to 71")
			}
			if ch.Type == "output" {
				return nil, fmt.Errorf("%s is an output. Trim is for inputs and playback", ch.Name)
			}
			if by > 6 {
				if err := mcp.Confirmed(a, fmt.Sprintf("This raises %s by %.1f dB in every mix.", ch.Name, by)); err != nil {
					return nil, err
				}
			}
			ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
			defer cancel()
			desk.RecallMu.Lock()
			defer desk.RecallMu.Unlock()
			sends, err := s.Trim(ctx, fmt.Sprintf("%s/%d", sourceBus(ch), ch.Index), float32(by), "")
			if err != nil {
				return nil, err
			}
			return fmt.Sprintf("%s moved by %+.1f dB in %d mixes.", ch.Name, by, len(sends)), nil
		},
	}
}
