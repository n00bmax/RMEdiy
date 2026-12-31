package screen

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
	_, err := CaptureRect(image.Rect(0, 0, 8, 8))

	if Built {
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
	if n := Count(); n != 0 {
		t.Errorf("numActiveDisplays() = %d without capture, want 0", n)
	}
}
