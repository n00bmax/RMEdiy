package term

import (
	"fmt"
	"slices"
	"time"

	"github.com/gdamore/tcell/v2"
)

// In detail view all signals use the same horizontal axis. The send (or
// output fader) belongs to the strip, while readings belong to each side.
type detailLayout struct {
	name, flags, bar, numbers int
}

func columns(w int, mixer bool) detailLayout {
	name := max(10, min(24, w/4-5))
	bar := name + 9
	if mixer {
		bar += 10
	}
	return detailLayout{name, bar - 7, bar, w - 22}
}

// Keep both sides visible. Mixer follows the selected strip. Meters scrolls
// by channel and stops once the last complete channel fits.
func detailWindow(list []cell, lines, at int, mixer bool) (int, int) {
	first := 0
	if len(list) == 0 {
		return 0, 0
	}
	at = max(0, min(at, len(list)-1))
	if mixer {
		first = at
		left := (lines - len(list[at].keys)) / 2
		for first > 0 && len(list[first-1].keys) <= left {
			first--
			left -= len(list[first].keys)
		}
	} else {
		first = at
	}
	end := first
	for end < len(list) && len(list[end].keys) <= lines {
		lines -= len(list[end].keys)
		end++
	}
	if end == len(list) {
		for first > 0 && len(list[first-1].keys) <= lines {
			first--
			lines -= len(list[first].keys)
		}
	}
	return first, end
}

func (v *view) detailRows(s tcell.Screen, room area, now time.Time, dt float64) {
	mixer := v.page == pageMixer
	w, y := room.w, room.y
	var list []cell
	at := v.scroll
	var title string
	if mixer {
		list = v.mixerList()
		at = max(0, min(v.mixAt[v.mixRow], len(list)-1))
		title = mixerRows[v.mixRow].name
		if v.mixRow < 2 {
			title += " into " + v.outputName(v.into())
		}
	} else {
		list = v.withSignal(buses[v.busOf], now)
		title = rows[v.busOf]
	}
	if mixer {
		if on, ok := v.feed.controls["/globalmute"]; ok && on < .5 && slices.ContainsFunc(v.feed.channels, func(c channel) bool { return c.Mute }) {
			text(s, 1, y, w-2, alarm, "Global Mute is off. Channel mutes have no effect.")
			y++
		}
	}
	first, end := detailWindow(list, room.y+room.h-y-2, at, mixer)
	if !mixer {
		v.scroll = first
	}
	status := "dBFS"
	if len(list) > 0 {
		status = fmt.Sprintf("%d–%d of %d   dBFS", first+1, end, len(list))
	}
	text(s, 1, y, w-len([]rune(status))-3, accent.Bold(true), title)
	textRight(s, 1, y, w-2, dim, status)
	y++
	d := columns(w, mixer)
	text(s, 2, y, d.name, dim, "Channel")
	if mixer {
		control, flags := "Send dB", "M S"
		if v.mixRow == 2 {
			control, flags = "Gain dB", "M C"
		}
		textRight(s, d.flags-11, y, 9, dim, control)
		text(s, d.flags, y, 3, dim, flags)
	} else {
		text(s, d.flags+1, y, 3, dim, "Bus")
	}
	floor := floors[v.floorAt]
	width := d.numbers - d.bar
	next := 0
	for db := int(floor); db <= 0; db += 10 {
		if width < 36 && db != int(floor) && db != 0 && db%20 != 0 {
			continue
		}
		label := fmt.Sprint(db)
		pos := int(share(float64(db), floor)*float64(width-1) + .5)
		x := min(width-len(label), max(0, pos-len(label)/2))
		if db != 0 && (x < next || x+len(label) >= width-1) {
			continue
		}
		text(s, d.bar+x, y, len(label), dim, label)
		next = x + len(label) + 1
	}
	textRight(s, d.numbers, y, 21, dim, "RMS   Peak   Hold")
	y++
	if len(list) == 0 {
		msg := "No signal."
		if mixer {
			msg = "TotalMix has not sent its channels yet."
		}
		text(s, 2, y, w-3, dim, msg)
	}
	for i := first; i < end; i++ {
		c := list[i]
		selected := mixer && i == at
		style := bright
		if selected {
			style = accent.Bold(true)
			text(s, 0, y, 1, accent, "▶")
		}
		text(s, 2, y, d.name, style, c.name)
		if mixer {
			value, ok := v.fader(c, now)
			level, ink := "unknown", dim
			if ok {
				level = "off"
				if value > faderLow {
					level, ink = fmt.Sprintf("%+.1f", value), bright
				}
			}
			textRight(s, d.flags-11, y, 9, ink, level)
			if c.ch.Mute {
				text(s, d.flags, y, 1, alarm.Reverse(true), "M")
			}
			if v.lit(c) {
				flag := "S"
				if c.bus == "out" {
					flag = "C"
				}
				text(s, d.flags+2, y, 1, accent.Reverse(true), flag)
			}
		} else {
			bus := c.bus
			if bus == "madi" {
				bus = "cnv"
			}
			text(s, d.flags+1, y, 3, dim, bus)
		}
		for side, key := range c.keys {
			if len(c.keys) == 2 {
				text(s, d.bar-2, y, 1, dim, []string{"L", "R"}[side])
			}
			db := v.feed.level(key)
			if isRange(key) {
				stepsAcross(s, area{d.bar, y, width, 1}, steps8QS(db))
				textRight(s, d.numbers, y, 21, plain, ranges8QS[steps8QS(db)])
			} else {
				bar, held := v.meterValues(key, now, dt)
				barAcross(s, d.bar, y, width, bar, held, floor, true)
				avg := "--"
				if pair, ok := v.feed.rms[key]; ok && v.hasRMS(now) {
					avg = figure(pair[0])
				}
				textRight(s, d.numbers, y, 7, plain, avg)
				textRight(s, d.numbers+7, y, 7, levelStyle(db), figure(db))
				textRight(s, d.numbers+14, y, 7, levelStyle(held), figure(held))
			}
			if selected {
				for x := 0; x < w; x++ {
					r, marks, ink, _ := s.GetContent(x, y)
					_, bg, _ := ink.Decompose()
					if bg == tcell.ColorDefault || bg == well {
						s.SetContent(x, y, r, marks, ink.Background(tcell.NewRGBColor(22, 54, 69)))
					}
				}
			}
			y++
		}
	}
}

func levelStyle(v float64) tcell.Style {
	if v >= -.05 {
		return alarm
	}
	if v <= -99 {
		return dim
	}
	return plain
}
