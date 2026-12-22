package main

import (
	"image"
	"image/color"
	"testing"
)

func fill(img *image.RGBA, r image.Rectangle, c color.RGBA) {
	for y := r.Min.Y; y < r.Max.Y; y++ {
		for x := r.Min.X; x < r.Max.X; x++ {
			img.SetRGBA(x, y, c)
		}
	}
}

// The region's colour is the most prominent one, not the brightest pixel.
//
// The old implementation keyed on the exact 24-bit colour and scored by
// brightness, so on a gradient almost every bucket held a single pixel and
// the brightest one won. Here a large warm area shares the region with three
// white pixels; white must not win.
func TestDominantColourIsNotJustTheBrightestPixel(t *testing.T) {
	img := image.NewRGBA(image.Rect(0, 0, 200, 200))
	// A gradient, so no two pixels are quite the same colour.
	for y := 0; y < 200; y++ {
		for x := 0; x < 200; x++ {
			img.SetRGBA(x, y, color.RGBA{
				R: uint8(180 + x%40), G: uint8(60 + y%30), B: uint8(90 + (x+y)%25), A: 255})
		}
	}
	fill(img, image.Rect(0, 0, 3, 1), color.RGBA{255, 255, 255, 255})

	r, g, b := calculateDominantColor(img)
	if r < 150 || g > 140 || b > 150 {
		t.Fatalf("dominant = %d,%d,%d; want the warm mass, not the white pixels", r, g, b)
	}
}

// A large flat area should win over a small vivid one, but a vivid area
// should beat a flat grey of similar size.
func TestDominantColourPrefersAreaButNoticesChroma(t *testing.T) {
	img := image.NewRGBA(image.Rect(0, 0, 100, 100))
	fill(img, img.Bounds(), color.RGBA{128, 128, 128, 255}) // grey everywhere
	fill(img, image.Rect(0, 0, 100, 20), color.RGBA{0, 200, 255, 255})

	r, g, b := calculateDominantColor(img)
	if chroma(r, g, b) > 20 {
		t.Errorf("80%% grey should still win, got %d,%d,%d", r, g, b)
	}

	// Now make the cyan the larger share.
	fill(img, image.Rect(0, 0, 100, 60), color.RGBA{0, 200, 255, 255})
	r, g, b = calculateDominantColor(img)
	if b < 150 || r > 80 {
		t.Errorf("the cyan majority should win, got %d,%d,%d", r, g, b)
	}
}

// A black desktop with one lit window should report the window, not black.
func TestDarkPixelsDoNotWin(t *testing.T) {
	img := image.NewRGBA(image.Rect(0, 0, 100, 100))
	fill(img, img.Bounds(), color.RGBA{2, 2, 3, 255})
	fill(img, image.Rect(0, 0, 20, 20), color.RGBA{255, 140, 0, 255})

	r, g, b := calculateDominantColor(img)
	if r < 200 || g < 100 || b > 60 {
		t.Fatalf("dominant = %d,%d,%d; want the lit area, not the dark background", r, g, b)
	}
	if got := meterColorName(rgbToClosestColorIndex(r, g, b)); got != "Orange" {
		t.Errorf("mapped to %s, want Orange", got)
	}
}

// An entirely dark region has no usable hue and must say so rather than
// inventing one.
func TestAnEntirelyDarkRegionReadsMonochrome(t *testing.T) {
	img := image.NewRGBA(image.Rect(0, 0, 60, 60))
	fill(img, img.Bounds(), color.RGBA{3, 4, 6, 255})
	r, g, b := calculateDominantColor(img)
	if got := rgbToClosestColorIndex(r, g, b); got != meterColorMonochrome {
		t.Errorf("rgb(%d,%d,%d) = %s, want Monochrome", r, g, b, meterColorName(got))
	}
}

// A 4K region must not be walked pixel by pixel on every sample.
func TestLargeRegionsAreSubsampled(t *testing.T) {
	img := image.NewRGBA(image.Rect(0, 0, 3840, 2160))
	fill(img, img.Bounds(), color.RGBA{10, 120, 200, 255})
	buckets := calculateColorProminence(img)
	total := 0
	for _, b := range buckets {
		total += b.count
	}
	if total > prominenceSamples*2 {
		t.Errorf("sampled %d pixels of 8.3M; the cap is meant to be ~%d", total, prominenceSamples)
	}
	if total == 0 {
		t.Fatal("sampled nothing at all")
	}
}
