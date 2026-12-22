package main

import "fmt"

// Rich parameter metadata for the ADI-2 family, transcribed from RME's own
// MIDI table (static/MIDITable_ADI-2_230930.ods, parsed into
// static/ods_sheets/).
//
// The older `Parameters` map carries raw wire ranges only, which is why the
// console could do no better than render every parameter as a number box. The
// table here adds what a control surface actually needs: the display scale,
// the unit, the step, and which group a parameter belongs to - so a volume
// becomes a dB fader, a mute becomes a toggle, and the five EQ bands can be
// drawn as a response curve.
//
// Scale is the factor between the wire value and the displayed one:
// raw = display * Scale. Volume is sent in tenths of a dB, Width and Balance
// in hundredths, EQ gain and Q in tenths, frequencies as whole Hz.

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
	Unit    string    `json:"unit"`
	Default float64   `json:"default"`
	Options []string  `json:"options,omitempty"`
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
		return float64(raw)
	}
	return float64(raw) / p.Scale
}

// Raw converts a display value back to the wire.
func (p ParamMeta) Raw(display float64) int {
	if p.Scale == 0 {
		return int(display)
	}
	return int(display*p.Scale + sign(display)*0.5)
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
	enum(1, "Ref Level", "Input", 2, "+4 dBu", "+13 dBu", "+19 dBu", "+24 dBu", "Lo Gain"),
	toggle(2, "Auto Ref Level", "Input", 0),
	number(3, "Trim Gain Left", "Input", 0, 6, 0.5, 10, 0, "dB"),
	number(4, "Trim Gain Right", "Input", 0, 6, 0.5, 10, 0, "dB"),
	enum(5, "Phase Invert", "Input", 0, "OFF", "Both", "Left", "Right"),
	toggle(6, "M/S-Proc", "Input", 0),
	enum(7, "AD Filter", "Input", 2, "SD Sharp", "SD Slow", "Sharp", "Slow"),
	toggle(8, "Dual EQ", "Input", 0),
	enum(9, "AD Conversion", "Input", 0, "PCM", "DSD"),
	enum(10, "DC Filter", "Input", 0, "OFF", "ON", "Mode 3", "Mode 4"),
	enum(11, "RIAA Mode", "Input", 0, "OFF", "RIAA", "RIAA 2", "RIAA 3", "RIAA 4", "RIAA 5"),
	toggle(12, "RIAA Mono Bass", "Input", 0),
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
	number(21, "Loudness Bass Gain", "Loudness", 1, 10, 0.5, 10, 7, "dB"),
	number(22, "Loudness Treble Gain", "Loudness", 1, 10, 0.5, 10, 7, "dB"),
	number(23, "Low Vol Ref", "Loudness", -90, -20, 0.5, 10, -30, "dB"),
}

// eqBand builds the four parameters of one band. Band 4 and 5 have a narrower
// Q range than bands 1 to 3, and band 5 has no high-pass type.
func eqBand(band, base int, types []string, maxQ float64, defFreq float64) []ParamMeta {
	group := fmt.Sprintf("Band %d", band)
	params := []ParamMeta{}
	if types != nil {
		p := enum(base, group+" Type", group, 1, types...)
		p.Band, p.Role = band, "type"
		params = append(params, p)
		base++
	}
	gain := number(base, group+" Gain", group, -12, 12, 0.5, 10, 0, "dB")
	gain.Band, gain.Role = band, "gain"
	freq := number(base+1, group+" Freq", group, 20, 20000, 1, 1, defFreq, "Hz")
	freq.Band, freq.Role = band, "freq"
	q := number(base+2, group+" Q", group, 0.5, maxQ, 0.1, 10, 1, "")
	q.Band, q.Role = band, "q"
	return append(params, gain, freq, q)
}

var eqParams = func() []ParamMeta {
	params := []ParamMeta{
		toggle(2, "EQ Enable", "EQ", 0),
	}
	peak := []string{"Peak", "Shelf", "Hi Pass", "Hi Cut"}
	params = append(params, eqBand(1, 3, peak, 9.9, 100)...)
	params = append(params, eqBand(2, 7, nil, 9.9, 500)...)
	params = append(params, eqBand(3, 10, nil, 9.9, 1000)...)
	params = append(params, eqBand(4, 13, nil, 5.0, 5000)...)
	params = append(params, eqBand(5, 16, []string{"Peak", "Shelf", "Hi Cut"}, 5.0, 10000)...)

	// Bass and treble shelves share the band layout, numbered 6 and 7 so the
	// console can show them beside the bands.
	bassGain := number(21, "Bass Gain", "Bass/Treble", -12, 12, 0.5, 10, 0, "dB")
	bassGain.Band, bassGain.Role = 6, "gain"
	bassFreq := number(22, "Bass Freq", "Bass/Treble", 20, 150, 1, 1, 85, "Hz")
	bassFreq.Band, bassFreq.Role = 6, "freq"
	bassQ := number(23, "Bass Q", "Bass/Treble", 0.5, 1.5, 0.1, 10, 0.9, "")
	bassQ.Band, bassQ.Role = 6, "q"

	trebleGain := number(24, "Treble Gain", "Bass/Treble", -12, 12, 0.5, 10, 0, "dB")
	trebleGain.Band, trebleGain.Role = 7, "gain"
	trebleFreq := number(25, "Treble Freq", "Bass/Treble", 3000, 10000, 1, 1, 6500, "Hz")
	trebleFreq.Band, trebleFreq.Role = 7, "freq"
	trebleQ := number(26, "Treble Q", "Bass/Treble", 0.5, 1.5, 0.1, 10, 0.7, "")
	trebleQ.Band, trebleQ.Role = 7, "q"

	params = append(params,
		toggle(20, "Bass/Treble Enable", "Bass/Treble", 1),
		bassGain, bassFreq, bassQ, trebleGain, trebleFreq, trebleQ,
		toggle(27, "Load B/T with Preset", "Preset", 0),
		number(28, "EQ Preset Select", "Preset", 0, 24, 1, 1, 0, ""),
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
	enum(25, "Remap Keys", "Keys", 2, "OFF", "ON", "IR-Remote"),
	enum(32, "Display Mode", "Display", 0, "Default", "Dark"),
	enum(33, "Meter Color", "Display", 0, "Green", "Cyan", "Amber", "Monochrome", "Red", "Orange"),
	enum(34, "Hor. Meter", "Display", 0, "Post-FX", "Pre-FX", "Dual", "Post-FX dBu"),
	toggle(35, "AutoDark Mode", "Display", 0),
	toggle(36, "Show Vol. Screen", "Display", 1),
	enum(37, "Lock UI", "Keys", 0, "OFF", "Remote", "Keys", "Keys+Rem."),
}

// The output Source list depends on the device and its Basic Mode. RME's
// table gives two for the ADI-2 Pro, and they are not a prefix of each other -
// index 3 is "Analog" in one and "Optical" in the other, so picking the wrong
// list silently mislabels the setting. The console showing Optical while the
// API said Analog is exactly that.
var (
	sourceOptionsNormal = []string{"Auto", "AES", "SPDIF", "Analog", "USB 1/2", "USB 3/4"}
	sourceOptionsDAC    = []string{"Auto", "AES", "SPDIF c", "Optical", "Analog", "USB 1/2", "USB 3/4"}
	sourceOptionsADIDAC = []string{"Auto", "SPDIF coax", "Optical", "USB", "USB (Rec coax)", "USB (Rec opt.)"}
)

// basicModeDAC is the "DAC" entry of device parameter 12.6.
const basicModeDAC = 5

// sourceOptionsFor picks the list that matches the device and its current
// Basic Mode, which is read from live device state rather than assumed.
func sourceOptionsFor() []string {
	if config.ADI.ID == ADI2DAC {
		return sourceOptionsADIDAC
	}
	if values, ok := CurrentDeviceStatusMap[12]; ok {
		if mode, ok := values[6]; ok && mode == basicModeDAC {
			return sourceOptionsDAC
		}
	}
	return sourceOptionsNormal
}

// ModelForDevice returns the parameter model with the device-dependent option
// lists resolved against current state.
func ModelForDevice() map[int][]ParamMeta {
	resolved := make(map[int][]ParamMeta, len(adiModel.Params))
	source := sourceOptionsFor()
	for address, params := range adiModel.Params {
		copied := make([]ParamMeta, len(params))
		copy(copied, params)
		for i := range copied {
			if copied[i].Name == "Source" && copied[i].Kind == KindEnum {
				copied[i].Options = source
				copied[i].Max = float64(len(source) - 1)
			}
		}
		resolved[address] = copied
	}
	return resolved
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

// LookupParam returns the metadata for one address and index.
func LookupParam(address, index int) (ParamMeta, bool) {
	meta, ok := adiModel.Lookup[fmt.Sprintf("%d.%d", address, index)]
	if !ok {
		return ParamMeta{}, false
	}
	return *meta, true
}
