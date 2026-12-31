package main

import (
	"fmt"

	"github.com/n00bmax/RMEdiy/internal/adi"
	"github.com/n00bmax/RMEdiy/internal/config"
)

// Rich parameter metadata for the ADI-2 family, transcribed from RME's own
// MIDI table (static/MIDITable_ADI-2_261030.ods).
//
// The older `Parameters` map carries raw wire ranges only, which is why the
// console could do no better than render every parameter as a number box. The
// table here adds what a control surface actually needs: the display scale,
// the unit, the step, and which group a parameter belongs to - so a volume
// becomes a dB fader, a mute becomes a toggle, and the five EQ bands can be
// drawn as a response curve.
//
// Scale is the factor between the wire value and the displayed one:
// raw = display * Scale + Offset. RME sends every value as a count of its increment
// ("-1.5dB Gain EQ gives send value -3"), so a gain with a 0.5 dB step has a
// scale of 2, Width and Balance (0.01) of 100, Q (0.1) of 10, and frequencies
// are whole Hz. Volume is the one exception: its step is 0.5 dB but it is sent
// in tenths.

// halfDB is the wire scale of every gain with a 0.5 dB step.
const halfDB = 2

type ParamKind string

const (
	KindEnum   ParamKind = "enum"
	KindToggle ParamKind = "toggle"
	KindNumber ParamKind = "number"
)

// ParamMeta describes one parameter in display units.
type ParamMeta struct {
	Address int       `json:"address"`
	Index   int       `json:"index"`
	Name    string    `json:"name"`
	Kind    ParamKind `json:"kind"`
	Group   string    `json:"group"`
	Min     float64   `json:"min"`
	Max     float64   `json:"max"`
	Step    float64   `json:"step"`
	Scale   float64   `json:"scale"`
	// Offset is where a list starts when that is not 0. Display values always
	// count from the first option.
	Offset  int      `json:"offset,omitempty"`
	Unit    string   `json:"unit"`
	Default float64  `json:"default"`
	Options []string `json:"options,omitempty"`
	// Band is 1..5 for an EQ band parameter, 0 otherwise. Bass and treble use
	// 6 and 7 so the console can lay them out alongside the bands.
	Band int `json:"band,omitempty"`
	// Role is "gain", "freq", "q" or "type" for EQ parameters, so the console
	// can assemble a band without string matching on the name.
	Role string `json:"role,omitempty"`
}

// Display converts a wire value to display units.
func (p ParamMeta) Display(raw int) float64 {
	if p.Scale == 0 {
		return float64(raw - p.Offset)
	}
	return float64(raw-p.Offset) / p.Scale
}

// Raw converts a display value back to the wire.
func (p ParamMeta) Raw(display float64) int {
	if p.Scale == 0 {
		return int(display) + p.Offset
	}
	return int(display*p.Scale+sign(display)*0.5) + p.Offset
}

func sign(value float64) float64 {
	if value < 0 {
		return -1
	}
	return 1
}

// ADISection groups the parameter addresses the way ADI-2 Remote does.
type ADISection struct {
	Address int    `json:"address"`
	Name    string `json:"name"`
	Kind    string `json:"kind"` // channel | eq | device
	// EQLeft and EQRight are the addresses carrying this channel's EQ.
	EQLeft  int `json:"eq_left,omitempty"`
	EQRight int `json:"eq_right,omitempty"`
	// Channel is the owning channel address for an EQ section.
	Channel int `json:"channel,omitempty"`
}

// adiSections follows RME's parameter transfer map: each audio channel has a
// channel address plus a left and right EQ address.
var adiSections = []ADISection{
	{Address: 0, Name: "Input", Kind: "channel", EQLeft: 1, EQRight: 2},
	{Address: 1, Name: "Input EQ L", Kind: "eq", Channel: 0},
	{Address: 2, Name: "Input EQ R", Kind: "eq", Channel: 0},
	{Address: 3, Name: "Line Out", Kind: "channel", EQLeft: 4, EQRight: 5},
	{Address: 4, Name: "Line Out EQ L", Kind: "eq", Channel: 3},
	{Address: 5, Name: "Line Out EQ R", Kind: "eq", Channel: 3},
	{Address: 6, Name: "Phones 1/2", Kind: "channel", EQLeft: 7, EQRight: 8},
	{Address: 7, Name: "Phones 1/2 EQ L", Kind: "eq", Channel: 6},
	{Address: 8, Name: "Phones 1/2 EQ R", Kind: "eq", Channel: 6},
	{Address: 9, Name: "Phones 3/4", Kind: "channel", EQLeft: 10, EQRight: 11},
	{Address: 10, Name: "Phones 3/4 EQ L", Kind: "eq", Channel: 9},
	{Address: 11, Name: "Phones 3/4 EQ R", Kind: "eq", Channel: 9},
	{Address: 12, Name: "Device", Kind: "device"},
}

func enum(index int, name, group string, def int, options ...string) ParamMeta {
	return ParamMeta{Index: index, Name: name, Kind: KindEnum, Group: group,
		Min: 0, Max: float64(len(options) - 1), Step: 1, Scale: 1,
		Default: float64(def), Options: options}
}

func toggle(index int, name, group string, def int) ParamMeta {
	return ParamMeta{Index: index, Name: name, Kind: KindToggle, Group: group,
		Min: 0, Max: 1, Step: 1, Scale: 1, Default: float64(def)}
}

func number(index int, name, group string, min, max, step, scale, def float64, unit string) ParamMeta {
	return ParamMeta{Index: index, Name: name, Kind: KindNumber, Group: group,
		Min: min, Max: max, Step: step, Scale: scale, Default: def, Unit: unit}
}

// inputChannelParams is address 0. These were missing entirely before, which
// is why the Input section of the console had nothing in it.
var inputChannelParams = []ParamMeta{
	enum(1, "Ref Level", "Input", 2, "+4 dBu", "+13 dBu", "+19 dBu", "+24 dBu"),
	toggle(2, "Auto Ref Level", "Input", 0),
	number(3, "Trim Gain Left", "Input", 0, 6, 0.5, halfDB, 0, "dB"),
	number(4, "Trim Gain Right", "Input", 0, 6, 0.5, halfDB, 0, "dB"),
	enum(5, "Phase Invert", "Input", 0, "OFF", "Both", "Left", "Right"),
	toggle(6, "M/S-Proc", "Input", 0),
	enum(7, "AD Filter", "Input", 2, "SD Sharp", "SD Slow", "Sharp", "Slow"),
	toggle(8, "Dual EQ", "Input", 0),
	enum(9, "AD Conversion", "Input", 0, "PCM", "DSD"),
	enum(10, "DC Filter", "Input", 0, "Auto", "ADC", "RME", "none"),
	enum(11, "RIAA Mode", "Input", 0, "OFF", "+14 dB", "+20 dB", "+26 dB", "+32 dB", "+38 dB"),
	toggle(12, "RIAA Mono Bass", "Input", 0),
	enum(13, "Bal. Impedance", "Input", 0, "94 k", "47 k"),
}

// outputChannelParams covers Line Out and both Phones pairs (addresses 3, 6, 9).
var outputChannelParams = []ParamMeta{
	enum(1, "Source", "Routing", 0, "Auto", "AES", "SPDIF", "Analog", "USB 1/2", "USB 3/4"),
	enum(2, "Ref Level", "Routing", 2, "+4 dBu", "+13 dBu", "+19 dBu", "+24 dBu"),
	toggle(3, "Auto Ref Level", "Routing", 1),
	enum(4, "Mono", "Stereo", 0, "OFF", "ON", "to Left"),
	number(5, "Width", "Stereo", -1, 1, 0.01, 100, 1, ""),
	toggle(6, "M/S-Proc", "Stereo", 0),
	enum(7, "Polarity", "Stereo", 0, "OFF", "Both", "Left", "Right"),
	number(8, "Crossfeed", "Stereo", 0, 5, 1, 1, 0, ""),
	enum(9, "DA Filter", "Conversion", 2, "SD Sharp", "SD Slow", "Sharp", "Slow", "NOS", "SD LD"),
	enum(10, "De-Emphasis", "Conversion", 0, "Auto", "ON", "OFF"),
	toggle(11, "Dual EQ", "Conversion", 0),
	number(12, "Volume", "Volume", -114.5, 6, 0.5, 10, -10, "dB"),
	toggle(13, "Lock Volume", "Volume", 0),
	number(14, "Balance", "Volume", -1, 1, 0.01, 100, 0, ""),
	toggle(15, "Mute", "Volume", 0),
	toggle(16, "Dim", "Volume", 0),
	enum(17, "Loopback to USB", "Routing", 0, "OFF",
		"pre FX to 1/2", "post FX to 1/2", "post 1/2 -6dB",
		"pre FX to 3/4", "post FX to 3/4", "post 3/4 -6dB",
		"pre FX to 5/6", "post FX to 5/6", "post 5/6 -6dB"),
	enum(18, "Dig. DC Protection", "Conversion", 2, "OFF", "ON", "Filter"),
	enum(19, "Rear TRS Source", "Routing", 0, "Line 1/2", "Ph. 3/4"),
	toggle(20, "Loudness Enable", "Loudness", 0),
	number(21, "Loudness Bass Gain", "Loudness", 1, 10, 0.5, halfDB, 7, "dB"),
	number(22, "Loudness Treble Gain", "Loudness", 1, 10, 0.5, halfDB, 7, "dB"),
	number(23, "Low Vol Ref", "Loudness", -90, -20, 0.5, halfDB, -30, "dB"),
}

// eqBand builds the four parameters of one band. Band 4 and 5 have a narrower
// Q range than bands 1 to 3 and start at 200 Hz, and band 5 has no high-pass type.
func eqBand(band, base int, types []string, minFreq, maxQ, defFreq float64) []ParamMeta {
	group := fmt.Sprintf("Band %d", band)
	params := []ParamMeta{}
	if types != nil {
		p := enum(base, group+" Type", group, 1, types...)
		p.Band, p.Role = band, "type"
		params = append(params, p)
		base++
	}
	gain := number(base, group+" Gain", group, -12, 12, 0.5, halfDB, 0, "dB")
	gain.Band, gain.Role = band, "gain"
	freq := number(base+1, group+" Freq", group, minFreq, 20000, 1, 1, defFreq, "Hz")
	freq.Band, freq.Role = band, "freq"
	q := number(base+2, group+" Q", group, 0.5, maxQ, 0.1, 10, 1, "")
	q.Band, q.Role = band, "q"
	return append(params, gain, freq, q)
}

// eqPresetNames is the EQ Preset Select list. Selecting an entry loads it.
func eqPresetNames(rumble bool) []string {
	names := []string{"Manual", "Temp"}
	for i := 1; i <= 20; i++ {
		names = append(names, fmt.Sprintf("Preset %d", i))
	}
	names = append(names, "clear")
	if rumble {
		names = append(names, "rumble")
	}
	return names
}

var eqParams = func() []ParamMeta {
	params := []ParamMeta{
		toggle(2, "EQ Enable", "EQ", 0),
	}
	peak := []string{"Peak", "Shelf", "Hi Pass", "Hi Cut"}
	params = append(params, eqBand(1, 3, peak, 20, 9.9, 100)...)
	params = append(params, eqBand(2, 7, nil, 20, 9.9, 500)...)
	params = append(params, eqBand(3, 10, nil, 20, 9.9, 1000)...)
	params = append(params, eqBand(4, 13, nil, 200, 5.0, 5000)...)
	params = append(params, eqBand(5, 16, []string{"Peak", "Shelf", "Hi Cut"}, 200, 5.0, 10000)...)

	// Bass and treble shelves share the band layout, numbered 6 and 7 so the
	// console can show them beside the bands.
	bassGain := number(21, "Bass Gain", "Bass/Treble", -12, 12, 0.5, halfDB, 0, "dB")
	bassGain.Band, bassGain.Role = 6, "gain"
	bassFreq := number(22, "Bass Freq", "Bass/Treble", 20, 150, 1, 1, 85, "Hz")
	bassFreq.Band, bassFreq.Role = 6, "freq"
	bassQ := number(23, "Bass Q", "Bass/Treble", 0.5, 1.5, 0.1, 10, 0.9, "")
	bassQ.Band, bassQ.Role = 6, "q"

	trebleGain := number(24, "Treble Gain", "Bass/Treble", -12, 12, 0.5, halfDB, 0, "dB")
	trebleGain.Band, trebleGain.Role = 7, "gain"
	trebleFreq := number(25, "Treble Freq", "Bass/Treble", 3000, 10000, 1, 1, 6500, "Hz")
	trebleFreq.Band, trebleFreq.Role = 7, "freq"
	trebleQ := number(26, "Treble Q", "Bass/Treble", 0.5, 1.5, 0.1, 10, 0.7, "")
	trebleQ.Band, trebleQ.Role = 7, "q"

	params = append(params,
		toggle(20, "Bass/Treble Enable", "Bass/Treble", 1),
		bassGain, bassFreq, bassQ, trebleGain, trebleFreq, trebleQ,
		toggle(27, "Load B/T with Preset", "Preset", 0),
		enum(28, "EQ Preset Select", "Preset", 0, eqPresetNames(false)...),
	)
	return params
}()

var deviceParams = []ParamMeta{
	enum(1, "Mute Line vs.", "Behaviour", 1, "OFF", "vs. Phones", "Toggle Ph/Line", "Toggle plugged"),
	enum(2, "Auto Standby", "Behaviour", 0, "OFF", "30min", "1h", "2h", "4h"),
	toggle(3, "DSD Detection", "DSD", 1),
	enum(4, "DSD Filter", "DSD", 0, "50 kHz", "150 kHz"),
	toggle(5, "DSD Direct (Line)", "DSD", 0),
	enum(6, "Basic Mode", "Behaviour", 0, "Auto", "AD/DA", "USB", "Preamp", "Dig Thru", "DAC"),
	enum(7, "Digital Out Source", "Routing", 0, "Default", "Main Out"),
	toggle(8, "Dual Phones", "Behaviour", 0),
	enum(9, "Bal. TRS Phones Mode", "Behaviour", 0, "OFF", "ON", "Auto"),
	enum(10, "Toggle Phones/Line", "Behaviour", 0, "OFF", "Ph 1/2", "Ph 3/4", "1/2+3/4", "all plugged", "Line/Digit."),
	toggle(11, "Mute Line vs. PH 1/2", "Behaviour", 1),
	toggle(12, "Mute Line vs. PH 3/4", "Behaviour", 1),
	enum(15, "Clock Source", "Clock", 0, "Auto", "INT", "AES", "SPDIF"),
	enum(16, "Sample Rate", "Clock", 1, "44.1 kHz", "48 kHz", "88.2 kHz", "96 kHz",
		"176.4 kHz", "192 kHz", "352.8 kHz", "384 kHz", "705.6 kHz", "768 kHz"),
	enum(22, "IR Key 5", "Keys", 48, adi.KeyActionsPro...),
	enum(23, "IR Key 6", "Keys", 49, adi.KeyActionsPro...),
	enum(24, "IR Key 7", "Keys", 51, adi.KeyActionsPro...),
	enum(25, "Remap Keys", "Keys", 2, "OFF", "ON", "IR-Remote"),
	enum(26, "VOL Key (1)", "Keys", 50, adi.KeyActionsPro...),
	enum(27, "I/O Key (2)", "Keys", 47, adi.KeyActionsPro...),
	enum(28, "EQ Key (3)", "Keys", 52, adi.KeyActionsPro...),
	enum(29, "SETUP Key (4)", "Keys", 41, adi.KeyActionsPro...),
	enum(32, "Display Mode", "Display", 0, "Default", "Dark"),
	enum(33, "Meter Color", "Display", 0, "Green", "Cyan", "Amber", "Monochrome", "Red", "Orange"),
	enum(34, "Hor. Meter", "Display", 0, "Post-FX", "Pre-FX", "Dual", "Post-FX dBu"),
	toggle(35, "AutoDark Mode", "Display", 0),
	toggle(36, "Show Vol. Screen", "Display", 1),
	enum(37, "Lock UI", "Keys", 0, "OFF", "Remote", "Keys", "Keys+Rem."),
	enum(40, "SPDIF Input", "Digital", 0, "Auto", "Coax", "Optical"),
	enum(41, "SRC Mode", "Digital", 2, "OFF", "AES In", "SPDIF In"),
	enum(42, "SRC Gain dig.", "Digital", 0, "0 dB", "-3 dB"),
	enum(43, "Optical Out Source", "Digital", 0, "SPDIF", "ADAT"),
	toggle(62, "Load Volume", "Behaviour", 0),
}

// The output Source list depends on the device and its Basic Mode. RME's
// table gives two for the ADI-2 Pro, and they are not a prefix of each other -
// index 3 is "Analog" in one and "Optical" in the other, so picking the wrong
// list silently mislabels the setting. The console showing Optical while the
// API said Analog is exactly that.
var (
	sourceOptionsNormal = []string{"Auto", "AES", "SPDIF", "Analog", "USB 1/2", "USB 3/4"}
	sourceOptionsDAC    = []string{"Auto", "AES", "SPDIF c", "Optical", "Analog", "USB 1/2", "USB 3/4"}
	sourceOptionsEX     = []string{"Auto", "AES", "SPDIF", "Analog", "USB 1/2", "USB 3/4", "ADAT 3/4"}
	sourceOptionsADIDAC = []string{"Auto", "SPDIF coax", "Optical", "USB", "USB (Rec coax)", "USB (Rec opt.)"}
)

// basicModeDAC is the "DAC" entry of device parameter 12.6.
const basicModeDAC = 5

// sourceOptionsFor picks the list that matches the device and its current
// Basic Mode, which is read from live device state rather than assumed.
func sourceOptionsFor() []string {
	if config.Current().ADI.ID == adi.DAC {
		return sourceOptionsADIDAC
	}
	if values, ok := statusAddress(12); ok {
		if mode, ok := values[6]; ok && mode == basicModeDAC {
			return sourceOptionsDAC
		}
	}
	if adiIsEX(config.Current().ADI.ID) {
		return sourceOptionsEX
	}
	return sourceOptionsNormal
}

// resolveParam fits one parameter to the connected model. The three units
// share a parameter map but not its contents: the same index can carry a
// different list, or not exist at all. False means the unit does not have it.
func resolveParam(p ParamMeta, id adi.DeviceID) (ParamMeta, bool) {
	list := func(def int, options ...string) {
		p.Options = options
		p.Max = float64(len(options) - 1)
		p.Default = float64(def)
	}
	// se is any ADI-2/4; ex is the EX alone, whose input side differs again.
	dac, se, ex := id == adi.DAC, id == adi.Pro24, adiIsEX(id)

	switch p.Address {
	case 0:
		switch p.Index {
		case 1:
			switch {
			case ex:
				// Sent as -6..4. Below +1 dBu it is digital gain.
				list(8, "-35 dBu", "-29 dBu", "-23 dBu", "-17 dBu", "-11 dBu", "-5 dBu",
					"+1 dBu", "+7 dBu", "+13 dBu", "+19 dBu", "+24 dBu")
				p.Offset = -6
			case se:
				list(2, "+1 dBu", "+7 dBu", "+13 dBu", "+19 dBu", "+24 dBu")
			}
		case 10:
			switch {
			case ex:
				list(0, "ADC", "RME", "none")
			case se:
				list(0, "RME", "none")
			}
		case 11: // RIAA Mode
			if ex {
				list(0, "OFF", "0 dB", "+14 dB", "+20 dB", "+26 dB", "+32 dB", "+38 dB")
			}
			return p, se
		case 12: // RIAA Mono Bass
			return p, se
		case 13: // Bal. Impedance
			return p, ex
		}
	case 3, 6, 9:
		// The DAC's IEM output has one fixed level, -3 dBu (its manual, 12.1).
		if dac && p.Address == 9 && (p.Index == 2 || p.Index == 3) {
			return p, false
		}
		switch p.Index {
		case 1:
			list(0, sourceOptionsFor()...)
		case 2:
			switch {
			case p.Address != 3 && se:
				list(1, "IEM", "Lo-Power", "Hi-Power")
			case p.Address != 3:
				list(0, "Lo-Power", "Hi-Power")
			case dac:
				list(2, "-5 dBu", "+1 dBu", "+7 dBu", "+13 dBu")
			case se:
				list(1, "+1 dBu", "+7 dBu", "+13 dBu", "+19 dBu", "+24 dBu")
			}
		case 9:
			switch {
			case se:
				list(2, "SD Sharp", "SD Slow", "Sharp", "Slow", "SD LD", "Brickwall", "NOS")
			case dac:
				list(0, "SD Sharp", "SD Slow", "Sharp", "Slow", "NOS", "SD LD", "Brickwall")
			default:
				p.Default = 0
			}
		case 17:
			if dac {
				list(0, "OFF", "pre FX", "post FX", "post -6dB")
			}
		case 19: // Rear TRS Source
			return p, se
		}
	case 12:
		switch p.Index {
		case 1: // Mute Line vs.
			return p, dac
		case 5: // DSD Direct
			return p, !se
		case 62: // Load Volume, on newer firmware only
			_, reported := statusValue(12, 62)
			return p, reported
		case 6, 7, 8, 9, 10, 11, 12, 40, 41, 42, 43:
			return p, !dac
		case 15:
			if dac {
				list(0, "Auto", "INT", "SPDIF c", "Optical")
			}
		case 22, 23, 24, 26, 27, 28, 29:
			var defaults map[int]int
			switch {
			case dac:
				if p.Index < 26 {
					return p, false
				}
				defaults = map[int]int{26: 10, 27: 13, 28: 19, 29: 20}
				list(defaults[p.Index], adi.KeyActionsDAC...)
			case se:
				defaults = map[int]int{26: 51, 27: 48, 28: 53, 29: 42, 22: 49, 23: 50, 24: 52}
				list(defaults[p.Index], adi.KeyActionsSE...)
			}
		}
	default:
		// The switches, Bass/Treble and the presets belong to both sides and
		// are on the left address only. A Pro has no Bass/Treble on its input.
		shared := p.Index == 2 || p.Index >= 20
		if shared && (p.Address == 2 || p.Address == 5 || p.Address == 8 || p.Address == 11) {
			return p, false
		}
		if p.Address == 1 && p.Index >= 20 && p.Index <= 26 && !se {
			_, reported := statusValue(1, p.Index)
			return p, reported
		}
		if p.Index == 28 && se {
			list(0, eqPresetNames(true)...)
		}
	}
	return p, true
}

// ModelForDevice returns the parameter model of the connected unit.
func ModelForDevice() map[int][]ParamMeta {
	id := config.Current().ADI.ID
	resolved := make(map[int][]ParamMeta, len(adiModel.Params))
	for address, params := range adiModel.Params {
		kept := make([]ParamMeta, 0, len(params))
		for _, p := range params {
			if p, ok := resolveParam(p, id); ok {
				kept = append(kept, p)
			}
		}
		resolved[address] = kept
	}
	return resolved
}

// adiParameters is the same table in wire units, for the terminal UI and the
// raw endpoints. It is derived so that the two can never disagree.
func adiParameters() map[int]map[int]Parameter {
	out := map[int]map[int]Parameter{}
	for address, params := range ModelForDevice() {
		out[address] = make(map[int]Parameter, len(params))
		for _, p := range params {
			out[address][p.Index] = Parameter{
				ParameterKey: ParameterKey{Index: p.Index, Name: p.Name},
				Min:          p.Raw(p.Min), Max: p.Raw(p.Max),
				Default: p.Raw(p.Default), Increment: p.Raw(p.Step),
				Options: p.Options,
			}
		}
	}
	return out
}

// adiModel is the metadata served to clients, built once.
var adiModel = buildADIModel()

type ADIModel struct {
	Sections []ADISection          `json:"sections"`
	Params   map[int][]ParamMeta   `json:"params"`
	Lookup   map[string]*ParamMeta `json:"-"`
}

func buildADIModel() ADIModel {
	model := ADIModel{
		Sections: adiSections,
		Params:   map[int][]ParamMeta{},
		Lookup:   map[string]*ParamMeta{},
	}
	assign := func(address int, source []ParamMeta) {
		params := make([]ParamMeta, len(source))
		copy(params, source)
		for i := range params {
			params[i].Address = address
		}
		model.Params[address] = params
		for i := range params {
			model.Lookup[fmt.Sprintf("%d.%d", address, params[i].Index)] = &model.Params[address][i]
		}
	}
	for _, section := range adiSections {
		switch {
		case section.Address == 0:
			assign(section.Address, inputChannelParams)
		case section.Kind == "channel":
			assign(section.Address, outputChannelParams)
		case section.Kind == "eq":
			assign(section.Address, eqParams)
		case section.Kind == "device":
			assign(section.Address, deviceParams)
		}
	}
	return model
}

// LookupParam returns the metadata for one address and index on the connected
// unit, or false when that unit does not have the parameter.
func LookupParam(address, index int) (ParamMeta, bool) {
	meta, ok := adiModel.Lookup[fmt.Sprintf("%d.%d", address, index)]
	if !ok {
		return ParamMeta{}, false
	}
	return resolveParam(*meta, config.Current().ADI.ID)
}
