//go:build screencapture

// Screen capture, present only in a build made with -tags screencapture.
//
// Why this is a build tag at all: Microsoft Defender's ML model scores a
// binary that captures the screen, opens network listeners and drives devices
// as an infostealer - Trojan:Win32/Bearfoos.A!ml - and quarantines it as it is
// written, so `go build` fails outright. Measured on this project: a build
// with these four calls stubbed out is accepted, and one with them is not,
// while MIDI, OSC, the HTTP server and the websocket contribute nothing to the
// score. SignalRGB does all the same things and is not flagged because it
// carries an EV certificate issued to a registered company and has millions of
// installs behind it; neither is available to a freshly built binary.
//
// The split is along a feature boundary that already existed. sync.rgb.source
// is one of screen, signalrgb or manual, and only "screen" needs to see a
// display - the other two are a push from SignalRGB and a fixed colour. So the
// default build keeps every bit of ADI-2 and TotalMix control and loses one of
// three colour sources.
package main

import (
	"image"

	"github.com/kbinani/screenshot"
)

// screenCaptureBuilt reports whether this binary can sample a display. It is
// surfaced through /api/displays so the console can explain an empty list
// rather than looking broken.
const screenCaptureBuilt = true

func numActiveDisplays() int { return screenshot.NumActiveDisplays() }

func displayBounds(i int) image.Rectangle { return screenshot.GetDisplayBounds(i) }

func captureDisplay(i int) (*image.RGBA, error) { return screenshot.CaptureDisplay(i) }

func captureRect(r image.Rectangle) (*image.RGBA, error) { return screenshot.CaptureRect(r) }
