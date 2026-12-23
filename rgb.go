package main

import (
	"image"
	"image/color"
	"math"
	"time"

	"github.com/lucasb-eyer/go-colorful"
	"k8s.io/klog/v2"
)

// ColorInfo represents a color and its associated name and index
type ColorInfo struct {
	Name  string
	Index int
	R     uint8
	G     uint8
	B     uint8
}

// captureScreenArea grabs the configured display, or the configured region of
// it. It used to take four arguments and ignore every one of them, always
// capturing display 0 whole - which is why there was no way to choose a
// screen.
func captureScreenArea() (*image.RGBA, error) {
	region, err := captureRegion(currentConfig().Sync.RGB)
	if err != nil {
		return nil, err
	}
	return captureRect(region)
}

func calculateAverageColor(img *image.RGBA, darkThreshold float64) colorful.Color {
	var totalR, totalG, totalB float64
	var pixelCount int

	for i := 0; i < len(img.Pix); i += 4 {
		px := colorful.Color{
			R: float64(img.Pix[i]) / 255,
			G: float64(img.Pix[i+1]) / 255,
			B: float64(img.Pix[i+2]) / 255,
		}

		// Use the Clamped method to ensure the RGB values are in the range [0, 1]
		clampedPx := px.Clamped()

		// Skip dark colors
		if (clampedPx.R+clampedPx.G+clampedPx.B)/3 > darkThreshold {
			totalR += clampedPx.R
			totalG += clampedPx.G
			totalB += clampedPx.B
			pixelCount++
		}
	}

	if pixelCount > 0 {
		return colorful.Color{
			R: totalR / float64(pixelCount),
			G: totalG / float64(pixelCount),
			B: totalB / float64(pixelCount),
		}
	}

	return colorful.Color{}
}

var predefinedColors = map[string]ColorInfo{
	"Green": {Name: "Green", Index: 0, R: 0, G: 255, B: 0},
	"Cyan":  {Name: "Cyan", Index: 1, R: 0, G: 255, B: 255},
	"Amber": {Name: "Amber", Index: 2, R: 200, G: 191, B: 0},
	// "Monochrome":     {Name: "Monochrome", Index: 3, R: 255, G: 255, B: 255},
	"Red":    {Name: "Red", Index: 4, R: 255, G: 0, B: 0},
	"Orange": {Name: "Orange", Index: 5, R: 255, G: 165, B: 0},
}

// The old screen-sync loop lived here. It is now RGBSyncService in
// rgbsync.go, which can be started and stopped at runtime, reports what it
// detected and what that mapped to, and works headless. The ticker below
// survives only because the terminal UI still creates one at startup.
var RGBticker *time.Ticker

// meterColorChangeRequest sets the ADI-2's front panel meter colour. It goes
// through SendCommand so there is one SysEx write path, with one place that
// reports a failure rather than two that swallowed it.
func meterColorChangeRequest(color int) {
	SendCommand(12, 33, color)
}
func calculateDominantColor(img *image.RGBA) (int, int, int) {
	colorProminence := calculateColorProminence(img)
	dominantColor := findDominantColor(colorProminence)
	return int(dominantColor.R), int(dominantColor.G), int(dominantColor.B)
}

// How the colour of a capture region is chosen.
//
// Not the average: averaging a sunset gives mud, and averaging anything with
// a dark background drags every colour towards black. It is the most
// prominent colour - but the first implementation only pretended to be.
//
// It keyed a map on the exact 24-bit colour and added each pixel's
// *brightness* to that key's score. On a photograph or a gradient almost
// every pixel is a unique colour, so nearly every bucket held one pixel and
// the highest score simply belonged to the brightest pixel in the region. A
// measured example: 40,000 pixels of warm sunset lost to a bucket of 7. It
// also built a map with an entry per distinct colour - on a 4K region that
// is millions of allocations per sample, several times a second.
//
// This version quantises into 4-bit-per-channel buckets so that similar
// colours count together, scores by how much of the region a bucket covers,
// and returns the true mean of the winning bucket rather than one quantised
// representative.

const (
	// prominenceBits is the quantisation: 4 bits a channel, 4096 buckets.
	// Finer splits a gradient back into unique colours; coarser merges
	// colours the ADI-2 would map differently.
	prominenceBits = 4
	// prominenceDarkFloor skips pixels too dark to carry a usable hue, so a
	// black desktop background does not win every time.
	prominenceDarkFloor = 24
	// prominenceSamples caps the work. A 4K region is 8M pixels and the
	// answer does not improve past a few tens of thousands.
	prominenceSamples = 60000
)

type prominenceBucket struct {
	count            int
	sumR, sumG, sumB int
}

// calculateColorProminence buckets the region's pixels by quantised colour.
func calculateColorProminence(img *image.RGBA) map[uint32]*prominenceBucket {
	buckets := make(map[uint32]*prominenceBucket)
	bounds := img.Bounds()
	width, height := bounds.Dx(), bounds.Dy()
	if width <= 0 || height <= 0 {
		return buckets
	}

	// Sample on a grid rather than every pixel.
	step := 1
	for (width/step)*(height/step) > prominenceSamples {
		step++
	}

	shift := uint(8 - prominenceBits)
	for y := bounds.Min.Y; y < bounds.Max.Y; y += step {
		for x := bounds.Min.X; x < bounds.Max.X; x += step {
			c := img.RGBAAt(x, y)
			if calculateBrightness(c) < prominenceDarkFloor {
				continue
			}
			key := uint32(c.R>>shift)<<(2*prominenceBits) |
				uint32(c.G>>shift)<<prominenceBits |
				uint32(c.B>>shift)
			bucket := buckets[key]
			if bucket == nil {
				bucket = &prominenceBucket{}
				buckets[key] = bucket
			}
			bucket.count++
			bucket.sumR += int(c.R)
			bucket.sumG += int(c.G)
			bucket.sumB += int(c.B)
		}
	}
	return buckets
}

func calculateBrightness(c color.RGBA) float64 {
	return 0.299*float64(c.R) + 0.587*float64(c.G) + 0.114*float64(c.B)
}

// chroma is how far a colour is from grey, 0..255.
func chroma(r, g, b int) int {
	max, min := r, r
	for _, v := range []int{g, b} {
		if v > max {
			max = v
		}
		if v < min {
			min = v
		}
	}
	return max - min
}

// findDominantColor picks the bucket covering most of the region, nudged
// towards colours that actually have a hue.
//
// Area alone would hand a desktop with a grey window and a small vivid
// wallpaper strip the grey, every time; chroma alone would hand it a stray
// saturated pixel. Weighting area by a modest chroma factor keeps area in
// charge while letting a vivid region beat a slightly larger flat grey.
func findDominantColor(buckets map[uint32]*prominenceBucket) color.RGBA {
	var best *prominenceBucket
	bestScore := 0.0
	for _, bucket := range buckets {
		if bucket.count == 0 {
			continue
		}
		r := bucket.sumR / bucket.count
		g := bucket.sumG / bucket.count
		b := bucket.sumB / bucket.count
		score := float64(bucket.count) * (1 + float64(chroma(r, g, b))/255)
		if score > bestScore {
			bestScore = score
			best = bucket
		}
	}
	if best == nil {
		return color.RGBA{}
	}
	return color.RGBA{
		R: uint8(best.sumR / best.count),
		G: uint8(best.sumG / best.count),
		B: uint8(best.sumB / best.count),
		A: 255,
	}
}

// hueOf returns the colour's hue in degrees and its saturation, 0..1.
//
// Saturation here is the HSV kind, (max-min)/max, which is what "does this
// colour have a hue at all" actually asks. Brightness deliberately plays no
// part: a dark red and a bright red are both red.
func hueOf(r, g, b int) (hue float64, saturation float64) {
	maxC := math.Max(float64(r), math.Max(float64(g), float64(b)))
	minC := math.Min(float64(r), math.Min(float64(g), float64(b)))
	chroma := maxC - minC
	if maxC <= 0 || chroma <= 0 {
		return 0, 0
	}
	switch maxC {
	case float64(r):
		hue = math.Mod((float64(g)-float64(b))/chroma, 6)
	case float64(g):
		hue = (float64(b)-float64(r))/chroma + 2
	default:
		hue = (float64(r)-float64(g))/chroma + 4
	}
	hue *= 60
	if hue < 0 {
		hue += 360
	}
	return hue, chroma / maxC
}

// hueGap is the distance between two hues on the colour wheel, where 350 and
// 10 degrees are twenty degrees apart rather than three hundred and forty.
func hueGap(a, b float64) float64 {
	d := math.Abs(a - b)
	if d > 180 {
		d = 360 - d
	}
	return d
}

// How grey a colour has to be before it is called monochrome, and how dark
// before there is nothing to report at all.
const (
	monochromeSaturation = 0.22
	// 27 is the brightest channel of a near-black desktop blue (9,15,27).
	// It is two thirds saturated, so a saturation test alone calls it cyan;
	// on a meter with no "off" state that is just wrong. Anything this dark
	// carries no usable hue, so the floor sits above it.
	monochromeValue = 40
)

// rgbToClosestColorIndex picks one of the ADI-2's five hues, or monochrome.
//
// Two earlier versions got this wrong in opposite directions. The first
// required all three channels below 20 to call something monochrome, so a
// near-black like 9,15,27 escaped on one channel and was then matched by
// Euclidean distance against six saturated colours - all far away, winner
// arbitrary, and it came out Green. The fix tested the mean instead, below 50
// or above 200, which swung much too far the other way: a dark saturated red
// means 46 and a pale cyan means 230, so both were swallowed by monochrome.
//
// Brightness was never the right question. Monochrome is for colours with no
// hue - white, black and grey - so the test is saturation. Everything with a
// hue is then matched on hue angle rather than RGB distance, because RGB
// distance is itself brightness-sensitive: a dark red sits closer to black
// than to red, which is how a red screen could come back as something else.
func rgbToClosestColorIndex(r, g, b int) int {
	klog.V(3).Info(r, g, b)

	value := math.Max(float64(r), math.Max(float64(g), float64(b)))
	hue, saturation := hueOf(r, g, b)
	if value < monochromeValue || saturation < monochromeSaturation {
		return meterColorMonochrome
	}

	closestIndex := meterColorMonochrome
	best := math.MaxFloat64
	for _, colorInfo := range predefinedColors {
		target, _ := hueOf(int(colorInfo.R), int(colorInfo.G), int(colorInfo.B))
		if gap := hueGap(hue, target); gap < best {
			best = gap
			closestIndex = colorInfo.Index
		}
	}
	return closestIndex
}

func colorDistance(c1, c2 color.RGBA) float64 {

	// Calculate Euclidean distance between colors
	rDiff := int(c2.R) - int(c1.R)
	gDiff := int(c2.G) - int(c1.G)
	bDiff := int(c2.B) - int(c1.B)

	distance := math.Sqrt(float64(rDiff*rDiff + gDiff*gDiff + bDiff*bDiff))

	return distance
}
