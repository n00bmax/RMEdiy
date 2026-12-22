//go:build !screencapture

// The default build: no screen capture, and therefore no dependency on
// github.com/kbinani/screenshot. See screencap.go for why the capability is
// behind a build tag rather than always present.
//
// These stubs fail loudly rather than returning a black frame. A sampler that
// silently reads nothing is indistinguishable from a sampler reading a black
// screen, which is exactly the class of bug this project keeps being bitten
// by; an error that names the missing build tag is diagnosable from the
// console.
package main

import (
	"fmt"
	"image"
)

const screenCaptureBuilt = false

// errNoScreenCapture is what every capture path returns in this build.
var errNoScreenCapture = fmt.Errorf(
	"this build has no screen capture: rebuild with -tags screencapture, " +
		"or set sync.rgb.source to signalrgb or manual")

func numActiveDisplays() int { return 0 }

func displayBounds(int) image.Rectangle { return image.Rectangle{} }

func captureDisplay(int) (*image.RGBA, error) { return nil, errNoScreenCapture }

func captureRect(image.Rectangle) (*image.RGBA, error) { return nil, errNoScreenCapture }
