package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"os"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/julienschmidt/httprouter"
	"github.com/n00bmax/RMEdiy/internal/adi"
	"github.com/n00bmax/RMEdiy/internal/auth"
	"github.com/n00bmax/RMEdiy/internal/config"
	"github.com/n00bmax/RMEdiy/internal/converters"
	"github.com/n00bmax/RMEdiy/internal/httpjson"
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

const mcpProtocol = "2025-06-18"

var mcpProtocols = map[string]bool{"2024-11-05": true, "2025-03-26": true, "2025-06-18": true, "2025-11-25": true}

const mcpInstructions = `RMEdiy controls RME audio hardware that is playing through real speakers and headphones.
Name channels the way the user does; if a name is ambiguous the error lists the matches.
Levels are in dB. 0 is unity, +6 the maximum, -65 or lower is off. "A bit" is about 3 dB.
Some calls answer "needs confirmation". Tell the user what it says, and repeat the call with confirm=true only if they agree.
Never set confirm on the first call.`

type mcpArgs map[string]interface{}

type mcpTool struct {
	Name        string
	Description string
	Properties  map[string]interface{}
	Required    []string
	ReadOnly    bool
	Run         func(mcpArgs) (interface{}, error)
}

// needsConfirm is an answer, not a failure: the call was understood and
// nothing was done.
type needsConfirm string

func (n needsConfirm) Error() string {
	return "Needs confirmation, nothing was changed. " + string(n) +
		" Ask the user, then call again with confirm=true if they agree."
}

func confirmed(a mcpArgs, why string) error {
	if yes, _ := a["confirm"].(bool); yes {
		return nil
	}
	return needsConfirm(why)
}

func (a mcpArgs) text(name string) string {
	switch v := a[name].(type) {
	case string:
		return strings.TrimSpace(v)
	case float64:
		return strconv.FormatFloat(v, 'f', -1, 64)
	}
	return ""
}

func (a mcpArgs) number(name string) (float64, bool) {
	v, ok := a[name].(float64)
	return v, ok && !math.IsNaN(v) && !math.IsInf(v, 0)
}

func (a mcpArgs) on() (bool, error) {
	v, ok := a["on"].(bool)
	if !ok {
		return false, fmt.Errorf("on must be true or false")
	}
	return v, nil
}

// Schema helpers.
func mcpString(description string, enum ...string) map[string]interface{} {
	p := map[string]interface{}{"type": "string"}
	if description != "" {
		p["description"] = description
	}
	if len(enum) > 0 {
		p["enum"] = enum
	}
	return p
}
func mcpNumber(description string) map[string]interface{} {
	return map[string]interface{}{"type": "number", "description": description}
}
func mcpBool(description string) map[string]interface{} {
	return map[string]interface{}{"type": "boolean", "description": description}
}

var mcpConfirm = mcpBool("Only after the user has agreed to what an earlier call said needs confirmation.")

// mcpTools is what this rig can do right now.
func mcpTools() []mcpTool {
	tools := []mcpTool{{
		Name: "get_status", ReadOnly: true,
		Description: "What is connected, whether it answers, the main volume, and everything that is currently muted, dimmed or switched on.",
		Run:         func(mcpArgs) (interface{}, error) { return mcpStatusSummary(), nil },
	}}
	var mixers []*TotalMixService
	for _, s := range TotalMixServices() {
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
	return append(tools, deviceTools()...)
}

func mcpStatusSummary() map[string]interface{} {
	out := map[string]interface{}{}
	devices := []map[string]interface{}{}
	for _, d := range Devices() {
		devices = append(devices, map[string]interface{}{"name": d.Name, "kind": d.Kind, "online": d.Online, "status": d.Status})
	}
	out["devices"] = devices
	mixers := []map[string]interface{}{}
	for _, s := range TotalMixServices() {
		if !s.Enabled() {
			continue
		}
		m := map[string]interface{}{"device": s.cfg.ID, "online": s.Online()}
		if !s.reported() {
			m["note"] = "TotalMix has not sent all its settings yet, so nothing here says what is muted or on"
			mixers = append(mixers, m)
			continue
		}
		if id, ok := s.mainOutID(); ok {
			if ch, err := s.channel(id); err == nil {
				m["main_out"] = map[string]interface{}{"channel": ch.Name, "level_db": round1(float64(ch.Level))}
			}
		}
		on := []string{}
		for _, name := range sortedKeys(controlRoomSwitches) {
			if v, ok := s.controlValue(controlRoomSwitches[name]); ok && v > 0.5 {
				on = append(on, name)
			}
		}
		for _, kind := range groupKinds {
			for n := 1; n <= 4; n++ {
				if v, ok := s.controlValue(groupAddress(kind, n)); ok && v > 0.5 {
					on = append(on, fmt.Sprintf("%s group %d", kind, n))
				}
			}
		}
		m["switched_on"] = on
		muted := []string{}
		for _, ch := range s.mcpChannels() {
			if why := s.mutedBy(ch); why != "" {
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

// reported is whether TotalMix has sent its settings since RMEdiy started.
func (s *TotalMixService) reported() bool {
	_, ok := s.controlValue("/controlroom/mainout")
	return ok && s.refreshAnswered.Load()
}

// mcpChannels leaves out the right half of a stereo pair, which has a number
// but no strip and no fader.
func (s *TotalMixService) mcpChannels() []*TotalMixChannel {
	out := []*TotalMixChannel{}
	for _, ch := range s.Channels() {
		if ch.Type != "input" && ch.Type != "playback" && ch.Type != "output" {
			continue
		}
		if ch.Index%2 == 1 {
			if v, ok := s.controlValue(fmt.Sprintf("/%s/%d/stereo", ch.Type, ch.Index-1)); ok && v > 0.5 {
				continue
			}
		}
		out = append(out, ch)
	}
	return out
}

// mutedBy says what is muting a channel, or "". A group mutes its members
// without touching their own switch.
func (s *TotalMixService) mutedBy(ch *TotalMixChannel) string {
	if ch.Mute {
		return "its own mute"
	}
	if ch.Type != "output" {
		return ""
	}
	flags, _ := s.controlValue(fmt.Sprintf("/output/%d/groupflags", ch.Index))
	for n := 1; n <= 4; n++ {
		if int(flags)&(1<<n) == 0 {
			continue
		}
		if v, ok := s.controlValue(groupAddress("mute", n)); ok && v > 0.5 {
			return fmt.Sprintf("mute group %d", n)
		}
	}
	return ""
}

// mcpChannel finds the channel a person means.
func (s *TotalMixService) mcpChannel(name, kind string) (*TotalMixChannel, error) {
	want := strings.ToLower(strings.TrimSpace(name))
	if want == "" {
		return nil, fmt.Errorf("which channel?")
	}
	var exact, partial []*TotalMixChannel
	for _, ch := range s.mcpChannels() {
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
		if id, ok := s.mainOutID(); ok {
			ch, err := s.channel(id)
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
func (s *TotalMixService) sendTarget(a mcpArgs) (*TotalMixChannel, error) {
	if name := a.text("submix"); name != "" {
		return s.mcpChannel(name, "output")
	}
	if id, ok := s.mainOutID(); ok {
		ch, err := s.channel(id)
		return &ch, err
	}
	return nil, fmt.Errorf("say which output this is for, in submix")
}

func sourceBus(ch *TotalMixChannel) string {
	if ch.Type == "playback" {
		return "pb"
	}
	return "in"
}

// louder asks before a change that could hurt ears or speakers.
func louder(a mcpArgs, what string, from, to float64) error {
	if to <= from || (to-from <= 6 && to <= 0) {
		return nil
	}
	return confirmed(a, fmt.Sprintf("This raises %s from %.1f to %.1f dB.", what, from, to))
}

func mixerTools(mixers []*TotalMixService) []mcpTool {
	pick := func(a mcpArgs) (*TotalMixService, error) {
		s := mixers[0]
		if id := a.text("device"); id != "" {
			s = nil
			for _, m := range mixers {
				if m.cfg.ID == id {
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
	channel := mcpString("Channel name as shown in TotalMix, such as \"Phones 1\", or \"output 7\".")
	kind := mcpString("Needed only when an input, a playback and an output share the name.", "input", "playback", "output")
	submix := mcpString("For an input or playback: the output it is heard on. Left out, the main out.")

	var tools []mcpTool
	add := func(t mcpTool) {
		if t.Properties == nil {
			t.Properties = map[string]interface{}{}
		}
		if len(mixers) > 1 {
			ids := []string{}
			for _, m := range mixers {
				ids = append(ids, m.cfg.ID)
			}
			t.Properties["device"] = mcpString("Which mixer. Left out, the first.", ids...)
		}
		tools = append(tools, t)
	}
	// has reports whether any mixer has this address. One that has not sent its
	// settings yet might: a client often asks for the list once and keeps it,
	// so it must not depend on whether the desk was asleep at the time. The
	// call itself checks again.
	has := func(address string) bool {
		for _, m := range mixers {
			if _, ok := m.controlValue(address); ok || !m.reported() {
				return true
			}
		}
		return false
	}

	add(mcpTool{
		Name: "list_channels", ReadOnly: true,
		Description: "Channels with their level, mute, groups and the signal on them now. An input or playback's own levels are per submix: see list_sends.",
		Properties: map[string]interface{}{
			"type": mcpString("Only this row.", "input", "playback", "output"), "search": mcpString("Only names containing this."),
		},
		Run: func(a mcpArgs) (interface{}, error) {
			s, err := pick(a)
			if err != nil {
				return nil, err
			}
			meters := s.Meters()
			out := []map[string]interface{}{}
			for _, ch := range s.mcpChannels() {
				if k := a.text("type"); k != "" && ch.Type != k {
					continue
				}
				if q := a.text("search"); q != "" && !strings.Contains(strings.ToLower(ch.Name), strings.ToLower(q)) {
					continue
				}
				row := map[string]interface{}{"name": ch.Name, "type": ch.Type, "number": ch.Index + 1}
				if ch.Type == "output" {
					row["level_db"] = round1(float64(ch.Level))
				}
				if why := s.mutedBy(ch); why != "" {
					row["muted_by"] = why
				}
				if v, ok := meters[ch.Key]; ok && v > -90 {
					row["signal_dbfs"] = round1(float64(v))
				}
				if flags, ok := s.controlValue(fmt.Sprintf("/output/%d/groupflags", ch.Index)); ok && ch.Type == "output" {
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
	add(mcpTool{
		Name: "list_sends", ReadOnly: true,
		Description: "What is routed into an output, and how loud.",
		Properties:  map[string]interface{}{"submix": mcpString("The output. Left out, the main out.")},
		Run: func(a mcpArgs) (interface{}, error) {
			s, err := pick(a)
			if err != nil {
				return nil, err
			}
			dest, err := s.sendTarget(a)
			if err != nil {
				return nil, err
			}
			names := map[string]*TotalMixChannel{}
			for _, ch := range s.mcpChannels() {
				if ch.Type != "output" {
					names[fmt.Sprintf("%s/%d", sourceBus(ch), ch.Index)] = ch
				}
			}
			out := []map[string]interface{}{}
			for _, send := range s.Sends() {
				ch := names[fmt.Sprintf("%s/%d", send.Bus, send.Source)]
				if send.Destination != dest.Index || send.Level <= totalMixMinDB || ch == nil {
					continue
				}
				out = append(out, map[string]interface{}{"name": ch.Name, "type": ch.Type, "level_db": round1(float64(send.Level)), "solo": send.Solo})
			}
			return map[string]interface{}{"into": dest.Name, "sources": out}, nil
		},
	})
	add(mcpTool{
		Name:        "set_mute",
		Description: "Mute or unmute one channel. For a mute group use set_group.",
		Properties:  map[string]interface{}{"channel": channel, "type": kind, "on": mcpBool("true mutes, false unmutes.")},
		Required:    []string{"channel", "on"},
		Run: func(a mcpArgs) (interface{}, error) {
			s, err := pick(a)
			if err != nil {
				return nil, err
			}
			on, err := a.on()
			if err != nil {
				return nil, err
			}
			ch, err := s.mcpChannel(a.text("channel"), a.text("type"))
			if err != nil {
				return nil, err
			}
			if err := s.MuteChannel(ch.ID, on); err != nil {
				return nil, err
			}
			ch.Mute = on
			if why := s.mutedBy(ch); !on && why != "" {
				return fmt.Sprintf("%s's own mute is off, but %s still mutes it.", ch.Name, why), nil
			}
			return fmt.Sprintf("%s (%s) mute %s.", ch.Name, ch.Type, converters.OnOff(on)), nil
		},
	})
	add(mcpTool{
		Name:        "set_level",
		Description: "Set or change a level. An output's level is its volume. An input or playback's level is how much of it goes to one output.",
		Properties: map[string]interface{}{
			"channel": channel, "type": kind, "submix": submix,
			"db":     mcpNumber("The new level, -65 (off) to 6. Give this or change."),
			"change": mcpNumber("How much to move it by, such as -3."), "confirm": mcpConfirm,
		},
		Required: []string{"channel"},
		Run: func(a mcpArgs) (interface{}, error) {
			s, err := pick(a)
			if err != nil {
				return nil, err
			}
			ch, err := s.mcpChannel(a.text("channel"), a.text("type"))
			if err != nil {
				return nil, err
			}
			from, what := float64(ch.Level), ch.Name
			var dest *TotalMixChannel
			if ch.Type != "output" {
				if dest, err = s.sendTarget(a); err != nil {
					return nil, err
				}
				what = ch.Name + " into " + dest.Name
				v, ok := s.controlValue(fmt.Sprintf("/mix/%s/%d/%d/fader", sourceBus(ch), ch.Index, dest.Index))
				from = float64(totalMixMinDB)
				if ok {
					from = math.Max(float64(v), float64(totalMixMinDB))
				}
			}
			to, absolute := a.number("db")
			change, relative := a.number("change")
			if absolute == relative {
				return nil, fmt.Errorf("give db or change, one of the two")
			}
			if relative {
				to = from + change
			}
			to = float64(clampDB(float32(to)))
			if dest == nil {
				to = float64(limitOutput(float32(to)))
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
	add(mcpTool{
		Name:        "set_pan",
		Description: "Pan or balance a channel.",
		Properties: map[string]interface{}{"channel": channel, "type": kind, "submix": submix,
			"pan": mcpNumber("-100 is left, 0 centre, 100 right.")},
		Required: []string{"channel", "pan"},
		Run: func(a mcpArgs) (interface{}, error) {
			s, err := pick(a)
			if err != nil {
				return nil, err
			}
			ch, err := s.mcpChannel(a.text("channel"), a.text("type"))
			if err != nil {
				return nil, err
			}
			pan, ok := a.number("pan")
			if !ok {
				return nil, fmt.Errorf("pan must be a number from -100 to 100")
			}
			pan = math.Max(-100, math.Min(100, pan))
			address, what := fmt.Sprintf("/output/%d/balpan", ch.Index), ch.Name
			if ch.Type == "output" {
				if v, ok := s.controlValue(fmt.Sprintf("/output/%d/stereo", ch.Index)); ok && v < 0.5 {
					return nil, fmt.Errorf("%s is a mono output, so it has no pan", ch.Name)
				}
			} else {
				dest, err := s.sendTarget(a)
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
	add(mcpTool{
		Name:        "set_solo",
		Description: "Solo an input or playback within one output, or cue an output to the control room.",
		Properties:  map[string]interface{}{"channel": channel, "type": kind, "submix": submix, "on": mcpBool("true or false.")},
		Required:    []string{"channel", "on"},
		Run: func(a mcpArgs) (interface{}, error) {
			s, err := pick(a)
			if err != nil {
				return nil, err
			}
			on, err := a.on()
			if err != nil {
				return nil, err
			}
			ch, err := s.mcpChannel(a.text("channel"), a.text("type"))
			if err != nil {
				return nil, err
			}
			if ch.Type == "output" {
				cue := float64(ch.Index)
				if !on {
					if now, _ := s.controlValue("/controlroom/cuechan"); int(now) != ch.Index {
						return ch.Name + " was not cued.", nil
					}
					cue = -1
				}
				return fmt.Sprintf("%s cue %s.", ch.Name, converters.OnOff(on)), s.SetControl("/controlroom/cuechan", cue)
			}
			dest, err := s.sendTarget(a)
			if err != nil {
				return nil, err
			}
			address := fmt.Sprintf("/mix/%s/%d/%d/solo", sourceBus(ch), ch.Index, dest.Index)
			return fmt.Sprintf("%s into %s: solo %s.", ch.Name, dest.Name, converters.OnOff(on)), s.SetControl(address, on)
		},
	})
	if kinds := presentGroups(has); len(kinds) > 0 {
		add(mcpTool{
			Name: "set_group",
			Description: "Switch a TotalMix group. A mute or solo group mutes or solos its members while on. " +
				"A fader group, while on, makes its members' faders move together. Who is in a group is set in TotalMix.",
			Properties: map[string]interface{}{"kind": mcpString("", kinds...),
				"number": map[string]interface{}{"type": "integer", "minimum": 1, "maximum": 4}, "on": mcpBool("true or false.")},
			Required: []string{"kind", "number", "on"},
			Run: func(a mcpArgs) (interface{}, error) {
				s, err := pick(a)
				if err != nil {
					return nil, err
				}
				on, err := a.on()
				if err != nil {
					return nil, err
				}
				n, _ := a.number("number")
				address := groupAddress(a.text("kind"), int(n))
				if _, ok := s.controlValue(address); !ok {
					return nil, fmt.Errorf("there is no %s group %v", a.text("kind"), n)
				}
				if err := s.SetControl(address, on); err != nil {
					return nil, err
				}
				members := s.groupOutputs(a.text("kind"), int(n))
				who := "no outputs are in it"
				if len(members) > 0 {
					who = strings.Join(members, ", ")
				}
				return fmt.Sprintf("%s group %d %s: %s.", a.text("kind"), int(n), converters.OnOff(on), who), nil
			},
		})
	}
	if has("/output/0/mute") {
		add(mcpTool{
			Name:        "mute_all",
			Description: "Mute every output. Off opens only the outputs this muted, not the ones that were muted before.",
			Properties:  map[string]interface{}{"on": mcpBool("true to mute, false to bring them back."), "confirm": mcpConfirm},
			Required:    []string{"on"},
			Run: func(a mcpArgs) (interface{}, error) {
				s, err := pick(a)
				if err != nil {
					return nil, err
				}
				on, err := a.on()
				if err != nil {
					return nil, err
				}
				if !on && len(s.mutedAll()) > 0 {
					if err := confirmed(a, "The outputs that were muted will be heard again."); err != nil {
						return nil, err
					}
				}
				n, err := s.setMuteAll(on)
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
		add(mcpTool{
			Name:        "set_switch",
			Description: "Switch a control room function or an effect. global_mute and global_solo do not mute or solo everything: they switch all the mutes or solos that are set off and on again.",
			Properties:  map[string]interface{}{"switch": mcpString("", switches...), "on": mcpBool("true or false."), "confirm": mcpConfirm},
			Required:    []string{"switch", "on"},
			Run: func(a mcpArgs) (interface{}, error) {
				s, err := pick(a)
				if err != nil {
					return nil, err
				}
				on, err := a.on()
				if err != nil {
					return nil, err
				}
				address, ok := controlRoomSwitches[a.text("switch")]
				if _, reported := s.controlValue(address); !ok || !reported {
					return nil, fmt.Errorf("no switch called %q", a.text("switch"))
				}
				if a.text("switch") == "global_mute" && !on {
					if err := confirmed(a, "Every channel that is muted will be heard again."); err != nil {
						return nil, err
					}
				}
				return fmt.Sprintf("%s %s.", a.text("switch"), converters.OnOff(on)), s.SetControl(address, on)
			},
		})
	}
	if has("/snapshot/load/1") {
		add(mcpTool{
			Name:        "load_snapshot",
			Description: "Load one of TotalMix's eight snapshots. Replaces the whole mix." + slotNote("The user's names", "snapshot"),
			Properties: map[string]interface{}{
				"number": map[string]interface{}{"type": "integer", "minimum": 1, "maximum": 8}, "confirm": mcpConfirm},
			Required: []string{"number"},
			Run: func(a mcpArgs) (interface{}, error) {
				s, err := pick(a)
				if err != nil {
					return nil, err
				}
				n, _ := a.number("number")
				address := fmt.Sprintf("/snapshot/load/%d", int(n))
				if _, ok := s.controlValue(address); !ok {
					return nil, fmt.Errorf("there is no snapshot %v", n)
				}
				if err := confirmed(a, fmt.Sprintf("Snapshot %s replaces every level and routing.", s.slotNamed("snapshot", int(n)))); err != nil {
					return nil, err
				}
				return fmt.Sprintf("Loaded snapshot %s.", s.slotNamed("snapshot", int(n))), s.Send(address, float32(1))
			},
		})
	}
	add(mcpTool{
		Name: "scenes",
		Description: "RMEdiy's own saved scenes. Without a name, lists them. With one, recalls it: " +
			"only what differs is written, without protected outputs and what the scene leaves alone, " +
			"and the state it replaces is kept as \"Before ...\".",
		Properties: map[string]interface{}{"recall": mcpString("Name of the scene to recall."), "confirm": mcpConfirm},
		Run: func(a mcpArgs) (interface{}, error) {
			s, err := pick(a)
			if err != nil {
				return nil, err
			}
			if want := a.text("recall"); want != "" {
				scene, err := s.findSceneNamed(want)
				if err != nil {
					return nil, err
				}
				writes, err := s.sceneWrites(scene)
				if err != nil {
					return nil, err
				}
				if err := confirmed(a, fmt.Sprintf("Recalling %q changes %d values.", scene.Name, len(writes))); err != nil {
					return nil, err
				}
				applied, _, err := s.recallScene(scene.ID, nil, false)
				return fmt.Sprintf("Recalled %s, %d values changed.", scene.Name, applied), err
			}
			sceneMu.Lock()
			scenes, err := loadScenes()
			sceneMu.Unlock()
			if err != nil {
				return nil, err
			}
			names := []string{}
			for _, scene := range scenes {
				if scene.Device == s.cfg.ID {
					names = append(names, scene.Name)
				}
			}
			return names, nil
		},
	})
	add(mcpTool{
		Name: "find_controls", ReadOnly: true,
		Description: "Look up any other mixer setting: EQ, Room EQ, low cut, dynamics, delay, reverb, echo, preamp gain, 48V. " +
			"Give a channel and part of the setting's name. Returns addresses with their values, for set_control.",
		Properties: map[string]interface{}{"channel": channel, "type": kind,
			"search": mcpString("Part of the address, such as roomeq, eq/band1, lowcut, gain, reverb.")},
		Required: []string{"search"},
		Run: func(a mcpArgs) (interface{}, error) {
			s, err := pick(a)
			if err != nil {
				return nil, err
			}
			prefix := "/"
			if a.text("channel") != "" {
				ch, err := s.mcpChannel(a.text("channel"), a.text("type"))
				if err != nil {
					return nil, err
				}
				prefix = fmt.Sprintf("/%s/%d/", ch.Type, ch.Index)
			}
			out := []map[string]interface{}{}
			search := strings.ToLower(a.text("search"))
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
	add(mcpTool{
		Name:        "set_control",
		Description: "Set a mixer setting by the address find_controls gave. Not for levels, mutes, groups or snapshots, which have their own tools.",
		Properties:  map[string]interface{}{"address": mcpString(""), "value": mcpNumber("Switches take 0 or 1."), "confirm": mcpConfirm},
		Required:    []string{"address", "value"},
		Run: func(a mcpArgs) (interface{}, error) {
			s, err := pick(a)
			if err != nil {
				return nil, err
			}
			w, err := s.planControl(a, a)
			if err != nil {
				return nil, err
			}
			return fmt.Sprintf("%s: %v, was %v.", w.Address, w.Value, w.Before), s.SetControl(w.Address, w.Value)
		},
	})
	for _, t := range deskTools(pick, has, channel, kind) {
		add(t)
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

func (s *TotalMixService) groupOutputs(kind string, n int) []string {
	base := groupBits[kind]
	names := []string{}
	for _, ch := range s.mcpChannels() {
		if ch.Type != "output" {
			continue
		}
		if flags, ok := s.controlValue(fmt.Sprintf("/output/%d/groupflags", ch.Index)); ok && int(flags)&(1<<(base+n-1)) != 0 {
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

func adiTools() []mcpTool {
	name := config.Current().ADI.Name
	sections := []string{}
	for _, s := range adi.CurrentModel.Sections {
		sections = append(sections, s.Name)
	}
	section := mcpString("", sections...)
	find := func(a mcpArgs) ([]adi.ParamMeta, map[int]string) {
		names := map[int]string{}
		for _, s := range adi.CurrentModel.Sections {
			names[s.Address] = s.Name
		}
		out := []adi.ParamMeta{}
		model := adi.ModelForDevice()
		for _, s := range adi.CurrentModel.Sections {
			if want := a.text("section"); want != "" && !strings.EqualFold(want, s.Name) {
				continue
			}
			out = append(out, model[s.Address]...)
		}
		return out, names
	}
	// plan checks a change. It is usable when the error only asks for
	// confirmation.
	plan := func(a, one mcpArgs) (adiChange, error) {
		if one.text("section") == "" {
			return adiChange{}, fmt.Errorf("which section?")
		}
		params, names := find(one)
		for _, p := range params {
			if !strings.EqualFold(p.Name, one.text("setting")) {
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
					err = confirmed(a, fmt.Sprintf("This changes %s from %s to %s, which can change loudness or interrupt the sound.",
						c.What, adiReads(p, raw), adiReads(p, c.Raw)))
				}
			}
			return c, err
		}
		return adiChange{}, fmt.Errorf("%s has no setting called %q. adi_settings has the names", one.text("section"), one.text("setting"))
	}
	return append([]mcpTool{{
		Name: "adi_settings", ReadOnly: true,
		Description: "Settings of the " + name + ", with their value and what each accepts. Volume, sources, filters, EQ, loudness, display.",
		Properties:  map[string]interface{}{"section": section, "search": mcpString("Only settings whose name contains this.")},
		Run: func(a mcpArgs) (interface{}, error) {
			if a.text("section") == "" && a.text("search") == "" {
				return nil, fmt.Errorf("give a section or a search, there are several hundred settings")
			}
			params, names := find(a)
			out := []map[string]interface{}{}
			for _, p := range params {
				if !strings.Contains(strings.ToLower(p.Name), strings.ToLower(a.text("search"))) {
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
		Properties: map[string]interface{}{"section": section, "setting": mcpString("As adi_settings names it."),
			"value": adiValueSchema, "confirm": mcpConfirm},
		Required: []string{"section", "setting", "value"},
		Run: func(a mcpArgs) (interface{}, error) {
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

type mcpMessage struct {
	ID     json.RawMessage `json:"id"`
	Method string          `json:"method"`
	Params struct {
		ProtocolVersion string  `json:"protocolVersion"`
		Name            string  `json:"name"`
		Arguments       mcpArgs `json:"arguments"`
	} `json:"params"`
}

// APIMCP answers one JSON-RPC message.
func APIMCP(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	// Every client is an operator. Checked before anything is parsed.
	if !auth.RequireWrite(w, r) {
		return
	}
	// A web page the user happens to visit can post to localhost. The spec
	// asks for this check by name.
	if !sameOrigin(r) {
		httpjson.Error(w, http.StatusForbidden, "requests from another web page are refused")
		return
	}
	var m mcpMessage
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&m); err != nil {
		mcpFail(w, nil, -32700, "one JSON-RPC message expected")
		return
	}
	if len(m.ID) == 0 { // a notification
		w.WriteHeader(http.StatusAccepted)
		return
	}
	switch m.Method {
	case "initialize":
		version := mcpProtocol
		if mcpProtocols[m.Params.ProtocolVersion] {
			version = m.Params.ProtocolVersion
		}
		mcpReply(w, m.ID, map[string]interface{}{
			"protocolVersion": version,
			"capabilities":    map[string]interface{}{"tools": map[string]interface{}{}},
			"serverInfo":      map[string]interface{}{"name": "rmediy", "title": "RMEdiy", "version": "1"},
			"instructions":    mcpInstructions,
		})
	case "ping":
		mcpReply(w, m.ID, map[string]interface{}{})
	case "tools/list":
		list := []map[string]interface{}{}
		for _, t := range mcpTools() {
			schema := map[string]interface{}{"type": "object", "properties": map[string]interface{}{}, "additionalProperties": false}
			if t.Properties != nil {
				schema["properties"] = t.Properties
			}
			if len(t.Required) > 0 {
				schema["required"] = t.Required
			}
			list = append(list, map[string]interface{}{
				"name": t.Name, "description": t.Description, "inputSchema": schema,
				"annotations": map[string]interface{}{"readOnlyHint": t.ReadOnly, "openWorldHint": false},
			})
		}
		mcpReply(w, m.ID, map[string]interface{}{"tools": list})
	case "tools/call":
		for _, t := range mcpTools() {
			if t.Name != m.Params.Name {
				continue
			}
			result, err := t.Run(m.Params.Arguments)
			if err != nil {
				// A tool that failed is a result, so the assistant can read why.
				_, asking := err.(needsConfirm)
				mcpReply(w, m.ID, mcpContent(err.Error(), !asking))
				return
			}
			text, plain := result.(string)
			if !plain {
				encoded, _ := json.Marshal(result)
				text = string(encoded)
			}
			mcpReply(w, m.ID, mcpContent(text, false))
			return
		}
		mcpFail(w, m.ID, -32602, fmt.Sprintf("no tool called %q on this rig", m.Params.Name))
	default:
		mcpFail(w, m.ID, -32601, "method not supported")
	}
}

func mcpContent(text string, failed bool) map[string]interface{} {
	return map[string]interface{}{
		"content": []map[string]string{{"type": "text", "text": text}}, "isError": failed,
	}
}

func mcpReply(w http.ResponseWriter, id json.RawMessage, result interface{}) {
	httpjson.Write(w, http.StatusOK, map[string]interface{}{"jsonrpc": "2.0", "id": id, "result": result})
}

func mcpFail(w http.ResponseWriter, id json.RawMessage, code int, message string) {
	httpjson.Write(w, http.StatusOK, map[string]interface{}{
		"jsonrpc": "2.0", "id": id, "error": map[string]interface{}{"code": code, "message": message}})
}

// runMCPBridge connects a client that can only start a program, such as
// Claude Desktop, to a running RMEdiy: it passes each line to /mcp and prints
// the answer. The key comes from the environment so it is not on the command
// line.
func runMCPBridge(args []string, in io.Reader, out io.Writer) error {
	target := "http://127.0.0.1:3333/mcp"
	if len(args) > 0 {
		target = args[0]
	}
	client := &http.Client{Timeout: 30 * time.Second}
	lines := bufio.NewScanner(in)
	lines.Buffer(make([]byte, 64<<10), 1<<20)
	for lines.Scan() {
		line := bytes.TrimSpace(lines.Bytes())
		if len(line) == 0 {
			continue
		}
		var m mcpMessage
		_ = json.Unmarshal(line, &m)
		answer, err := postMCP(client, target, line)
		if len(m.ID) == 0 {
			continue // a notification gets no answer, whatever happened
		}
		if err != nil {
			answer, _ = json.Marshal(map[string]interface{}{"jsonrpc": "2.0", "id": m.ID,
				"error": map[string]interface{}{"code": -32000, "message": "RMEdiy: " + err.Error()}})
		}
		if _, err := fmt.Fprintf(out, "%s\n", bytes.TrimSpace(answer)); err != nil {
			return err
		}
	}
	return lines.Err()
}

func postMCP(client *http.Client, target string, body []byte) ([]byte, error) {
	req, err := http.NewRequest(http.MethodPost, target, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	if key := os.Getenv("RMEDIY_KEY"); key != "" {
		req.Header.Set("X-RMEdiy-Key", key)
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	answer, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err == nil && resp.StatusCode >= 300 {
		err = fmt.Errorf("%s: %s", resp.Status, bytes.TrimSpace(answer))
	}
	return answer, err
}
