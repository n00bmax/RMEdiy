package main

import "testing"

// A colour push must be refused unless SignalRGB owns the source, or the
// screen sampler and SignalRGB write to the device in turn and the meters
// flicker between the two.
func TestColourSourceDefaultsToScreen(t *testing.T) {
	cases := map[string]string{
		"":           RGBSourceScreen,
		"screen":     RGBSourceScreen,
		"signalrgb":  RGBSourceSignalRGB,
		"manual":     RGBSourceManual,
		"nonsense!!": RGBSourceScreen,
	}
	for in, want := range cases {
		if got := (RGBConfig{Source: in}).ColourSource(); got != want {
			t.Errorf("ColourSource(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestSetSourceRejectsAnUnknownName(t *testing.T) {
	old := config.Sync.RGB.Source
	defer func() { config.Sync.RGB.Source = old }()
	if err := rgbSync.SetSource("rainbow"); err == nil {
		t.Fatal("an unknown colour source should be refused")
	}
	if config.Sync.RGB.Source != old {
		t.Errorf("a refused source must not be stored, got %q", config.Sync.RGB.Source)
	}
}

func TestParseHexColour(t *testing.T) {
	r, g, b, err := parseHexColour("#ff7686")
	if err != nil || r != 255 || g != 118 || b != 134 {
		t.Fatalf("parseHexColour = %d,%d,%d err=%v; want 255,118,134", r, g, b, err)
	}
	if _, _, _, err := parseHexColour("#fff"); err == nil {
		t.Error("a three-digit colour should be refused rather than guessed at")
	}
	if _, _, _, err := parseHexColour("zzzzzz"); err == nil {
		t.Error("a non-hexadecimal colour should be refused")
	}
}

// A colour with no useful hue has to come out monochrome. The earlier rule
// required every channel below 20, so a near-black that was over on one
// channel fell through to a nearest-colour match against six saturated
// colours - all far away, so the answer was arbitrary. 9,15,27 came out
// Green, which is the frame SignalRGB was actually sending.
func TestNearBlackAndNearWhiteAreMonochrome(t *testing.T) {
	for _, c := range []struct{ r, g, b int }{
		{9, 15, 27}, {0, 0, 0}, {10, 10, 10}, {40, 44, 48},
		{255, 255, 255}, {230, 240, 250},
	} {
		if got := rgbToClosestColorIndex(c.r, c.g, c.b); got != meterColorMonochrome {
			t.Errorf("rgb(%d,%d,%d) = %d %s, want Monochrome",
				c.r, c.g, c.b, got, meterColorName(got))
		}
	}
}

// Colours that do have a hue must still map by hue, not all collapse to grey.
func TestSaturatedColoursStillMapByHue(t *testing.T) {
	cases := map[string][3]int{
		"Green":  {0, 255, 0},
		"Cyan":   {0, 255, 255},
		"Red":    {255, 0, 0},
		"Orange": {255, 165, 0},
	}
	for want, c := range cases {
		if got := meterColorName(rgbToClosestColorIndex(c[0], c[1], c[2])); got != want {
			t.Errorf("rgb%v = %s, want %s", c, got, want)
		}
	}
}

func TestPulseColoursSkipMonochromeByDefault(t *testing.T) {
	old := config.Sync.RGB.PulseColors
	defer func() { config.Sync.RGB.PulseColors = old }()

	config.Sync.RGB.PulseColors = nil
	for _, index := range pulseColors() {
		if index == meterColorMonochrome {
			t.Error("monochrome reads as no colour, so it does not belong in the default cycle")
		}
	}
	// Out-of-range entries must not index past the colour list at runtime.
	config.Sync.RGB.PulseColors = []int{1, 99, -3}
	got := pulseColors()
	if len(got) != 1 || got[0] != 1 {
		t.Errorf("pulseColors() = %v, want only the valid entry [1]", got)
	}
	config.Sync.RGB.PulseColors = []int{42}
	if len(pulseColors()) == 0 {
		t.Error("an all-invalid list must fall back to the default, not cycle nothing")
	}
}

func TestPulseIntervalHasAFloor(t *testing.T) {
	old := config.Sync.RGB.PulseInterval
	defer func() { config.Sync.RGB.PulseInterval = old }()
	for _, ms := range []int{0, -1, 10, 99} {
		config.Sync.RGB.PulseInterval = ms
		if pulseInterval() < 100_000_000 { // 100ms
			t.Errorf("pulseInterval(%d) = %v, want the 1s fallback", ms, pulseInterval())
		}
	}
	config.Sync.RGB.PulseInterval = 250
	if pulseInterval() != 250_000_000 {
		t.Errorf("pulseInterval(250) = %v, want 250ms", pulseInterval())
	}
}

// Monochrome is for colours with no hue, not for dark or pale ones.
//
// The brightness rule swallowed anything with a mean below 50 or above 200,
// so a dark saturated red and a pale cyan both came back monochrome even
// though either is obvious to the eye.
func TestDarkAndPaleColoursKeepTheirHue(t *testing.T) {
	cases := []struct {
		name    string
		r, g, b int
		want    int
	}{
		{"dark red", 90, 0, 0, 4},
		{"deep green", 0, 70, 0, 0},
		{"pale cyan", 180, 255, 255, 1},
		{"pale orange", 255, 210, 160, 5},
		{"dim cyan", 0, 60, 60, 1},
		{"saturated orange", 255, 165, 0, 5},
	}
	for _, c := range cases {
		if got := rgbToClosestColorIndex(c.r, c.g, c.b); got != c.want {
			t.Errorf("%s rgb(%d,%d,%d) = %d, want %d", c.name, c.r, c.g, c.b, got, c.want)
		}
	}
}

// And the genuinely hueless ones still read monochrome.
func TestHuelessColoursAreMonochrome(t *testing.T) {
	cases := []struct {
		name    string
		r, g, b int
	}{
		{"white", 255, 255, 255},
		{"black", 0, 0, 0},
		{"mid grey", 128, 128, 128},
		{"near black", 9, 9, 11},
		{"faintly tinted grey", 130, 128, 126},
	}
	for _, c := range cases {
		if got := rgbToClosestColorIndex(c.r, c.g, c.b); got != meterColorMonochrome {
			t.Errorf("%s rgb(%d,%d,%d) = %d, want monochrome (%d)",
				c.name, c.r, c.g, c.b, got, meterColorMonochrome)
		}
	}
}
