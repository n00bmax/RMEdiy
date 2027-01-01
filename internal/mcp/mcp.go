// Package mcp is the MCP server: a list of tools over what the other packages do.
package mcp

import (
	"context"
	"fmt"
	"github.com/n00bmax/RMEdiy/pkg/mcp"
	"io"
	"math"
	"net/http"
	"os"
	"sort"
	"strconv"
	"strings"

	"github.com/julienschmidt/httprouter"
	"github.com/n00bmax/RMEdiy/internal/adi"
	"github.com/n00bmax/RMEdiy/internal/auth"
	"github.com/n00bmax/RMEdiy/internal/config"
	"github.com/n00bmax/RMEdiy/internal/desk"
	"github.com/n00bmax/RMEdiy/internal/devices"
	"github.com/n00bmax/RMEdiy/internal/httpjson"
	"github.com/n00bmax/RMEdiy/internal/totalmix"
	"github.com/n00bmax/RMEdiy/pkg/converters"
)

// An MCP server, so an assistant can be told "mute group 1".
//
// It holds no logic of its own about the hardware. A tool is a name, a
// description, the arguments it takes and the RMEdiy call it makes. The list
// is built for every request from what is connected and what it has reported,
// so an assistant is never offered a control this rig does not have.
//
// The transport is MCP's streamable HTTP in its simplest form: one JSON-RPC
// message per POST, one JSON answer, no session and no stream.

const mcpInstructions = `RMEdiy controls RME audio hardware that is playing through real speakers and headphones.
Name channels the way the user does; if a name is ambiguous the error lists the matches.
Levels are in dB. 0 is unity, +6 the maximum, -65 or lower is off. "A bit" is about 3 dB.
Some calls answer "needs confirmation". Tell the user what it says, and repeat the call with confirm=true only if they agree.
Never set confirm on the first call.
Look in read_docs when you are not sure how something works, and use list_endpoints and call_endpoint for what no tool is made for.`

// mcpTools is what this rig can do right now.
func mcpTools() []mcp.Tool { return toolsFor(context.Background()) }

func toolsFor(ctx context.Context) []mcp.Tool {
	tools := []mcp.Tool{{
		Name: "get_status", ReadOnly: true,
		Description: "What is connected, whether it answers, the main volume, and everything that is currently muted, dimmed or switched on.",
		Run:         func(mcp.Args) (interface{}, error) { return mcpStatusSummary(), nil },
	}}
	var mixers []*totalmix.Service
	for _, s := range totalmix.Services() {
		if s.Enabled() {
			mixers = append(mixers, s)
		}
	}
	if len(mixers) > 0 {
		tools = append(tools, mixerTools(mixers)...)
	}
	if adi.Available.Load() {
		tools = append(tools, adiTools()...)
	}
	return append(append(tools, deviceTools()...), knowledgeTools(ctx)...)
}

func mcpStatusSummary() map[string]interface{} {
	out := map[string]interface{}{}
	found := []map[string]interface{}{}
	for _, d := range devices.List() {
		found = append(found, map[string]interface{}{"name": d.Name, "kind": d.Kind, "online": d.Online, "status": d.Status})
	}
	out["devices"] = found
	mixers := []map[string]interface{}{}
	for _, s := range totalmix.Services() {
		if !s.Enabled() {
			continue
		}
		m := map[string]interface{}{"device": s.ID(), "online": s.Online()}
		if !s.Reported() {
			m["note"] = "TotalMix has not sent all its settings yet, so nothing here says what is muted or on"
			mixers = append(mixers, m)
			continue
		}
		if id, ok := s.MainOutID(); ok {
			if ch, err := s.Channel(id); err == nil {
				m["main_out"] = map[string]interface{}{"channel": ch.Name, "level_db": httpjson.Round1(float64(ch.Level))}
			}
		}
		on := []string{}
		for _, name := range sortedKeys(controlRoomSwitches) {
			if v, ok := s.ControlValue(controlRoomSwitches[name]); ok && v > 0.5 {
				on = append(on, name)
			}
		}
		for _, kind := range groupKinds {
			for n := 1; n <= 4; n++ {
				if v, ok := s.ControlValue(groupAddress(kind, n)); ok && v > 0.5 {
					on = append(on, fmt.Sprintf("%s group %d", kind, n))
				}
			}
		}
		m["switched_on"] = on
		muted := []string{}
		for _, ch := range s.McpChannels() {
			if why := mutedBy(s, ch); why != "" {
				muted = append(muted, fmt.Sprintf("%s (%s, %s)", ch.Name, ch.Type, why))
			}
		}
		m["muted"] = muted
		mixers = append(mixers, m)
	}
	out["mixers"] = mixers
	if status := adi.UnitStatus(); adi.Available.Load() && status.IOStatus1 != 0 {
		out["adi_2_inputs"] = status.IO
	}
	return out
}

/* ---- the mixer ---------------------------------------------------------- */

var controlRoomSwitches = map[string]string{
	"dim": "/controlroom/dim", "mono": "/controlroom/mainmono", "speaker_b": "/controlroom/speakerb",
	"talkback": "/controlroom/talkback", "external_input": "/controlroom/externalin",
	"link_ab": "/controlroom/linkab", "global_mute": "/globalmute", "global_solo": "/globalsolo",
	"mute_fx": "/controlroom/mutefx", "reverb": "/reverb/enable", "echo": "/echo/enable",
}

var groupKinds = []string{"mute", "solo", "fader"}

// groupBits is the groupflags bit of the first group of each kind.
var groupBits = map[string]int{"mute": 1, "solo": 6, "fader": 12}

func groupAddress(kind string, n int) string { return fmt.Sprintf("/%sgroup/%d", kind, n) }

func sortedKeys(m map[string]string) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}

// mutedBy says what is muting a channel, or "". A group mutes its members
// without touching their own switch.
func mutedBy(s *totalmix.Service, ch *totalmix.Channel) string {
	if ch.Mute {
		return "its own mute"
	}
	if ch.Type != "output" {
		return ""
	}
	flags, _ := s.ControlValue(fmt.Sprintf("/output/%d/groupflags", ch.Index))
	for n := 1; n <= 4; n++ {
		if int(flags)&(1<<n) == 0 {
			continue
		}
		if v, ok := s.ControlValue(groupAddress("mute", n)); ok && v > 0.5 {
			return fmt.Sprintf("mute group %d", n)
		}
	}
	return ""
}

// mcpChannel finds the channel a person means.
func mcpChannel(s *totalmix.Service, name, kind string) (*totalmix.Channel, error) {
	want := strings.ToLower(strings.TrimSpace(name))
	if want == "" {
		return nil, fmt.Errorf("which channel?")
	}
	var exact, partial []*totalmix.Channel
	for _, ch := range s.McpChannels() {
		if kind != "" && ch.Type != kind {
			continue
		}
		have := strings.ToLower(ch.Name)
		switch {
		case have == want, fmt.Sprintf("%s %d", ch.Type, ch.Index+1) == want:
			exact = append(exact, ch)
		case strings.Contains(have, want):
			partial = append(partial, ch)
		}
	}
	found := exact
	if len(found) == 0 {
		found = partial
	}
	if len(found) == 0 && (want == "main" || want == "main out") && (kind == "" || kind == "output") {
		if id, ok := s.MainOutID(); ok {
			ch, err := s.Channel(id)
			return &ch, err
		}
	}
	switch len(found) {
	case 0:
		return nil, fmt.Errorf("no channel called %q. list_channels has the names", name)
	case 1:
		return found[0], nil
	}
	names := []string{}
	for _, ch := range found {
		names = append(names, fmt.Sprintf("%s (%s)", ch.Name, ch.Type))
	}
	return nil, fmt.Errorf("%q could be: %s. Say which, and give type if the names are the same", name, strings.Join(names, ", "))
}

// sendTarget is the submix a source's level belongs to: the one named, or the
// main out.
func sendTarget(s *totalmix.Service, a mcp.Args) (*totalmix.Channel, error) {
	if name := a.Text("submix"); name != "" {
		return mcpChannel(s, name, "output")
	}
	if id, ok := s.MainOutID(); ok {
		ch, err := s.Channel(id)
		return &ch, err
	}
	return nil, fmt.Errorf("say which output this is for, in submix")
}

func sourceBus(ch *totalmix.Channel) string {
	if ch.Type == "playback" {
		return "pb"
	}
	return "in"
}

// louder asks before a change that could hurt ears or speakers.
func louder(a mcp.Args, what string, from, to float64) error {
	if to <= from || (to-from <= 6 && to <= 0) {
		return nil
	}
	return mcp.Confirmed(a, fmt.Sprintf("This raises %s from %.1f to %.1f dB.", what, from, to))
}

func mixerTools(mixers []*totalmix.Service) []mcp.Tool {
	pick := func(a mcp.Args) (*totalmix.Service, error) {
		s := mixers[0]
		if id := a.Text("device"); id != "" {
			s = nil
			for _, m := range mixers {
				if m.ID() == id {
					s = m
				}
			}
			if s == nil {
				return nil, fmt.Errorf("no mixer called %q", id)
			}
		}
		if !s.Online() {
			return nil, fmt.Errorf("TotalMix is not answering. The computer it runs on may be asleep, or TotalMix closed")
		}
		return s, nil
	}
	channel := mcp.String("Channel name as shown in TotalMix, such as \"Phones 1\", or \"output 7\".")
	kind := mcp.String("Needed only when an input, a playback and an output share the name.", "input", "playback", "output")
	submix := mcp.String("For an input or playback: the output it is heard on. Left out, the main out.")

	var tools []mcp.Tool
	add := func(t mcp.Tool) {
		if t.Properties == nil {
			t.Properties = map[string]interface{}{}
		}
		if len(mixers) > 1 {
			ids := []string{}
			for _, m := range mixers {
				ids = append(ids, m.ID())
			}
			t.Properties["device"] = mcp.String("Which mixer. Left out, the first.", ids...)
		}
		tools = append(tools, t)
	}
	// has reports whether any mixer has this address. One that has not sent its
	// settings yet might: a client often asks for the list once and keeps it,
	// so it must not depend on whether the desk was asleep at the time. The
	// call itself checks again.
	has := func(address string) bool {
		for _, m := range mixers {
			if _, ok := m.ControlValue(address); ok || !m.Reported() {
				return true
			}
		}
		return false
	}

	add(mcp.Tool{
		Name: "list_channels", ReadOnly: true,
		Description: "Channels with their level, mute, groups and the signal on them now. An input or playback's own levels are per submix: see list_sends.",
		Properties: map[string]interface{}{
			"type": mcp.String("Only this row.", "input", "playback", "output"), "search": mcp.String("Only names containing this."),
		},
		Run: func(a mcp.Args) (interface{}, error) {
			s, err := pick(a)
			if err != nil {
				return nil, err
			}
			meters := s.Meters()
			out := []map[string]interface{}{}
			for _, ch := range s.McpChannels() {
				if k := a.Text("type"); k != "" && ch.Type != k {
					continue
				}
				if q := a.Text("search"); q != "" && !strings.Contains(strings.ToLower(ch.Name), strings.ToLower(q)) {
					continue
				}
				row := map[string]interface{}{"name": ch.Name, "type": ch.Type, "number": ch.Index + 1}
				if ch.Type == "output" {
					row["level_db"] = httpjson.Round1(float64(ch.Level))
				}
				if why := mutedBy(s, ch); why != "" {
					row["muted_by"] = why
				}
				if v, ok := meters[ch.Key]; ok && v > -90 {
					row["signal_dbfs"] = httpjson.Round1(float64(v))
				}
				if flags, ok := s.ControlValue(fmt.Sprintf("/output/%d/groupflags", ch.Index)); ok && ch.Type == "output" {
					groups := []string{}
					for _, kind := range groupKinds {
						for n := range 4 {
							if int(flags)&(1<<(groupBits[kind]+n)) != 0 {
								groups = append(groups, fmt.Sprintf("%s group %d", kind, n+1))
							}
						}
					}
					if len(groups) > 0 {
						row["groups"] = groups
					}
				}
				out = append(out, row)
			}
			return out, nil
		},
	})
	add(mcp.Tool{
		Name: "list_sends", ReadOnly: true,
		Description: "What is routed into an output, and how loud.",
		Properties:  map[string]interface{}{"submix": mcp.String("The output. Left out, the main out.")},
		Run: func(a mcp.Args) (interface{}, error) {
			s, err := pick(a)
			if err != nil {
				return nil, err
			}
			dest, err := sendTarget(s, a)
			if err != nil {
				return nil, err
			}
			names := map[string]*totalmix.Channel{}
			for _, ch := range s.McpChannels() {
				if ch.Type != "output" {
					names[fmt.Sprintf("%s/%d", sourceBus(ch), ch.Index)] = ch
				}
			}
			out := []map[string]interface{}{}
			for _, send := range s.Sends() {
				ch := names[fmt.Sprintf("%s/%d", send.Bus, send.Source)]
				if send.Destination != dest.Index || send.Level <= totalmix.MinDB || ch == nil {
					continue
				}
				out = append(out, map[string]interface{}{"name": ch.Name, "type": ch.Type, "level_db": httpjson.Round1(float64(send.Level)), "solo": send.Solo})
			}
			return map[string]interface{}{"into": dest.Name, "sources": out}, nil
		},
	})
	add(mcp.Tool{
		Name:        "set_mute",
		Description: "Mute or unmute one channel. For a mute group use set_group.",
		Properties:  map[string]interface{}{"channel": channel, "type": kind, "on": mcp.Bool("true mutes, false unmutes.")},
		Required:    []string{"channel", "on"},
		Run: func(a mcp.Args) (interface{}, error) {
			s, err := pick(a)
			if err != nil {
				return nil, err
			}
			on, err := a.On()
			if err != nil {
				return nil, err
			}
			ch, err := mcpChannel(s, a.Text("channel"), a.Text("type"))
			if err != nil {
				return nil, err
			}
			if err := s.MuteChannel(ch.ID, on); err != nil {
				return nil, err
			}
			ch.Mute = on
			if why := mutedBy(s, ch); !on && why != "" {
				return fmt.Sprintf("%s's own mute is off, but %s still mutes it.", ch.Name, why), nil
			}
			return fmt.Sprintf("%s (%s) mute %s.", ch.Name, ch.Type, converters.OnOff(on)), nil
		},
	})
	add(mcp.Tool{
		Name:        "set_level",
		Description: "Set or change a level. An output's level is its volume. An input or playback's level is how much of it goes to one output.",
		Properties: map[string]interface{}{
			"channel": channel, "type": kind, "submix": submix,
			"db":     mcp.Number("The new level, -65 (off) to 6. Give this or change."),
			"change": mcp.Number("How much to move it by, such as -3."), "confirm": mcp.Confirm(),
		},
		Required: []string{"channel"},
		Run: func(a mcp.Args) (interface{}, error) {
			s, err := pick(a)
			if err != nil {
				return nil, err
			}
			ch, err := mcpChannel(s, a.Text("channel"), a.Text("type"))
			if err != nil {
				return nil, err
			}
			from, what := float64(ch.Level), ch.Name
			var dest *totalmix.Channel
			if ch.Type != "output" {
				if dest, err = sendTarget(s, a); err != nil {
					return nil, err
				}
				what = ch.Name + " into " + dest.Name
				v, ok := s.ControlValue(fmt.Sprintf("/mix/%s/%d/%d/fader", sourceBus(ch), ch.Index, dest.Index))
				from = float64(totalmix.MinDB)
				if ok {
					from = math.Max(float64(v), float64(totalmix.MinDB))
				}
			}
			to, absolute := a.Number("db")
			change, relative := a.Number("change")
			if absolute == relative {
				return nil, fmt.Errorf("give db or change, one of the two")
			}
			if relative {
				to = from + change
			}
			to = float64(totalmix.ClampDB(float32(to)))
			if dest == nil {
				to = float64(totalmix.LimitOutput(float32(to)))
			}
			if err := louder(a, what, from, to); err != nil {
				return nil, err
			}
			if dest == nil {
				err = s.SetChannelLevel(ch.ID, float32(to))
			} else {
				err = s.SetMixSend(sourceBus(ch), ch.Index, dest.Index, float32(to))
			}
			if err != nil {
				return nil, err
			}
			return fmt.Sprintf("%s: %.1f dB, was %.1f.", what, to, from), nil
		},
	})
	add(mcp.Tool{
		Name:        "set_pan",
		Description: "Pan or balance a channel.",
		Properties: map[string]interface{}{"channel": channel, "type": kind, "submix": submix,
			"pan": mcp.Number("-100 is left, 0 centre, 100 right.")},
		Required: []string{"channel", "pan"},
		Run: func(a mcp.Args) (interface{}, error) {
			s, err := pick(a)
			if err != nil {
				return nil, err
			}
			ch, err := mcpChannel(s, a.Text("channel"), a.Text("type"))
			if err != nil {
				return nil, err
			}
			pan, ok := a.Number("pan")
			if !ok {
				return nil, fmt.Errorf("pan must be a number from -100 to 100")
			}
			pan = math.Max(-100, math.Min(100, pan))
			address, what := fmt.Sprintf("/output/%d/balpan", ch.Index), ch.Name
			if ch.Type == "output" {
				if v, ok := s.ControlValue(fmt.Sprintf("/output/%d/stereo", ch.Index)); ok && v < 0.5 {
					return nil, fmt.Errorf("%s is a mono output, so it has no pan", ch.Name)
				}
			} else {
				dest, err := sendTarget(s, a)
				if err != nil {
					return nil, err
				}
				address = fmt.Sprintf("/mix/%s/%d/%d/balpan", sourceBus(ch), ch.Index, dest.Index)
				what += " into " + dest.Name
			}
			if err := s.SetControl(address, pan/100); err != nil {
				return nil, err
			}
			return fmt.Sprintf("%s: pan %.0f.", what, pan), nil
		},
	})
	add(mcp.Tool{
		Name:        "set_solo",
		Description: "Solo an input or playback within one output, or cue an output to the control room.",
		Properties:  map[string]interface{}{"channel": channel, "type": kind, "submix": submix, "on": mcp.Bool("true or false.")},
		Required:    []string{"channel", "on"},
		Run: func(a mcp.Args) (interface{}, error) {
			s, err := pick(a)
			if err != nil {
				return nil, err
			}
			on, err := a.On()
			if err != nil {
				return nil, err
			}
			ch, err := mcpChannel(s, a.Text("channel"), a.Text("type"))
			if err != nil {
				return nil, err
			}
			if ch.Type == "output" {
				cue := float64(ch.Index)
				if !on {
					if now, _ := s.ControlValue("/controlroom/cuechan"); int(now) != ch.Index {
						return ch.Name + " was not cued.", nil
					}
					cue = -1
				}
				return fmt.Sprintf("%s cue %s.", ch.Name, converters.OnOff(on)), s.SetControl("/controlroom/cuechan", cue)
			}
			dest, err := sendTarget(s, a)
			if err != nil {
				return nil, err
			}
			address := fmt.Sprintf("/mix/%s/%d/%d/solo", sourceBus(ch), ch.Index, dest.Index)
			return fmt.Sprintf("%s into %s: solo %s.", ch.Name, dest.Name, converters.OnOff(on)), s.SetControl(address, on)
		},
	})
	if kinds := presentGroups(has); len(kinds) > 0 {
		add(mcp.Tool{
			Name: "set_group",
			Description: "Switch a TotalMix group. A mute or solo group mutes or solos its members while on. " +
				"A fader group, while on, makes its members' faders move together. Who is in a group is set in TotalMix.",
			Properties: map[string]interface{}{"kind": mcp.String("", kinds...),
				"number": map[string]interface{}{"type": "integer", "minimum": 1, "maximum": 4}, "on": mcp.Bool("true or false.")},
			Required: []string{"kind", "number", "on"},
			Run: func(a mcp.Args) (interface{}, error) {
				s, err := pick(a)
				if err != nil {
					return nil, err
				}
				on, err := a.On()
				if err != nil {
					return nil, err
				}
				n, _ := a.Number("number")
				address := groupAddress(a.Text("kind"), int(n))
				if _, ok := s.ControlValue(address); !ok {
					return nil, fmt.Errorf("there is no %s group %v", a.Text("kind"), n)
				}
				if err := s.SetControl(address, on); err != nil {
					return nil, err
				}
				members := groupOutputs(s, a.Text("kind"), int(n))
				who := "no outputs are in it"
				if len(members) > 0 {
					who = strings.Join(members, ", ")
				}
				return fmt.Sprintf("%s group %d %s: %s.", a.Text("kind"), int(n), converters.OnOff(on), who), nil
			},
		})
	}
	if has("/output/0/mute") {
		add(mcp.Tool{
			Name:        "mute_all",
			Description: "Mute every output. Off opens only the outputs this muted, not the ones that were muted before.",
			Properties:  map[string]interface{}{"on": mcp.Bool("true to mute, false to bring them back."), "confirm": mcp.Confirm()},
			Required:    []string{"on"},
			Run: func(a mcp.Args) (interface{}, error) {
				s, err := pick(a)
				if err != nil {
					return nil, err
				}
				on, err := a.On()
				if err != nil {
					return nil, err
				}
				if !on && len(desk.MutedAll(s.ID())) > 0 {
					if err := mcp.Confirmed(a, "The outputs that were muted will be heard again."); err != nil {
						return nil, err
					}
				}
				n, err := desk.SetMuteAll(s, on)
				return fmt.Sprintf("Mute all %s, %d outputs changed.", converters.OnOff(on), n), err
			},
		})
	}
	switches := []string{}
	for _, name := range sortedKeys(controlRoomSwitches) {
		if has(controlRoomSwitches[name]) {
			switches = append(switches, name)
		}
	}
	if len(switches) > 0 {
		add(mcp.Tool{
			Name:        "set_switch",
			Description: "Switch a control room function or an effect. global_mute and global_solo do not mute or solo everything: they switch all the mutes or solos that are set off and on again.",
			Properties:  map[string]interface{}{"switch": mcp.String("", switches...), "on": mcp.Bool("true or false."), "confirm": mcp.Confirm()},
			Required:    []string{"switch", "on"},
			Run: func(a mcp.Args) (interface{}, error) {
				s, err := pick(a)
				if err != nil {
					return nil, err
				}
				on, err := a.On()
				if err != nil {
					return nil, err
				}
				address, ok := controlRoomSwitches[a.Text("switch")]
				if _, reported := s.ControlValue(address); !ok || !reported {
					return nil, fmt.Errorf("no switch called %q", a.Text("switch"))
				}
				if a.Text("switch") == "global_mute" && !on {
					if err := mcp.Confirmed(a, "Every channel that is muted will be heard again."); err != nil {
						return nil, err
					}
				}
				return fmt.Sprintf("%s %s.", a.Text("switch"), converters.OnOff(on)), s.SetControl(address, on)
			},
		})
	}
	if has("/snapshot/load/1") {
		add(mcp.Tool{
			Name:        "load_snapshot",
			Description: "Load one of TotalMix's eight snapshots. Replaces the whole mix." + slotNote("The user's names", "snapshot"),
			Properties: map[string]interface{}{
				"number": map[string]interface{}{"type": "integer", "minimum": 1, "maximum": 8}, "confirm": mcp.Confirm()},
			Required: []string{"number"},
			Run: func(a mcp.Args) (interface{}, error) {
				s, err := pick(a)
				if err != nil {
					return nil, err
				}
				n, _ := a.Number("number")
				address := fmt.Sprintf("/snapshot/load/%d", int(n))
				if _, ok := s.ControlValue(address); !ok {
					return nil, fmt.Errorf("there is no snapshot %v", n)
				}
				if err := mcp.Confirmed(a, fmt.Sprintf("Snapshot %s replaces every level and routing.", s.SlotNamed("snapshot", int(n)))); err != nil {
					return nil, err
				}
				return fmt.Sprintf("Loaded snapshot %s.", s.SlotNamed("snapshot", int(n))), s.Send(address, float32(1))
			},
		})
	}
	add(mcp.Tool{
		Name: "scenes",
		Description: "RMEdiy's own saved scenes. Without a name, lists them. With one, recalls it: " +
			"only what differs is written, without protected outputs and what the scene leaves alone, " +
			"and the state it replaces is kept as \"Before ...\".",
		Properties: map[string]interface{}{"recall": mcp.String("Name of the scene to recall."), "confirm": mcp.Confirm()},
		Run: func(a mcp.Args) (interface{}, error) {
			s, err := pick(a)
			if err != nil {
				return nil, err
			}
			if want := a.Text("recall"); want != "" {
				scene, err := findSceneNamed(s, want)
				if err != nil {
					return nil, err
				}
				writes, err := desk.SceneWrites(s, scene)
				if err != nil {
					return nil, err
				}
				if err := mcp.Confirmed(a, fmt.Sprintf("Recalling %q changes %d values.", scene.Name, len(writes))); err != nil {
					return nil, err
				}
				applied, _, err := desk.RecallScene(s, scene.ID, nil, false)
				return fmt.Sprintf("Recalled %s, %d values changed.", scene.Name, applied), err
			}
			desk.SceneMu.Lock()
			scenes, err := desk.LoadScenes()
			desk.SceneMu.Unlock()
			if err != nil {
				return nil, err
			}
			names := []string{}
			for _, scene := range scenes {
				if scene.Device == s.ID() {
					names = append(names, scene.Name)
				}
			}
			return names, nil
		},
	})
	add(mcp.Tool{
		Name: "find_controls", ReadOnly: true,
		Description: "Look up any other mixer setting: EQ, Room EQ, low cut, dynamics, delay, reverb, echo, preamp gain, 48V. " +
			"Give a channel and part of the setting's name. Returns addresses with their values, for set_control.",
		Properties: map[string]interface{}{"channel": channel, "type": kind,
			"search": mcp.String("Part of the address, such as roomeq, eq/band1, lowcut, gain, reverb.")},
		Required: []string{"search"},
		Run: func(a mcp.Args) (interface{}, error) {
			s, err := pick(a)
			if err != nil {
				return nil, err
			}
			prefix := "/"
			if a.Text("channel") != "" {
				ch, err := mcpChannel(s, a.Text("channel"), a.Text("type"))
				if err != nil {
					return nil, err
				}
				prefix = fmt.Sprintf("/%s/%d/", ch.Type, ch.Index)
			}
			out := []map[string]interface{}{}
			search := strings.ToLower(a.Text("search"))
			for _, c := range s.Controls(prefix) {
				if strings.HasPrefix(c.Address, "/mix/") || !strings.Contains(strings.ToLower(c.Address), search) {
					continue
				}
				if len(out) == 100 {
					return map[string]interface{}{"controls": out, "note": "only the first 100, narrow the search"}, nil
				}
				out = append(out, map[string]interface{}{"address": c.Address, "value": c.Value})
			}
			return map[string]interface{}{"controls": out}, nil
		},
	})
	add(mcp.Tool{
		Name:        "set_control",
		Description: "Set a mixer setting by the address find_controls gave. Not for levels, mutes, groups or snapshots, which have their own tools.",
		Properties:  map[string]interface{}{"address": mcp.String(""), "value": mcp.Number("Switches take 0 or 1."), "confirm": mcp.Confirm()},
		Required:    []string{"address", "value"},
		Run: func(a mcp.Args) (interface{}, error) {
			s, err := pick(a)
			if err != nil {
				return nil, err
			}
			w, err := planControl(s, a, a)
			if err != nil {
				return nil, err
			}
			return fmt.Sprintf("%s: %v, was %v.", w.Address, w.Value, w.Before), s.SetControl(w.Address, w.Value)
		},
	})
	for _, t := range append(deskTools(pick, has, channel, kind), speakerTools(pick, mixers[0])...) {
		add(t)
	}
	if mixers[0].CanTrim() {
		add(trimTool(pick, channel, kind))
	}
	return tools
}

func presentGroups(has func(string) bool) []string {
	kinds := []string{}
	for _, kind := range groupKinds {
		if has(groupAddress(kind, 1)) {
			kinds = append(kinds, kind)
		}
	}
	return kinds
}

func groupOutputs(s *totalmix.Service, kind string, n int) []string {
	base := groupBits[kind]
	names := []string{}
	for _, ch := range s.McpChannels() {
		if ch.Type != "output" {
			continue
		}
		if flags, ok := s.ControlValue(fmt.Sprintf("/output/%d/groupflags", ch.Index)); ok && int(flags)&(1<<(base+n-1)) != 0 {
			names = append(names, ch.Name)
		}
	}
	return names
}

/* ---- the ADI-2 ----------------------------------------------------------- */

// adiChange is one checked write.
type adiChange struct {
	Param       adi.ParamMeta
	What        string
	Before, Raw int
}

func (c adiChange) String() string {
	return fmt.Sprintf("%s: %s, was %s", c.What, adiReads(c.Param, c.Raw), adiReads(c.Param, c.Before))
}

var adiValueSchema = map[string]interface{}{"type": []string{"string", "number", "boolean"},
	"description": "A number, one of the options, or on/off."}

func adiTools() []mcp.Tool {
	name := config.Current().ADI.Name
	sections := []string{}
	for _, s := range adi.CurrentModel.Sections {
		sections = append(sections, s.Name)
	}
	section := mcp.String("", sections...)
	find := func(a mcp.Args) ([]adi.ParamMeta, map[int]string) {
		names := map[int]string{}
		for _, s := range adi.CurrentModel.Sections {
			names[s.Address] = s.Name
		}
		out := []adi.ParamMeta{}
		model := adi.ModelForDevice()
		for _, s := range adi.CurrentModel.Sections {
			if want := a.Text("section"); want != "" && !strings.EqualFold(want, s.Name) {
				continue
			}
			out = append(out, model[s.Address]...)
		}
		return out, names
	}
	// plan checks a change. It is usable when the error only asks for
	// confirmation.
	plan := func(a, one mcp.Args) (adiChange, error) {
		if one.Text("section") == "" {
			return adiChange{}, fmt.Errorf("which section?")
		}
		params, names := find(one)
		for _, p := range params {
			if !strings.EqualFold(p.Name, one.Text("setting")) {
				continue
			}
			value, err := adiParse(p, one["value"])
			if err != nil {
				return adiChange{}, err
			}
			raw, ok := adi.StatusValue(p.Address, p.Index)
			if !ok {
				return adiChange{}, fmt.Errorf("the %s does not report %s now, so it was left alone", name, p.Name)
			}
			c := adiChange{Param: p, What: names[p.Address] + " " + p.Name, Before: raw, Raw: p.Raw(value)}
			switch p.Name {
			case "Volume":
				err = louder(a, c.What, p.Display(raw), value)
			case "Ref Level", "EQ Preset Select", "Basic Mode", "Clock Source", "Sample Rate":
				if value != p.Display(raw) {
					err = mcp.Confirmed(a, fmt.Sprintf("This changes %s from %s to %s, which can change loudness or interrupt the sound.",
						c.What, adiReads(p, raw), adiReads(p, c.Raw)))
				}
			}
			return c, err
		}
		return adiChange{}, fmt.Errorf("%s has no setting called %q. adi_settings has the names", one.Text("section"), one.Text("setting"))
	}
	return append([]mcp.Tool{{
		Name: "adi_settings", ReadOnly: true,
		Description: "Settings of the " + name + ", with their value and what each accepts. Volume, sources, filters, EQ, loudness, display.",
		Properties:  map[string]interface{}{"section": section, "search": mcp.String("Only settings whose name contains this.")},
		Run: func(a mcp.Args) (interface{}, error) {
			if a.Text("section") == "" && a.Text("search") == "" {
				return nil, fmt.Errorf("give a section or a search, there are several hundred settings")
			}
			params, names := find(a)
			out := []map[string]interface{}{}
			for _, p := range params {
				if !strings.Contains(strings.ToLower(p.Name), strings.ToLower(a.Text("search"))) {
					continue
				}
				raw, ok := adi.StatusValue(p.Address, p.Index)
				if !ok {
					continue // the unit does not report it in this mode
				}
				row := map[string]interface{}{"section": names[p.Address], "setting": p.Name, "value": adiReads(p, raw)}
				switch {
				case len(p.Options) > 0:
					row["options"] = p.Options
				case p.Kind == adi.KindToggle:
					row["options"] = []string{"off", "on"}
				default:
					row["min"], row["max"], row["step"] = p.Min, p.Max, p.Step
				}
				out = append(out, row)
			}
			return out, nil
		},
	}, {
		Name:        "set_adi",
		Description: "Change a setting of the " + name + ". Names and accepted values come from adi_settings.",
		Properties: map[string]interface{}{"section": section, "setting": mcp.String("As adi_settings names it."),
			"value": adiValueSchema, "confirm": mcp.Confirm()},
		Required: []string{"section", "setting", "value"},
		Run: func(a mcp.Args) (interface{}, error) {
			c, err := plan(a, a)
			if err != nil {
				return nil, err
			}
			return c.String() + ".", adi.SendCommand(c.Param.Address, c.Param.Index, c.Raw)
		},
	}}, adiMoreTools(plan)...)
}

func adiReads(p adi.ParamMeta, raw int) string {
	value := p.Display(raw)
	if i := int(value); len(p.Options) > 0 && i >= 0 && i < len(p.Options) {
		return p.Options[i]
	}
	if p.Kind == adi.KindToggle {
		return converters.OnOff(value > 0.5)
	}
	return strings.TrimSpace(strconv.FormatFloat(value, 'f', -1, 64) + " " + p.Unit)
}

func adiParse(p adi.ParamMeta, given interface{}) (float64, error) {
	switch v := given.(type) {
	case bool:
		if p.Kind == adi.KindToggle {
			return map[bool]float64{true: 1}[v], nil
		}
	case string:
		for i, option := range p.Options {
			if strings.EqualFold(option, strings.TrimSpace(v)) {
				return float64(i), nil
			}
		}
		if p.Kind == adi.KindToggle && (strings.EqualFold(v, "on") || strings.EqualFold(v, "off")) {
			return map[bool]float64{true: 1}[strings.EqualFold(v, "on")], nil
		}
		if number, err := strconv.ParseFloat(strings.TrimSpace(v), 64); err == nil && len(p.Options) == 0 {
			return adiParse(p, number)
		}
	case float64:
		// A list is chosen by name: a bare number could mean its position or
		// the value printed in it.
		if len(p.Options) == 0 && v >= p.Min && v <= p.Max {
			return v, nil
		}
	}
	if len(p.Options) > 0 {
		return 0, fmt.Errorf("%s takes one of: %s", p.Name, strings.Join(p.Options, ", "))
	}
	if p.Kind == adi.KindToggle {
		return 0, fmt.Errorf("%s takes on or off", p.Name)
	}
	return 0, fmt.Errorf("%s takes a number from %v to %v", p.Name, p.Min, p.Max)
}

/* ---- the protocol --------------------------------------------------------- */

var server = &mcp.Server{Name: "rmediy", Title: "RMEdiy", Version: "1", Instructions: mcpInstructions, Tools: toolsFor, Documents: documents}

// API answers one JSON-RPC message.
func API(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	// Every client is an operator. Checked before anything is parsed.
	if !auth.RequireWrite(w, r) {
		return
	}
	// A web page the user happens to visit can post to localhost. The spec
	// asks for this check by name.
	if !auth.SameOrigin(r) {
		httpjson.Error(w, http.StatusForbidden, "requests from another web page are refused")
		return
	}
	server.ServeHTTP(w, r)
}

// runMCPBridge connects a client that can only start a program, such as
// Claude Desktop, to a running RMEdiy: it passes each line to /mcp and prints
// the answer. The key comes from the environment so it is not on the command
// line.
func RunBridge(args []string, in io.Reader, out io.Writer) error {
	target := "http://127.0.0.1:3333/mcp"
	if len(args) > 0 {
		target = args[0]
	}
	header := http.Header{}
	if key := os.Getenv("RMEDIY_KEY"); key != "" {
		header.Set("X-RMEdiy-Key", key)
	}
	return mcp.Bridge(target, header, in, out)
}
