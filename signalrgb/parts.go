package signalrgb

import (
	"cmp"
	"encoding/json"
	"math"
	"regexp"
	"slices"
	"strings"
	"unicode/utf16"
)

// SignalRGB's interfaces list whole devices only. Where a controller's fans and strips
// stand, and how big they are, is in the settings it keeps in the registry. They are read
// here and never written.

// savedPlace is where a layout has one device or part. The place is that of its top left
// corner before it is turned about its middle.
type savedPlace struct {
	Rotation float64 `json:"rotation"`
	Flipped  bool    `json:"flipped"`
	FlippedV bool    `json:"flippedV"`
	Scale    struct {
		X float64 `json:"x"`
		Y float64 `json:"y"`
	} `json:"scale"`
	X float64 `json:"x"`
	Y float64 `json:"y"`
}

// savedPart is a fan or a strip the user added to a controller. Its size is in lights.
type savedPart struct {
	ID     string  `json:"ComponentId"`
	Name   string  `json:"DisplayName"`
	Width  float64 `json:"Width"`
	Height float64 `json:"Height"`
	Kind   string  `json:"Type"`
	// Lights is the column and row of each light.
	Lights [][2]float64 `json:"LedCoordinates"`
}

// saved is what SignalRGB keeps of a layout, by the ids of devices and parts, and of the
// parts, by the id of their controller.
type saved struct {
	places map[string]savedPlace
	parts  map[string][]savedPart
}

// parsePlace reads a place from a value as SignalRGB's toolkit stores it: JSON in UTF-16
// behind a few bytes that say what it is.
func parsePlace(raw []byte) (savedPlace, bool) {
	units := make([]uint16, 0, len(raw)/2)
	for i := 0; i+1 < len(raw); i += 2 {
		units = append(units, uint16(raw[i])|uint16(raw[i+1])<<8)
	}
	text := string(utf16.Decode(units))
	from, to := strings.IndexByte(text, '{'), strings.LastIndexByte(text, '}')
	var p savedPlace
	if from < 0 || to < from || json.Unmarshal([]byte(text[from:to+1]), &p) != nil {
		return p, false
	}
	return p, p.Scale.X > 0 && p.Scale.Y > 0
}

// The number of lights at the end of a name says nothing on the canvas.
var lightsRE = regexp.MustCompile(`(?i) - \d+( LEDs?)?$`)

// unplaced is the place SignalRGB gives to what nobody has put anywhere.
func (p savedPlace) unplaced() bool { return p.Scale.X == 40 && p.Scale.Y == 40 }

// lights is where a part's lights are, as shares of its box before it is turned.
func (p savedPart) lights(at savedPlace) [][2]float64 {
	out := make([][2]float64, 0, len(p.Lights))
	for _, l := range p.Lights {
		x, y := (l[0]+0.5)/p.Width, (l[1]+0.5)/p.Height
		if at.Flipped {
			x = 1 - x
		}
		if at.FlippedV {
			y = 1 - y
		}
		if x > 0 && x < 1 && y > 0 && y < 1 {
			out = append(out, [2]float64{math.Round(x*1e4) / 1e4, math.Round(y*1e4) / 1e4})
		}
	}
	return out
}

// partsOf lists what belongs to a device and has a place of its own. Left is how many
// parts have none.
func (s saved) partsOf(d Device) (out []Device, left int) {
	for _, part := range s.parts[d.ID] {
		at, ok := s.places[part.ID]
		if !ok || at.unplaced() || part.Width <= 0 || part.Height <= 0 {
			left++
			continue
		}
		out = append(out, Device{ID: part.ID, Name: lightsRE.ReplaceAllString(part.Name, ""), Type: cmp.Or(part.Kind, "Part"), Lights: part.lights(at), Of: d.Name, Enabled: d.Enabled,
			Placed: true, Rotation: int(at.Rotation), Box: &Box{X: at.X, Y: at.Y, W: part.Width * at.Scale.X, H: part.Height * at.Scale.Y}})
	}
	// What a plugin itself divides its device into, such as a mouse's mat. The size of
	// such a part is only in the plugin, so there is a corner and no box.
	for id, at := range s.places {
		name, ok := strings.CutPrefix(id, d.ID+":")
		if !ok || at.unplaced() {
			continue
		}
		out = append(out, Device{ID: id, Name: strings.ReplaceAll(name, "_", " "), Type: d.Type, Of: d.Name, Enabled: d.Enabled,
			Placed: true, NoSize: true, Box: &Box{X: at.X, Y: at.Y}})
	}
	slices.SortStableFunc(out, func(a, b Device) int { return cmp.Compare(a.ID, b.ID) })
	return out, left
}

// addParts puts the parts after the device they belong to.
func (s *State) addParts(from saved) {
	all := make([]Device, 0, len(s.Devices))
	for _, d := range s.Devices {
		if d.Ours {
			all = append(all, d)
			continue
		}
		parts, left := from.partsOf(d)
		s.Unplaced += left
		// Known now, each by itself. A cooler that could take fans may have none.
		d.Parts = d.Parts && len(from.places) == 0
		all = append(append(all, d), parts...)
	}
	s.Devices = all
}
