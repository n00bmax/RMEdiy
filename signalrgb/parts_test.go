package signalrgb

import (
	"testing"
	"unicode/utf16"
)

// stored is a place as a running SignalRGB 2.5 had it in the registry.
func stored(text string) []byte {
	var out []byte
	for _, u := range utf16.Encode([]rune("@Variant(\x00\x00\x00\x8f\x00\x00\x00w" + text + ")")) {
		out = append(out, byte(u), byte(u>>8))
	}
	return out
}

// A cooler has lights of its own and sockets for fans, here with nothing in them.
func TestACoolerWithoutFansIsDrawn(t *testing.T) {
	d := Device{ID: "cooler", Parts: true}
	if _, ok := d.place("device position: [75, 15], rotation: 0, size: [5, 5], scale: [8, 6.8], visible canvas size: [320, 200]"); !ok || !d.Placed || d.Box.W != 40 {
		t.Fatalf("the cooler is %+v", d)
	}
	s := State{Devices: []Device{d}}
	s.addParts(saved{})
	if !s.Devices[0].Parts {
		t.Error("nothing was read, and its fans count as known")
	}
	s.addParts(saved{places: map[string]savedPlace{"other": {}}})
	if s.Devices[0].Parts {
		t.Error("it has no fans, and the page says they are not reported")
	}
}

func TestLightsAreKnownOnlyWhereEveryPlaceHasOne(t *testing.T) {
	ram := Device{leds: [2]float64{1, 5}}
	if got := ram.fullGrid(5); len(got) != 5 || got[4] != [2]float64{0.5, 0.9} {
		t.Errorf("the memory's lights are at %v", got)
	}
	keyboard := Device{leds: [2]float64{24, 8}}
	if got := keyboard.fullGrid(139); got != nil {
		t.Errorf("a keyboard's lights were guessed: %v", got)
	}
}

func TestFansAndStripsStandWhereTheLayoutHasThem(t *testing.T) {
	places := map[string]savedPlace{}
	for id, text := range map[string]string{
		"fan":                   `{"brightness":100,"flipped":true,"rotation":0,"scale":{"x":4.5,"y":4},"x":178,"y":29}`,
		"strip":                 `{"brightness":100,"rotation":90,"scale":{"x":1.25,"y":3},"x":100,"y":87}`,
		"never":                 `{"brightness":100,"rotation":0,"scale":{"x":40,"y":40},"x":130,"y":79}`,
		"1b1c:0c1c:B1:The_Pump": `{"brightness":100,"rotation":0,"scale":{"x":5,"y":4},"x":222,"y":43}`,
		"gone:The_Mat":          `{"brightness":100,"rotation":0,"scale":{"x":5,"y":4},"x":1,"y":1}`,
	} {
		p, ok := parsePlace(stored(text))
		if !ok {
			t.Fatalf("%s was not read", id)
		}
		places[id] = p
	}
	for _, bad := range [][]byte{nil, {1}, stored("100"), stored(`{"x":1}`)} {
		if _, ok := parsePlace(bad); ok {
			t.Errorf("%q counts as a place", bad)
		}
	}
	_, a := started(t, "16")
	a.saved = func(layout string) saved {
		if layout != "first" {
			t.Errorf("the layout asked for is %q", layout)
		}
		return saved{places, map[string][]savedPart{"1b1c:0c1c:B1": {
			{ID: "fan", Name: "QL Fan - 34 LED", Width: 9, Height: 9, Kind: "Fan", Lights: [][2]float64{{4, 0}, {8, 4}, {99, 0}}},
			{ID: "strip", Name: "Default Strip - 120", Width: 120, Height: 1}, {ID: "never", Width: 4, Height: 4}, {ID: "unknown", Width: 4, Height: 4}}}}
	}
	s := a.read()
	got := map[string]Device{}
	for _, d := range s.Devices {
		got[d.ID] = d
	}
	if len(s.Devices) != 6 || s.Unplaced != 2 || got["1b1c:0c1c:B1"].Parts {
		t.Fatalf("%d devices, %d without a place, %+v", len(s.Devices), s.Unplaced, got["1b1c:0c1c:B1"])
	}
	if d := got["fan"]; d.Name != "QL Fan" || d.Of != "Corsair Commander, Core" || !d.Placed || *d.Box != (Box{178, 29, 40.5, 36}) {
		t.Errorf("the fan is %+v at %+v", d, d.Box)
	}
	if d := got["fan"]; d.Type != "Fan" || len(d.Lights) != 2 || d.Lights[0] != [2]float64{0.5, 0.0556} || d.Lights[1] != [2]float64{0.0556, 0.5} {
		t.Errorf("a mirrored fan's lights are at %v, of type %s", d.Lights, d.Type)
	}
	if d := got["strip"]; d.Name != "Default Strip" || d.Rotation != 90 || *d.Box != (Box{100, 87, 150, 3}) {
		t.Errorf("the strip is %+v at %+v", d, d.Box)
	}
	if d := got["1b1c:0c1c:B1:The_Pump"]; d.Name != "The Pump" || !d.NoSize || d.Box.X != 222 {
		t.Errorf("the pump is %+v", d)
	}
}
