// portfind reads a rear-panel photograph and reports the outline of
// every connector on it, as fractions of the image.
//
// Hand-measuring sockets off a grid got the TRS rows close and the
// D-subs wrong, and "close" is visible the moment a mark sits over a
// photograph of the thing it is marking. The panels are dark and the
// connectors are bright metal, so the outlines are in the image and can
// be read rather than estimated: threshold on luminance, label the
// connected components, drop the ones too small or too large to be a
// socket, and report each one.
//
// It reports the silhouette, not just a box. For each component it
// walks a fixed number of scan rows and records where the component
// starts and ends on that row, which traces the left and right profile
// of the connector. Joined up, that is a polygon in the shape of the
// thing - a D-sub's raked trapezoid, a BNC's collar, a TOSLINK's
// square - expressed in percentages of its own bounding box, which is
// exactly what a CSS clip-path wants. A convex connector seen head-on
// is captured exactly by its profile, and every connector on these
// panels is convex.
//
//	go run ./tools/portfind web_static/img/adi8qs-back.png 150
package main

import (
	"fmt"
	"image"
	_ "image/png"
	"os"
	"sort"
	"strconv"
	"strings"
)

// rows is how many scan lines the profile is sampled on. Twelve is
// enough for a trapezoid or a disc at these sizes and keeps the
// generated clip-path short enough to read in the source.
const rows = 20

type comp struct {
	x0, y0, x1, y1 int
	area           int
	px             []int // member pixels, for the profile trace
}

func main() {
	if len(os.Args) < 2 {
		fmt.Fprintln(os.Stderr, "usage: portfind <png> [threshold]")
		os.Exit(2)
	}
	thr := 150
	if len(os.Args) > 2 {
		thr, _ = strconv.Atoi(os.Args[2])
	}
	// Some connectors are darker than the panel rather than brighter -
	// a DIN socket's black plastic, a TOSLINK's shutter, the IEC inlet.
	// They are found the same way with the test turned round.
	dark := len(os.Args) > 3 && os.Args[3] == "dark"
	// Some connectors are neither brighter nor darker than everything
	// else - an IEC inlet's body sits between the black recess around
	// it and the panel beyond, so no single threshold separates it.
	// band lo hi keeps the pixels between two luminances instead.
	band := len(os.Args) > 4 && os.Args[3] == "band"
	hi := 255
	if band {
		thr, _ = strconv.Atoi(os.Args[4])
		hi, _ = strconv.Atoi(os.Args[5])
	}
	// A connector often thresholds as several pieces rather than one -
	// a TOSLINK comes out as its two side walls, a DIN as an arc here
	// and an arc there - because the parts of it that read as dark are
	// not joined at this resolution. Growing the mask by a pixel or two
	// before labelling joins the pieces of one connector without
	// joining two connectors, which are further apart than that.
	grow := 0
	if band {
		if len(os.Args) > 6 {
			grow, _ = strconv.Atoi(os.Args[6])
		}
	} else if len(os.Args) > 4 {
		grow, _ = strconv.Atoi(os.Args[4])
	}

	// scan mode: print every run of bright pixels across one row, as
	// fractions. A connector's left and right edge on its own centre
	// line is the least ambiguous measurement there is, and it settles
	// an argument between a detection and what the eye sees.
	if len(os.Args) > 3 && os.Args[2] == "scan" {
		scan(os.Args[1], os.Args[3], os.Args[4], len(os.Args) > 5 && os.Args[5] == "dark")
		return
	}

	// probe mode: print a luminance map around a point, so a threshold
	// is chosen from what is in the image rather than guessed at.
	if len(os.Args) > 3 && os.Args[2] == "probe" {
		probe(os.Args[1], os.Args[3], os.Args[4])
		return
	}

	f, err := os.Open(os.Args[1])
	if err != nil {
		panic(err)
	}
	defer f.Close()
	img, _, err := image.Decode(f)
	if err != nil {
		panic(err)
	}
	b := img.Bounds()
	w, h := b.Dx(), b.Dy()

	// Luminance mask. The panel face and its lettering are dark; the
	// connectors, their shells and their screws are bright.
	bright := make([]bool, w*h)
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			r, g, bl, _ := img.At(b.Min.X+x, b.Min.Y+y).RGBA()
			lum := (299*int(r>>8) + 587*int(g>>8) + 114*int(bl>>8)) / 1000
			switch {
			case band:
				bright[y*w+x] = lum >= thr && lum <= hi
			case dark:
				bright[y*w+x] = lum <= thr
			default:
				bright[y*w+x] = lum >= thr
			}
		}
	}

	for g := 0; g < grow; g++ {
		next := make([]bool, w*h)
		copy(next, bright)
		for y := 0; y < h; y++ {
			for x := 0; x < w; x++ {
				if !bright[y*w+x] {
					continue
				}
				for _, d := range [4][2]int{{1, 0}, {-1, 0}, {0, 1}, {0, -1}} {
					nx, ny := x+d[0], y+d[1]
					if nx >= 0 && ny >= 0 && nx < w && ny < h {
						next[ny*w+nx] = true
					}
				}
			}
		}
		bright = next
	}

	// Flood fill each component iteratively - a recursive fill blows the
	// stack on a panel where one shell is tens of thousands of pixels.
	seen := make([]bool, w*h)
	var found []comp
	stack := make([]int, 0, 4096)
	for start := 0; start < w*h; start++ {
		if !bright[start] || seen[start] {
			continue
		}
		seen[start] = true
		stack = append(stack[:0], start)
		cur := comp{x0: start % w, y0: start / w, x1: start % w, y1: start / w}
		for len(stack) > 0 {
			p := stack[len(stack)-1]
			stack = stack[:len(stack)-1]
			cur.area++
			cur.px = append(cur.px, p)
			px, py := p%w, p/w
			if px < cur.x0 {
				cur.x0 = px
			}
			if px > cur.x1 {
				cur.x1 = px
			}
			if py < cur.y0 {
				cur.y0 = py
			}
			if py > cur.y1 {
				cur.y1 = py
			}
			for _, d := range [4][2]int{{1, 0}, {-1, 0}, {0, 1}, {0, -1}} {
				nx, ny := px+d[0], py+d[1]
				if nx < 0 || ny < 0 || nx >= w || ny >= h {
					continue
				}
				q := ny*w + nx
				if bright[q] && !seen[q] {
					seen[q] = true
					stack = append(stack, q)
				}
			}
		}
		found = append(found, cur)
	}

	// A socket is a decent fraction of the panel's height and not the
	// whole chassis. These bounds are in units of the panel height, so
	// they hold whatever resolution the photograph is.
	// A socket is a decent fraction of the panel's height. A front
	// panel lamp is not - it is a few pixels across - so the bounds
	// are settable rather than fixed, and the same detector finds
	// both. PORTFIND_MIN and PORTFIND_MAX are fractions of the
	// panel's height.
	minF, maxF := 0.06, 0.95
	if v := os.Getenv("PORTFIND_MIN"); v != "" {
		minF, _ = strconv.ParseFloat(v, 64)
	}
	if v := os.Getenv("PORTFIND_MAX"); v != "" {
		maxF, _ = strconv.ParseFloat(v, 64)
	}
	minSide := float64(h) * minF
	maxSide := float64(h) * maxF
	var keep []comp
	for _, c := range found {
		bw := float64(c.x1 - c.x0 + 1)
		bh := float64(c.y1 - c.y0 + 1)
		if bh < minSide || bh > maxSide || bw < minSide*0.5 || bw > float64(w)*maxF*0.37 {
			continue
		}
		keep = append(keep, c)
	}
	sort.Slice(keep, func(i, j int) bool { return keep[i].x0 < keep[j].x0 })

	fmt.Printf("# %s  %dx%d  threshold %d  %d components\n", os.Args[1], w, h, thr, len(keep))
	for _, c := range keep {
		bw := c.x1 - c.x0 + 1
		bh := c.y1 - c.y0 + 1
		fill := float64(c.area) / float64(bw*bh)
		shape := "rect"
		ar := float64(bw) / float64(bh)
		if fill < 0.88 && ar > 0.72 && ar < 1.38 {
			shape = "circle"
		}
		fmt.Printf("%8.4f %7.4f %7.4f %7.4f  fill %4.2f  %-6s  %s\n",
			(float64(c.x0)+float64(bw)/2)/float64(w),
			(float64(c.y0)+float64(bh)/2)/float64(h),
			float64(bw)/float64(w), float64(bh)/float64(h),
			fill, shape, profile(c, w))
	}
}

// profile traces the component's left and right edges down a fixed
// number of scan rows and returns them as a CSS polygon, in percentages
// of the component's own bounding box. Rows the component does not
// reach are skipped, so a shape that does not span its whole box still
// closes cleanly.
func profile(c comp, imgW int) string {
	bw := c.x1 - c.x0 + 1
	bh := c.y1 - c.y0 + 1
	lo := make([]int, rows)
	hi := make([]int, rows)
	for i := range lo {
		lo[i], hi[i] = 1<<30, -1
	}
	for _, p := range c.px {
		px, py := p%imgW, p/imgW
		band := (py - c.y0) * rows / bh
		if band >= rows {
			band = rows - 1
		}
		if px < lo[band] {
			lo[band] = px
		}
		if px > hi[band] {
			hi[band] = px
		}
	}
	pct := func(v, origin, span int) float64 {
		return float64(v-origin) * 100 / float64(span-1)
	}
	var left, right []string
	for i := 0; i < rows; i++ {
		if hi[i] < 0 {
			continue
		}
		y := pct(c.y0+(i*bh)/rows+bh/(2*rows), c.y0, bh)
		if y > 100 {
			y = 100
		}
		left = append(left, fmt.Sprintf("%.1f%% %.1f%%", pct(lo[i], c.x0, bw), y))
		right = append([]string{fmt.Sprintf("%.1f%% %.1f%%", pct(hi[i], c.x0, bw), y)}, right...)
	}
	return "polygon(" + strings.Join(append(left, right...), ", ") + ")"
}

func probe(path, xs, ys string) {
	f, err := os.Open(path)
	if err != nil {
		panic(err)
	}
	defer f.Close()
	img, _, err := image.Decode(f)
	if err != nil {
		panic(err)
	}
	b := img.Bounds()
	w, h := b.Dx(), b.Dy()
	fx, _ := strconv.ParseFloat(xs, 64)
	fy, _ := strconv.ParseFloat(ys, 64)
	cx, cy := int(fx*float64(w)), int(fy*float64(h))
	fmt.Printf("# %s %dx%d around %.4f,%.4f = px %d,%d\n", path, w, h, fx, fy, cx, cy)
	for y := cy - 10; y <= cy+10; y += 2 {
		if y < 0 || y >= h {
			continue
		}
		fmt.Printf("y=%4d ", y)
		for x := cx - 30; x <= cx+30; x += 2 {
			if x < 0 || x >= w {
				continue
			}
			r, g, bl, _ := img.At(b.Min.X+x, b.Min.Y+y).RGBA()
			lum := (299*int(r>>8) + 587*int(g>>8) + 114*int(bl>>8)) / 1000
			fmt.Printf("%4d", lum)
		}
		fmt.Println()
	}
}

func scan(path, ys, ts string, dark bool) {
	f, err := os.Open(path)
	if err != nil {
		panic(err)
	}
	defer f.Close()
	img, _, err := image.Decode(f)
	if err != nil {
		panic(err)
	}
	b := img.Bounds()
	w, h := b.Dx(), b.Dy()
	fy, _ := strconv.ParseFloat(ys, 64)
	thr, _ := strconv.Atoi(ts)
	y := int(fy * float64(h))
	fmt.Printf("# %s row y=%.4f (px %d) threshold %d\n", path, fy, y, thr)
	run := -1
	for x := 0; x <= w; x++ {
		on := false
		if x < w {
			r, g, bl, _ := img.At(b.Min.X+x, b.Min.Y+y).RGBA()
			lum := (299*int(r>>8) + 587*int(g>>8) + 114*int(bl>>8)) / 1000
			if dark {
				on = lum <= thr
			} else {
				on = lum >= thr
			}
		}
		if on && run < 0 {
			run = x
		} else if !on && run >= 0 {
			if x-run >= 3 {
				fmt.Printf("  %.4f .. %.4f   centre %.4f  width %.4f  (%d px)\n",
					float64(run)/float64(w), float64(x-1)/float64(w),
					(float64(run)+float64(x-1))/2/float64(w),
					float64(x-run)/float64(w), x-run)
			}
			run = -1
		}
	}
}
