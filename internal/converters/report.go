package converters

import (
	"fmt"
)

// Decoders for the converters and preamps that share the ADI-6432's SysEx
// format. Each follows the MIDI chapter of that unit's own manual. They all
// produce the same report, so the console and MCP draw any of them without
// knowing the model. The ADI-6432 and ADI-8 QS have their own structs, because
// the Hardware page draws their front panels.
//
// Only the ADI-6432 and ADI-8 QS have been tested on hardware.

const (
	ModelMSeries  = 0x32 // M-32 AD manual, 19.1; the DA units share it
	ModelDMC842   = 0x42 // DMC-842 manual, 21.1
	Model12Mic    = 0x5A // 12Mic manual online, 511
	ModelAVBTool  = 0x5B // AVB Tool manual online, 511
	Model12MicD   = 0x5C // 12Mic-D manual online, 511
	ModelADI642   = 0x62 // ADI-642 manual, 16.1
	ModelADI648   = 0x64 // ADI-648 manual, 15.1
	ModelMicstasy = 0x68 // Micstasy manual, 20.1
	ModelOctaMic  = 0x69 // OctaMic XTC manual, 29.1
)

// MADIReading is one named value. State is "good", "bad" or empty.
type MADIReading struct {
	Name  string `json:"name"`
	Value string `json:"value"`
	State string `json:"state,omitempty"`
}

// MADILamps is a row of flags, one per channel or port. Tone is "lock" or
// "audio".
type MADILamps struct {
	Name string `json:"name"`
	Tone string `json:"tone"`
	On   []bool `json:"on"`
}

// MADITable is the settings of each channel of a preamp.
type MADITable struct {
	Columns []string   `json:"columns"`
	Rows    [][]string `json:"rows"`
}

// MADIReport is one unit as it describes itself.
type MADIReport struct {
	// Model replaces the family name where the dump says which unit it is.
	Model   string        `json:"model,omitempty"`
	Facts   []MADIReading `json:"facts"`
	Lamps   []MADILamps   `json:"lamps,omitempty"`
	Table   *MADITable    `json:"table,omitempty"`
	Routing []MADIReading `json:"routing,omitempty"`
	// ADNames and DANames name the metered channels where "In 1" is wrong.
	ADNames []string `json:"ad_names,omitempty"`
	DANames []string `json:"da_names,omitempty"`
	// Panel is the front panel's lamps by id: "on", "off" or "flash". A lamp
	// that is missing is one the unit does not report.
	Panel map[string]string `json:"panel,omitempty"`
	// Sockets is what the unit reports about its sockets, by id.
	Sockets map[string]MADISocket `json:"sockets,omitempty"`
	// Displays is what the front's two-digit gain displays read.
	Displays []string `json:"displays,omitempty"`
}

func (r *MADIReport) fact(name, value string) { r.add(name, value, "") }
func (r *MADIReport) add(name, value, state string) {
	r.Facts = append(r.Facts, MADIReading{name, value, state})
}

func (r *MADIReport) lock(name string, lock, sync bool) {
	switch {
	case lock && sync:
		r.add(name, "locked and synced", "good")
	case lock:
		r.add(name, "locked, NOT synced", "bad")
	default:
		r.add(name, "no lock", "")
	}
}

func (r *MADIReport) lamps(name, tone string, on ...bool) {
	r.Lamps = append(r.Lamps, MADILamps{name, tone, on})
}

func Either(on bool, yes, no string) string {
	if on {
		return yes
	}
	return no
}

func bitsOf(v, first, count int) []bool {
	out := make([]bool, count)
	for i := range out {
		out[i] = Bit(v, first+i)
	}
	return out
}

var speedNames = []string{"Single Speed", "Double Speed", "Quad Speed"}
var outputLevels = []string{"+13 dBu", "+19 dBu", "+24 dBu"}
var remoteNames = []string{"Off", "DIN", "MADI"}

// activeMADI is the socket in use. In redundancy mode the unit has switched
// to the one that is not selected.
func activeMADI(optical, redundancy bool) string {
	name := Either(optical != redundancy, "Optical", "BNC")
	if redundancy {
		name += ", by redundancy"
	}
	return name
}

type madiDecoder struct {
	needs  []int // a dump without these is a partial reply
	decode func(map[int]int) MADIReport
	panel  func(*MADIReport, map[int]int)
}

// Decoders lists the units. Each has a file of its own, with its decoder and its front panel.
var Decoders = map[int]madiDecoder{
	ModelMSeries:  mseriesUnit,
	ModelDMC842:   dmc842Unit,
	ModelADI642:   adi642Unit,
	ModelADI648:   adi648Unit,
	ModelMicstasy: micstasyUnit,
	ModelOctaMic:  octamicUnit,
	Model12Mic:    mic12Unit,
	Model12MicD:   mic12DUnit,
	ModelAVBTool:  avbToolUnit,
}

func Decode(model int, params map[int]int) (*MADIReport, bool) {
	d, ok := Decoders[model]
	if !ok {
		return nil, false
	}
	for _, need := range d.needs {
		if _, ok := params[need]; !ok {
			return nil, false
		}
	}
	r := d.decode(params)
	r.Panel, r.Sockets = map[string]string{}, map[string]MADISocket{}
	d.panel(&r, params)
	return &r, true
}

func numbered(name string, from, to int) string {
	switch {
	case from == 0:
		return name
	case from == to:
		return fmt.Sprintf("%s %d", name, from)
	}
	return fmt.Sprintf("%s %d-%d", name, from, to)
}

// route lists a matrix, with consecutive outputs fed from consecutive inputs
// as one line.
func (r *MADIReport) route(p map[int]int, first, count int, out string, input func(int) (string, int)) {
	for i := 0; i < count; {
		v, ok := p[first+i]
		if !ok {
			i++
			continue
		}
		name, n := input(v)
		end := i + 1
		for end < count {
			next, ok := p[first+end]
			if !ok {
				break
			}
			step := end - i
			if n == 0 {
				step = 0 // muted has no number to count up
			}
			if nextName, m := input(next); nextName != name || m != n+step {
				break
			}
			end++
		}
		last := n
		if n > 0 {
			last = n + end - i - 1
		}
		r.Routing = append(r.Routing, MADIReading{Name: numbered(out, i+1, end), Value: numbered(name, n, last)})
		i = end
	}
}

func OnOff(on bool) string {
	if on {
		return "on"
	}
	return "off"
}
