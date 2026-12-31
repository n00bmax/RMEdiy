package mcp

import (
	"errors"
	"fmt"
	"math"
	"sort"
	"strings"
	"time"

	"github.com/n00bmax/RMEdiy/internal/adi"
	"github.com/n00bmax/RMEdiy/internal/config"
	"github.com/n00bmax/RMEdiy/internal/converters"
	"github.com/n00bmax/RMEdiy/internal/desk"
	"github.com/n00bmax/RMEdiy/internal/devices"
	"github.com/n00bmax/RMEdiy/internal/madi"
	"github.com/n00bmax/RMEdiy/internal/metercolor"
	"github.com/n00bmax/RMEdiy/internal/rmenet"
	"github.com/n00bmax/RMEdiy/internal/totalmix"
)

// The tools beyond levels, mutes and groups. Like the rest of the MCP server
// they only name a call RMEdiy already had.

// mustAsk separates "this needs a yes" from "this cannot be done", so a batch
// can check everything first and ask once.
func mustAsk(err error) (string, error) {
	var ask needsConfirm
	if errors.As(err, &ask) {
		return string(ask), nil
	}
	return "", err
}

func mcpInteger(description string, low, high int) map[string]interface{} {
	return map[string]interface{}{"type": "integer", "minimum": low, "maximum": high, "description": description}
}

func mcpList(description string, properties map[string]interface{}, required ...string) map[string]interface{} {
	return map[string]interface{}{"type": "array", "minItems": 1, "maxItems": mcpMaxChanges, "description": description,
		"items": map[string]interface{}{"type": "object", "properties": properties, "required": required}}
}

const mcpMaxChanges = 200

func (a mcpArgs) list(name string) ([]mcpArgs, error) {
	raw, _ := a[name].([]interface{})
	if len(raw) == 0 || len(raw) > mcpMaxChanges {
		return nil, fmt.Errorf("%s must be a list of 1 to %d", name, mcpMaxChanges)
	}
	out := make([]mcpArgs, len(raw))
	for i, one := range raw {
		m, ok := one.(map[string]interface{})
		if !ok {
			return nil, fmt.Errorf("%s must be a list of objects", name)
		}
		out[i] = mcpArgs(m)
	}
	return out, nil
}

// whole is a whole number within bounds. 1.7 is a mistake, not a 1.
func (a mcpArgs) whole(name string, low, high int) (int, error) {
	v, ok := a.number(name)
	if !ok || v != math.Trunc(v) || v < float64(low) || v > float64(high) {
		return 0, fmt.Errorf("%s must be a whole number from %d to %d", name, low, high)
	}
	return int(v), nil
}

/* ---- the mixer ---------------------------------------------------------- */

// roomRoles is what the control room can be assigned to, and which row the
// choice comes from.
var roomRoles = map[string][2]string{
	"main": {"/controlroom/mainout", "output"}, "main_b": {"/controlroom/mainoutb", "output"},
	"phones_1": {"/controlroom/phones1", "output"}, "phones_2": {"/controlroom/phones2", "output"},
	"phones_3": {"/controlroom/phones3", "output"}, "phones_4": {"/controlroom/phones4", "output"},
	"cue": {"/controlroom/cuechan", "output"}, "talkback": {"/controlroom/talkchannel", "input"},
	"external_input": {"/controlroom/extinchannel", "input"},
}

// presets maps a preset list to the switch that shows the block exists.
var channelPresets = map[string]string{"eq": "eq", "dynamics": "dynamics", "room_eq": "roomeq"}

type controlChange struct {
	Address       string
	Before, Value float64
}

// planControl checks a write to a mirrored address. The change is usable when
// the error only asks for confirmation.
func planControl(s *totalmix.Service, a, one mcpArgs) (controlChange, error) {
	address := one.text("address")
	value, ok := one.number("value")
	if !ok {
		return controlChange{}, fmt.Errorf("value must be a number")
	}
	now, known := s.ControlValue(address)
	if !known {
		return controlChange{}, fmt.Errorf("this device has no %s. Use find_controls", address)
	}
	before := float64(now)
	change := controlChange{address, before, value}
	last := address[strings.LastIndex(address, "/")+1:]
	switch {
	case last == "volume" && strings.HasPrefix(address, "/output/"), last == "volumelin", last == "faderlin",
		strings.HasPrefix(address, "/mix/"), strings.HasPrefix(address, "/snapshot/"), totalmix.ChangesDesk(address):
		return controlChange{}, fmt.Errorf("set_control does not write %s: use set_level, set_pan, set_solo or load_snapshot", address)
	case (address == "/controlroom/mainout" || address == "/controlroom/mainoutb") && value != before:
		return controlChange{}, fmt.Errorf("use assign_output for %s", address)
	case last == "48v" && value > 0.5:
		return change, confirmed(a, "This puts 48 V phantom power on a microphone input. It can damage equipment that is not made for it.")
	case last == "reflevel" && value != before:
		return change, confirmed(a, fmt.Sprintf("Changing %s can make this channel much louder.", address))
	case last == "gain" && value > before,
		(strings.HasSuffix(last, "gain") || last == "volume" || last == "recallvolume" || last == "dimreduction") && value > before+6:
		return change, confirmed(a, fmt.Sprintf("This raises %s from %v to %v dB.", address, before, value))
	}
	return change, nil
}

// slotNote adds the names the user gave to stored settings to a description. They
// are the first mixer's, which is the one Network Remote is read from.
func slotNote(title, kind string) string {
	if totalmix.Main == nil {
		return ""
	}
	if list := totalmix.Main.SlotList(kind); list != "" {
		return " " + title + ": " + list + "."
	}
	return ""
}

// asWrites is the changes without what they replace.
func asWrites(changes []controlChange) []desk.Write {
	writes := make([]desk.Write, len(changes))
	for i, c := range changes {
		writes[i] = desk.Write{Address: c.Address, Value: float32(c.Value)}
	}
	return writes
}

// submixCopy is what makes one output hear the same mix as another: level and
// pan of every send. Solo and group membership are not part of a mix.
func submixCopy(s *totalmix.Service, from, into int) []controlChange {
	writes := []controlChange{}
	for _, c := range s.Controls("/mix/") {
		p := strings.Split(c.Address, "/") // "", mix, bus, source, destination, what
		if len(p) != 6 || p[4] != fmt.Sprint(from) || (p[5] != "fader" && p[5] != "balpan") {
			continue
		}
		target := fmt.Sprintf("/mix/%s/%s/%d/%s", p[2], p[3], into, p[5])
		value, ok := s.ControlValue(c.Address)
		before, known := s.ControlValue(target)
		if ok && known && value != before {
			writes = append(writes, controlChange{target, float64(before), float64(value)})
		}
	}
	sort.Slice(writes, func(i, j int) bool { return writes[i].Address < writes[j].Address })
	return writes
}

// findSceneNamed is how a person refers to a scene.
func findSceneNamed(s *totalmix.Service, name string) (desk.Scene, error) {
	desk.SceneMu.Lock()
	scenes, err := desk.LoadScenes()
	desk.SceneMu.Unlock()
	if err != nil {
		return desk.Scene{}, err
	}
	names, found := []string{}, []desk.Scene{}
	for _, scene := range scenes {
		if scene.Device != s.ID() {
			continue
		}
		names = append(names, scene.Name)
		if strings.EqualFold(scene.Name, name) {
			found = append(found, scene)
		}
	}
	switch len(found) {
	case 1:
		return found[0], nil
	case 0:
		return desk.Scene{}, fmt.Errorf("no scene called %q. There are: %s", name, strings.Join(names, ", "))
	}
	return desk.Scene{}, fmt.Errorf("%d scenes are called %q, use the console to pick one", len(found), name)
}

// deskTools are the mixer's tools beyond the everyday ones in mixerTools.
func deskTools(pick func(mcpArgs) (*totalmix.Service, error), has func(string) bool, channel, kind map[string]interface{}) []mcpTool {
	tools := []mcpTool{{
		Name:        "set_controls",
		Description: "Set several mixer settings at once, such as a whole EQ. Everything is checked first; nothing is written if one is wrong. Same limits as set_control.",
		Properties: map[string]interface{}{"confirm": mcpConfirm, "changes": mcpList("",
			map[string]interface{}{"address": mcpString("From find_controls."), "value": mcpNumber("")}, "address", "value")},
		Required: []string{"changes"},
		Run: func(a mcpArgs) (interface{}, error) {
			s, err := pick(a)
			if err != nil {
				return nil, err
			}
			list, err := a.list("changes")
			if err != nil {
				return nil, err
			}
			writes, asks := []controlChange{}, []string{}
			for _, one := range list {
				w, err := planControl(s, a, one)
				ask, err := mustAsk(err)
				if err != nil {
					return nil, fmt.Errorf("nothing was changed: %w", err)
				}
				if ask != "" {
					asks = append(asks, ask)
				}
				writes = append(writes, w)
			}
			if len(asks) > 0 {
				return nil, needsConfirm(strings.Join(asks, " "))
			}
			if _, err := desk.WriteAll(s, asWrites(writes)); err != nil {
				return nil, err
			}
			out := []string{}
			for _, w := range writes {
				out = append(out, fmt.Sprintf("%s: %v, was %v", w.Address, w.Value, w.Before))
			}
			return out, nil
		},
	}, {
		Name:        "rename_channel",
		Description: "Change a channel's name in TotalMix.",
		Properties:  map[string]interface{}{"channel": channel, "type": kind, "name": mcpString("The new name.")},
		Required:    []string{"channel", "name"},
		Run: func(a mcpArgs) (interface{}, error) {
			s, err := pick(a)
			if err != nil {
				return nil, err
			}
			ch, err := mcpChannel(s, a.text("channel"), a.text("type"))
			if err != nil {
				return nil, err
			}
			name := a.text("name")
			if name == "" || len(name) > 40 {
				return nil, fmt.Errorf("a name needs 1 to 40 characters")
			}
			return fmt.Sprintf("%s is now %s.", ch.Name, name), s.SetControl(fmt.Sprintf("/%s/%d/name", ch.Type, ch.Index), name)
		},
	}, {
		Name: "copy_submix",
		Description: "Make one output hear the same mix as another: copies the level and pan of everything routed to it. " +
			"The mix it replaces is kept as a scene called \"Before ...\".",
		Properties: map[string]interface{}{"from": mcpString("Output to copy."), "to": mcpString("Output that is overwritten."), "confirm": mcpConfirm},
		Required:   []string{"from", "to"},
		Run: func(a mcpArgs) (interface{}, error) {
			s, err := pick(a)
			if err != nil {
				return nil, err
			}
			from, err := mcpChannel(s, a.text("from"), "output")
			if err != nil {
				return nil, err
			}
			to, err := mcpChannel(s, a.text("to"), "output")
			if err != nil {
				return nil, err
			}
			writes := submixCopy(s, from.Index, to.Index)
			if from.Index == to.Index || len(writes) == 0 {
				return fmt.Sprintf("%s already has the same mix as %s.", to.Name, from.Name), nil
			}
			if err := confirmed(a, fmt.Sprintf("This replaces what is heard on %s with the mix of %s, %d values.", to.Name, from.Name, len(writes))); err != nil {
				return nil, err
			}
			desk.RecallMu.Lock()
			defer desk.RecallMu.Unlock()
			// Only what is about to change, so putting it back leaves every
			// other mix as it is by then.
			undo := desk.Scene{ID: desk.UndoSceneID, Name: "Before copying to " + to.Name, Device: s.ID(),
				Parts: []string{desk.SceneMix}, Saved: time.Now(), Values: map[string]float32{}}
			for _, w := range writes {
				undo.Values[w.Address] = float32(w.Before)
			}
			if err := desk.PutScene(undo); err != nil {
				return nil, fmt.Errorf("nothing was changed, the undo could not be saved: %w", err)
			}
			if _, err := desk.WriteAll(s, asWrites(writes)); err != nil {
				return nil, err
			}
			return fmt.Sprintf("%s now has the mix of %s. The scene %q puts it back.", to.Name, from.Name, undo.Name), nil
		},
	}, {
		Name:        "save_scene",
		Description: "Save the desk as it is now as an RMEdiy scene.",
		Properties: map[string]interface{}{"name": mcpString(""),
			"include": mcpString("outputs: level, mute, EQ and so on of every output. mix: every send. Left out, both.", "outputs", "mix")},
		Required: []string{"name"},
		Run: func(a mcpArgs) (interface{}, error) {
			s, err := pick(a)
			if err != nil {
				return nil, err
			}
			parts := []string{desk.SceneOutputs, desk.SceneMix}
			if one := a.text("include"); one != "" {
				parts = []string{one}
			}
			scene, _, err := desk.SaveScene(s, desk.Scene{Name: a.text("name"), Parts: parts})
			if err != nil {
				return nil, err
			}
			return fmt.Sprintf("Saved %s, %d values.", scene.Name, len(scene.Values)), nil
		},
	}, {
		Name:        "delete_scene",
		Description: "Delete one of RMEdiy's scenes. The desk does not change.",
		Properties:  map[string]interface{}{"name": mcpString(""), "confirm": mcpConfirm},
		Required:    []string{"name"},
		Run: func(a mcpArgs) (interface{}, error) {
			s, err := pick(a)
			if err != nil {
				return nil, err
			}
			scene, err := findSceneNamed(s, a.text("name"))
			if err != nil {
				return nil, err
			}
			if err := confirmed(a, fmt.Sprintf("The scene %q from %s cannot be brought back.", scene.Name, scene.Saved.Format("2 Jan 2006 15:04"))); err != nil {
				return nil, err
			}
			if _, err := desk.DeleteScene(s.ID(), scene.ID); err != nil {
				return nil, err
			}
			return "Deleted " + scene.Name + ".", nil
		},
	}, {
		Name: "desk_action",
		Description: "undo or redo TotalMix's last change; recall_volume sets the main out to its stored level; save_snapshot stores " +
			"the mix in the active snapshot; refresh reads every setting again; show_window and hide_window are TotalMix's own window. " +
			"Needs TotalMix FX 2.1.",
		Properties: map[string]interface{}{"confirm": mcpConfirm,
			"action": mcpString("", "undo", "redo", "recall_volume", "save_snapshot", "refresh", "show_window", "hide_window")},
		Required: []string{"action"},
		Run: func(a mcpArgs) (interface{}, error) {
			s, err := pick(a)
			if err != nil {
				return nil, err
			}
			address, value, ask := "", float32(1), ""
			switch action := a.text("action"); action {
			case "undo", "redo":
				address, ask = "/"+action, "TotalMix does not say what "+action+" will change; it can change levels."
			case "recall_volume":
				address, ask = "/controlroom/recall", "This sets the main out to its stored level."
				if v, ok := s.ControlValue("/controlroom/recallvolume"); ok {
					ask = fmt.Sprintf("This sets the main out to %.1f dB.", v)
				}
			case "save_snapshot":
				address, ask = "/snapshot/save", "This overwrites the active snapshot in TotalMix."
			case "refresh":
				s.RequestRefresh("mcp")
				return "Asked TotalMix for every setting.", nil
			case "show_window":
				address = "/showwindow"
			case "hide_window":
				address, value = "/showwindow", 0
			default:
				return nil, fmt.Errorf("no action called %q", action)
			}
			if ask != "" {
				if err := confirmed(a, ask); err != nil {
					return nil, err
				}
			}
			return "Sent " + a.text("action") + ". TotalMix does not confirm it.", s.Send(address, value)
		},
	}, {
		Name:        "load_layout",
		Description: "Load one of TotalMix's channel layout presets, which decide which channels are shown." + slotNote("The user's names", "layout"),
		Properties:  map[string]interface{}{"number": mcpInteger("", 1, 8), "confirm": mcpConfirm},
		Required:    []string{"number"},
		Run: func(a mcpArgs) (interface{}, error) {
			s, err := pick(a)
			if err != nil {
				return nil, err
			}
			n, err := a.whole("number", 1, 8)
			if err != nil {
				return nil, err
			}
			if err := confirmed(a, "Channels the layout hides may no longer be controlled from here."); err != nil {
				return nil, err
			}
			return fmt.Sprintf("Sent layout %s. TotalMix does not confirm it.", s.SlotNamed("layout", n)), s.Send(fmt.Sprintf("/layout/load/%d", n), float32(1))
		},
	}}

	roles := []string{}
	for role, r := range roomRoles {
		if has(r[0]) {
			roles = append(roles, role)
		}
	}
	sort.Strings(roles)
	if len(roles) > 0 {
		tools = append(tools, mcpTool{
			Name:        "assign_output",
			Description: "Choose which channel the control room uses as main, main B, phones, cue, talkback or external input.",
			Properties: map[string]interface{}{"role": mcpString("", roles...),
				"channel": mcpString("An output, or an input for talkback and external_input. \"none\" to clear."), "confirm": mcpConfirm},
			Required: []string{"role", "channel"},
			Run: func(a mcpArgs) (interface{}, error) {
				s, err := pick(a)
				if err != nil {
					return nil, err
				}
				role := roomRoles[a.text("role")]
				if _, ok := s.ControlValue(role[0]); !ok {
					return nil, fmt.Errorf("no control room assignment called %q", a.text("role"))
				}
				index, name := -1, "none"
				if !strings.EqualFold(a.text("channel"), "none") {
					ch, err := mcpChannel(s, a.text("channel"), role[1])
					if err != nil {
						return nil, err
					}
					index, name = ch.Index, ch.Name
				}
				if strings.HasPrefix(a.text("role"), "main") {
					if err := confirmed(a, fmt.Sprintf("Volume, dim and mono will then act on %s instead.", name)); err != nil {
						return nil, err
					}
				}
				return fmt.Sprintf("%s: %s.", a.text("role"), name), s.SetControl(role[0], float64(index))
			},
		})
	}

	presets := []string{}
	for _, fx := range []string{"reverb", "echo"} {
		if has("/" + fx + "/enable") {
			presets = append(presets, fx)
		}
	}
	for name := range channelPresets {
		presets = append(presets, name)
	}
	sort.Strings(presets)
	return append(tools, mcpTool{
		Name: "load_preset",
		Description: "Load a numbered preset from TotalMix's own preset lists. eq, dynamics and room_eq need a channel." +
			slotNote("EQ", "eq") + slotNote("Dynamics", "dynamics") + slotNote("Room EQ", "roomeq") + slotNote("Reverb", "reverb") + slotNote("Echo", "echo"),
		Properties: map[string]interface{}{"what": mcpString("", presets...), "number": mcpInteger("As counted in TotalMix's list.", 1, 128),
			"channel": channel, "type": kind, "confirm": mcpConfirm},
		Required: []string{"what", "number"},
		Run: func(a mcpArgs) (interface{}, error) {
			s, err := pick(a)
			if err != nil {
				return nil, err
			}
			n, err := a.whole("number", 1, 128)
			if err != nil {
				return nil, err
			}
			what, on := a.text("what"), ""
			base, slot := "/"+what, what
			if block, ok := channelPresets[what]; ok {
				ch, err := mcpChannel(s, a.text("channel"), a.text("type"))
				if err != nil {
					return nil, err
				}
				base, on, slot = fmt.Sprintf("/%s/%d/%s", ch.Type, ch.Index, block), " of "+ch.Name, block
			}
			if _, ok := s.ControlValue(base + "/enable"); !ok {
				return nil, fmt.Errorf("there is no %s%s", what, on)
			}
			if err := confirmed(a, fmt.Sprintf("Preset %s replaces the %s settings%s.", s.SlotNamed(slot, n), what, on)); err != nil {
				return nil, err
			}
			return fmt.Sprintf("Sent %s preset %s%s. TotalMix does not say whether it exists.", what, s.SlotNamed(slot, n), on), s.Send(base+"/loadpreset", float32(n))
		},
	})
}

/* ---- the ADI-2 ----------------------------------------------------------- */

func adiMoreTools(plan func(a, one mcpArgs) (adiChange, error)) []mcpTool {
	return []mcpTool{{
		Name:        "set_adi_many",
		Description: "Change several ADI-2 settings at once, such as an EQ. Everything is checked first; nothing is written if one is wrong.",
		Properties: map[string]interface{}{"confirm": mcpConfirm, "changes": mcpList("", map[string]interface{}{
			"section": mcpString(""), "setting": mcpString("As adi_settings names it."), "value": adiValueSchema}, "section", "setting", "value")},
		Required: []string{"changes"},
		Run: func(a mcpArgs) (interface{}, error) {
			list, err := a.list("changes")
			if err != nil {
				return nil, err
			}
			changes, asks := []adiChange{}, []string{}
			for _, one := range list {
				c, err := plan(a, one)
				ask, err := mustAsk(err)
				if err != nil {
					return nil, fmt.Errorf("nothing was changed: %w", err)
				}
				if ask != "" {
					asks = append(asks, ask)
				}
				changes = append(changes, c)
			}
			if len(asks) > 0 {
				return nil, needsConfirm(strings.Join(asks, " "))
			}
			out := []string{}
			for i, c := range changes {
				if err := adi.SendCommand(c.Param.Address, c.Param.Index, c.Raw); err != nil {
					return nil, fmt.Errorf("stopped after %d of %d, at %s: %w", i, len(changes), c.What, err)
				}
				out = append(out, c.String())
				time.Sleep(20 * time.Millisecond)
			}
			return out, nil
		},
	}, {
		Name: "meter_colour",
		Description: "The ADI-2's meter colour and what controls it. Without arguments, reports both. " +
			"Source: manual keeps the chosen colour, screen follows the display, signalrgb follows SignalRGB, pulse cycles.",
		Properties: map[string]interface{}{"colour": mcpString("Also switches the source to manual.", metercolor.Names...),
			"source": mcpString("", config.RGBSourceManual, config.RGBSourceScreen, config.RGBSourceSignalRGB, config.RGBSourcePulse)},
		Run: func(a mcpArgs) (interface{}, error) {
			raw, ok := adi.StatusValue(12, 33)
			if !ok {
				return nil, fmt.Errorf("this ADI-2 does not report a meter colour")
			}
			colour, source := a.text("colour"), a.text("source")
			if colour == "" && source == "" {
				return map[string]interface{}{"colour": metercolor.Name(raw), "source": config.Current().Sync.RGB.ColourSource()}, nil
			}
			index := -1
			for i, name := range metercolor.Names {
				if strings.EqualFold(name, colour) {
					index = i
				}
			}
			if colour != "" {
				if index < 0 {
					return nil, fmt.Errorf("the colours are %s", strings.Join(metercolor.Names, ", "))
				}
				if source != "" && source != config.RGBSourceManual {
					return nil, fmt.Errorf("a fixed colour needs the source manual")
				}
				source = config.RGBSourceManual
			}
			if source != config.Current().Sync.RGB.ColourSource() {
				if err := metercolor.Sync.SetSource(source); err != nil {
					return nil, err
				}
				if source == config.RGBSourceScreen {
					if err := metercolor.Sync.Switch(true); err != nil {
						return nil, err
					}
				}
			}
			if index < 0 {
				return "Meter colour source: " + source + ".", nil
			}
			return "Meter colour: " + metercolor.Names[index] + ".", adi.SendCommand(12, 33, index)
		},
	}}
}

/* ---- everything else ------------------------------------------------------ */

func deviceTools() []mcpTool {
	tools := []mcpTool{{
		Name:        "detect_devices",
		Description: "Look again for an ADI-2 and for converters on MADI. Takes a few seconds. Changes no settings.",
		Run: func(mcpArgs) (interface{}, error) {
			adi := adi.Discover(true)
			madi.Rescan()
			return map[string]interface{}{"adi_2": adi.Detail, "madi": madi.LastMADIScan().Detail, "devices": devices.List()}, nil
		},
	}}
	if len(madi.LastMADIScan().Devices) == 0 && len(rmenet.List()) == 0 {
		return tools
	}
	return append(tools, mcpTool{
		Name: "converters", ReadOnly: true,
		Description: "The RME converters reached over MADI or the network: their settings, clock and lock state, and levels where the model sends them. Read only.",
		Run: func(mcpArgs) (interface{}, error) {
			out := []map[string]interface{}{}
			for _, d := range madi.LastMADIScan().Devices {
				row := map[string]interface{}{"model": d.Model, "port": d.PortName}
				switch {
				case d.State != nil:
					row["state"] = d.State
				case d.State8QS != nil:
					row["state"] = d.State8QS
				case d.Report != nil:
					row["state"] = d.Report
				default:
					row["state"] = "RMEdiy cannot read this model's settings"
				}
				if first, last, ok := madi.MADIChannelBlock(d.ModelID, d.DeviceID); ok {
					row["madi_channels"] = fmt.Sprintf("%d-%d", first, last)
				}
				if l, ok := madi.MADILevelsFor(d); ok {
					row["levels_dbfs"] = map[string]interface{}{"analog_in": l.AD, "analog_out": l.DA}
					if d.ModelID != converters.ModelOctaMic {
						row["levels_note"] = "steps, not exact: the unit only says which range a level is in"
					}
				}
				out = append(out, row)
			}
			for _, u := range rmenet.List() {
				row := map[string]interface{}{"model": u.Name, "address": u.Host, "answers": u.Online}
				if u.Report != nil {
					row["state"] = u.Report
				}
				out = append(out, row)
			}
			return out, nil
		},
	})
}
