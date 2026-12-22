package main

import (
	"image"
	"strings"
	"testing"
)

// The two builds must disagree about exactly one thing, and agree that they
// disagree. screenCaptureBuilt is what the API reports and what the startup
// warning keys off, so if it ever drifts from whether capture actually works,
// the console says one thing and the binary does another.
func TestScreenCaptureConstantMatchesTheBuild(t *testing.T) {
	_, err := captureRect(image.Rect(0, 0, 8, 8))

	if screenCaptureBuilt {
		// A CI box or a headless session legitimately has no display, so a
		// failure here is only wrong if it blames the build tag.
		if err != nil && strings.Contains(err.Error(), "screencapture") {
			t.Errorf("built with capture but the stub error came back: %v", err)
		}
		return
	}

	if err == nil {
		t.Fatal("built without capture but captureRect succeeded")
	}
	// The message has to name the way out. "capture failed" sends someone
	// hunting a driver problem that does not exist.
	for _, want := range []string{"screencapture", "signalrgb", "manual"} {
		if !strings.Contains(err.Error(), want) {
			t.Errorf("stub error does not mention %q: %v", want, err)
		}
	}
	if n := numActiveDisplays(); n != 0 {
		t.Errorf("numActiveDisplays() = %d without capture, want 0", n)
	}
}

// Without capture, the screen colour source cannot be chosen silently.
// ColourSource() falls back to "screen" for an unrecognised value, which in
// this build is a mode that can never produce a colour, so the fallback needs
// to be visible rather than merely wrong.
func TestUnknownColourSourceStillResolvesPredictably(t *testing.T) {
	cfg := RGBConfig{Source: "nonsense"}
	if got := cfg.ColourSource(); got != RGBSourceScreen {
		t.Errorf("ColourSource() = %q, want %q - the startup warning in "+
			"config.go keys off this exact fallback", got, RGBSourceScreen)
	}
	for _, source := range []string{RGBSourceSignalRGB, RGBSourceManual} {
		if got := (RGBConfig{Source: source}).ColourSource(); got != source {
			t.Errorf("ColourSource(%q) = %q, want it preserved", source, got)
		}
	}
}
