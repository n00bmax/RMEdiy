package term

import (
	"fmt"
	"math"
	"strings"

	"github.com/gdamore/tcell/v2"
)

// The meter colours of the console's Neon theme.
var (
	plain  = tcell.StyleDefault
	dim    = plain.Foreground(tcell.NewRGBColor(110, 125, 145))
	bright = plain.Foreground(tcell.NewRGBColor(230, 240, 250)).Bold(true)
	accent = plain.Foreground(tcell.NewRGBColor(0, 220, 240))
	alarm  = plain.Foreground(tcell.NewRGBColor(255, 70, 80))
	notice = plain.Foreground(tcell.NewRGBColor(255, 180, 70))
	well   = tcell.NewRGBColor(20, 26, 36)
)

func levelColour(db float64) tcell.Color {
	switch {
	case db >= -3:
		return tcell.NewRGBColor(255, 70, 80)
	case db >= -9:
		return tcell.NewRGBColor(240, 60, 180)
	case db >= -20:
		return tcell.NewRGBColor(140, 110, 255)
	}
	return tcell.NewRGBColor(0, 200, 225)
}

type area struct{ x, y, w, h int }

func text(s tcell.Screen, x, y, width int, style tcell.Style, line string) int {
	n := 0
	for _, r := range line {
		if n >= width {
			break
		}
		s.SetContent(x+n, y, r, nil, style)
		n++
	}
	return n
}

func textRight(s tcell.Screen, x, y, width int, style tcell.Style, line string) {
	n := len([]rune(line))
	text(s, x+max(0, width-n), y, min(width, n), style, line)
}

// frame draws a card's border with its title in it, and returns the room inside.
func frame(s tcell.Screen, a area, title string) area {
	if a.w < 4 || a.h < 3 {
		return area{}
	}
	for x := a.x + 1; x < a.x+a.w-1; x++ {
		s.SetContent(x, a.y, '─', nil, dim)
		s.SetContent(x, a.y+a.h-1, '─', nil, dim)
	}
	for y := a.y + 1; y < a.y+a.h-1; y++ {
		s.SetContent(a.x, y, '│', nil, dim)
		s.SetContent(a.x+a.w-1, y, '│', nil, dim)
	}
	s.SetContent(a.x, a.y, '╭', nil, dim)
	s.SetContent(a.x+a.w-1, a.y, '╮', nil, dim)
	s.SetContent(a.x, a.y+a.h-1, '╰', nil, dim)
	s.SetContent(a.x+a.w-1, a.y+a.h-1, '╯', nil, dim)
	text(s, a.x+2, a.y, a.w-4, bright, " "+title+" ")
	return area{a.x + 2, a.y + 1, a.w - 4, a.h - 2}
}

var (
	acrossParts = []rune(" ▏▎▍▌▋▊▉█")
	upwardParts = []rune(" ▁▂▃▄▅▆▇█")
)

// part is how much of cell i a bar of this length covers, in eighths.
func part(length float64, i int) int {
	return int(math.Round(8 * math.Max(0, math.Min(1, length-float64(i)))))
}

func share(db, floor float64) float64 {
	return math.Max(0, math.Min(1, (db-floor)/-floor))
}

// barAcross draws a level from left to right, and the held peak as a line.
func barAcross(s tcell.Screen, x, y, width int, db, held, floor float64, spaced bool) {
	length := share(db, floor) * float64(width)
	for i := range width {
		at := floor - floor*(float64(i)+0.5)/float64(width)
		fill := part(length, i)
		ink, glyph := levelColour(at), acrossParts[fill]
		if spaced && fill > 0 {
			// Leave a quarter cell between lanes. Fractional cells use
			// brightness so the end of the bar stays the same height.
			glyph = '▆'
			if fill < 8 {
				r, g, b := ink.RGB()
				k := int32(fill)
				ink = tcell.NewRGBColor(r*k/8, g*k/8, b*k/8)
			}
		}
		s.SetContent(x+i, y, glyph, nil, plain.Foreground(ink).Background(well))
	}
	if held > floor && width > 0 {
		s.SetContent(x+min(width-1, int(share(held, floor)*float64(width))), y, '▎', nil, bright.Background(well))
	}
}

func barUpward(s tcell.Screen, x, bottom, width, height int, db, held, floor float64) {
	length := share(db, floor) * float64(height)
	mark := -1
	if held > floor {
		mark = min(height-1, int(share(held, floor)*float64(height)))
	}
	for i := range height {
		at := floor - floor*(float64(i)+0.5)/float64(height)
		style, r := plain.Foreground(levelColour(at)).Background(well), upwardParts[part(length, i)]
		if i == mark && r == ' ' {
			style, r = bright.Background(well), '▁'
		}
		for c := range width {
			s.SetContent(x+c, bottom-i, r, nil, style)
		}
	}
}

// isRange says whether a channel reports a range and no level.
func isRange(key string) bool { return strings.HasPrefix(key, "madi/"+model8QS+"/") }

// stepsAcross draws the seven lights and the OVR light of an ADI-8 QS, all equally wide.
func stepsAcross(s tcell.Screen, a area, lit int) {
	each := max(2, a.w/len(edges8QS))
	for i, edge := range edges8QS {
		style := plain.Background(well)
		if i < lit {
			style = plain.Background(levelColour(edge))
		}
		for x := i * each; x < min(a.w, (i+1)*each-1); x++ {
			s.SetContent(a.x+x, a.y, ' ', nil, style)
		}
	}
}

// slider shows where a value stands between its ends.
func slider(s tcell.Screen, x, y, width int, share float64) {
	for i := range width {
		s.SetContent(x+i, y, '─', nil, dim)
	}
	s.SetContent(x+int(math.Round(max(0, min(1, share))*float64(width-1))), y, '●', nil, accent)
}

// pointer draws a value from -1 to +1 on a line with its middle marked.
func pointer(s tcell.Screen, x, y, width int, at float64, style tcell.Style) {
	for i := range width {
		s.SetContent(x+i, y, '─', nil, dim)
	}
	s.SetContent(x+width/2, y, '┼', nil, dim)
	s.SetContent(x+int(math.Round((math.Max(-1, math.Min(1, at))+1)/2*float64(width-1))), y, '●', nil, style)
}

func figure(db float64) string {
	if db <= -99 {
		return "--"
	}
	return fmt.Sprintf("%.1f", db)
}
