// attach gives each socket on a unit's map its traced outline.
//
// The map is web_static/img/<unit>-back.svg. Put a <rect> with an id roughly over
// the socket first; this turns it into a <polygon> in the socket's real outline, as
// tools/portfind traced it from the photograph. A D-sub is not a trapezoid, and an
// IEC inlet has a chamfer, so an outline drawn by hand is visibly wrong.
//
//	go run ./tools/portfind web_static/img/adi8qs-back.png 120 > .tmp/qs-120.txt
//	go run ./tools/portfind/attach adi8qs-back .tmp/qs-120.txt .tmp/qs-dark.txt
package main

import (
	"fmt"
	"math"
	"os"
	"regexp"
	"sort"
	"strconv"
	"strings"
)

type point struct{ x, y float64 }

// trace is one line of portfind's output: a box as fractions of the picture and an
// outline in percentages of that box.
type trace struct {
	cx, cy, w, h float64
	outline      []point
}

var (
	traceLine = regexp.MustCompile(`^\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+fill\s+[\d.]+\s+\w+\s+(polygon\(.*\))\s*$`)
	percent   = regexp.MustCompile(`([\d.]+)% ([\d.]+)%`)
	viewBox   = regexp.MustCompile(`viewBox="0 0 ([\d.]+) ([\d.]+)"`)
	rect      = regexp.MustCompile(`(?s)(<rect\b[^>]*>)(.*?)</rect>`)
	attribute = regexp.MustCompile(`([\w-]+)="([^"]*)"`)
)

func main() {
	if len(os.Args) < 3 {
		fmt.Fprintln(os.Stderr, "usage: attach <unit>-back <portfind output> ...")
		os.Exit(2)
	}
	if err := run("web_static/img/"+os.Args[1]+".svg", os.Args[2:]); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run(path string, found []string) error {
	var traces []trace
	for _, name := range found {
		text, err := os.ReadFile(name)
		if err != nil {
			return err
		}
		traces = append(traces, readTraces(string(text))...)
	}
	svg, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	out, attached, missing, err := attach(string(svg), traces)
	if err != nil {
		return fmt.Errorf("%s: %w", path, err)
	}
	for _, id := range missing {
		fmt.Println("  no trace for", id)
	}
	fmt.Printf("attached %d traced outlines to %s\n", attached, path)
	return os.WriteFile(path, []byte(out), 0o644)
}

func num(s string) float64 {
	v, _ := strconv.ParseFloat(s, 64)
	return v
}

func readTraces(text string) (out []trace) {
	for _, line := range strings.Split(text, "\n") {
		m := traceLine.FindStringSubmatch(strings.TrimRight(line, "\r"))
		if m == nil {
			continue
		}
		t := trace{cx: num(m[1]), cy: num(m[2]), w: num(m[3]), h: num(m[4])}
		for _, p := range percent.FindAllStringSubmatch(m[5], -1) {
			t.outline = append(t.outline, point{num(p[1]), num(p[2])})
		}
		out = append(out, t)
	}
	return out
}

func ratio(a, b float64) float64 { return max(a, b) / max(min(a, b), 1e-6) }

// usable: a trace has to be the size of the socket and span its own box. Several
// passes over one photograph leave a clean trace and some fragments around a socket,
// and a fragment is often the nearer one. Size rejects a bar of shadow; the span
// rejects a partial outline whose box is right and whose shape is not.
func (t trace) usable(w, h float64) bool {
	if ratio(t.w, w) > 1.3 || ratio(t.h, h) > 1.3 {
		return false
	}
	half := len(t.outline) / 2
	if half == 0 {
		return false
	}
	span := 0.0
	for i := range half {
		span += t.outline[len(t.outline)-1-i].x - t.outline[i].x
	}
	return span/float64(half) >= 60
}

// nearest is the closest trace that is usable, not the closest one.
func nearest(traces []trace, x, y, w, h float64) *trace {
	type candidate struct {
		away float64
		t    *trace
	}
	var near []candidate
	for i := range traces {
		t := &traces[i]
		away := math.Pow((t.cx-x)/max(w, 0.01), 2) + math.Pow((t.cy-y)/0.30, 2)
		if away <= 1 && t.usable(w, h) {
			near = append(near, candidate{away, t})
		}
	}
	if len(near) == 0 {
		return nil
	}
	sort.SliceStable(near, func(i, j int) bool { return near[i].away < near[j].away })
	return near[0].t
}

func attach(svg string, traces []trace) (out string, attached int, missing []string, err error) {
	size := viewBox.FindStringSubmatch(svg)
	start := strings.Index(svg, `<g id="sockets"`)
	if size == nil || start < 0 {
		return "", 0, nil, fmt.Errorf("no viewBox or no sockets group")
	}
	length := strings.Index(svg[start:], "</g>")
	if length < 0 {
		return "", 0, nil, fmt.Errorf("the sockets group does not end")
	}
	end := start + length
	W, H := num(size[1]), num(size[2])
	sockets := rect.ReplaceAllStringFunc(svg[start:end], func(whole string) string {
		m := rect.FindStringSubmatch(whole)
		at := map[string]string{}
		for _, a := range attribute.FindAllStringSubmatch(m[1], -1) {
			at[a[1]] = a[2]
		}
		w, h := num(at["width"])/W, num(at["height"])/H
		best := nearest(traces, num(at["x"])/W+w/2, num(at["y"])/H+h/2, w, h)
		if best == nil {
			missing = append(missing, at["id"])
			return whole
		}
		// The outline is in percentages of the trace's own box, so the box has to
		// come from the same place.
		points := make([]string, len(best.outline))
		for i, p := range best.outline {
			points[i] = fmt.Sprintf("%.2f,%.2f",
				(best.cx-best.w/2+p.x/100*best.w)*W, (best.cy-best.h/2+p.y/100*best.h)*H)
		}
		attached++
		return fmt.Sprintf(`<polygon id="%s" points="%s">%s</polygon>`, at["id"], strings.Join(points, " "), m[2])
	})
	return svg[:start] + sockets + svg[end:], attached, missing, nil
}
