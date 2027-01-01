package term

import (
	"fmt"
	"math"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/gdamore/tcell/v2"
)

// speakerSets is what the server says of the speaker sets.
type speakerSets struct {
	Sets []struct {
		ID       string `json:"id"`
		Name     string `json:"name"`
		Layout   string `json:"layout"`
		Speakers []struct {
			Target string  `json:"target"`
			Role   string  `json:"role"`
			Trim   float64 `json:"trim"`
			Swap   bool    `json:"swap"`
		} `json:"speakers"`
	} `json:"sets"`
	Selected string `json:"selected"`
	Dim      *struct {
		Set   string             `json:"set"`
		After map[string]float64 `json:"after"`
	} `json:"dim"`
}

// speaker is one output of a set as it stands now.
type speaker struct {
	name, role  string
	trim, level float64
	mute, known bool
	swap        bool
	low         float64
	cell        *cell
}

// output reads "ch:out/3" from TotalMix, or "adi:3" from the ADI-2.
func (v *view) output(target string) speaker {
	if address, ok := strings.CutPrefix(target, "adi:"); ok {
		volume, known := v.feed.adi[address]["12"]
		one := speaker{name: map[string]string{"3": "ADI-2 Line Out", "6": "ADI-2 Phones", "9": "ADI-2 Phones 3/4"}[address],
			level: volume / 10, mute: v.feed.adi[address]["15"] > 0.5, known: known && v.feed.adiOn, low: -114.5}
		return one
	}
	for _, c := range v.feed.channels {
		if "ch:"+c.Key == target {
			keys := []string{c.Key}
			if v.feed.stereo[c.Key] {
				keys = append(keys, "out/"+strconv.Itoa(c.Index+1))
			}
			return speaker{name: c.Name, level: c.Level, mute: c.Mute, known: v.feed.online, low: faderLow,
				cell: &cell{name: c.Name, bus: "out", keys: keys, ch: c}}
		}
	}
	return speaker{name: target, low: faderLow}
}

func (v *view) speakersOf(at int) (list []speaker) {
	for _, sp := range v.feed.speakers.Sets[at].Speakers {
		one := v.output(sp.Target)
		one.role, one.trim, one.swap = sp.Role, sp.Trim, sp.Swap
		list = append(list, one)
	}
	return list
}

// listening is a set's level, read as the server does: from the first speaker that is on
// and not the subwoofer.
func listening(list []speaker) (float64, bool) {
	at := slices.IndexFunc(list, func(o speaker) bool { return o.known && o.level > o.low && o.role != "LFE" })
	if at < 0 {
		at = slices.IndexFunc(list, func(o speaker) bool { return o.known && o.level > o.low })
	}
	if at < 0 {
		at = max(0, slices.IndexFunc(list, func(o speaker) bool { return o.role != "LFE" }))
	}
	if at >= len(list) || !list[at].known {
		return 0, false
	}
	return list[at].level - list[at].trim, true
}

func allMuted(list []speaker, sub bool) bool {
	seen := false
	for _, o := range list {
		if (o.role == "LFE") != sub {
			continue
		}
		if !o.known || !o.mute {
			return false
		}
		seen = true
	}
	return seen
}

func (v *view) dimmed(at int) bool {
	set, dim := v.feed.speakers.Sets[at], v.feed.speakers.Dim
	if dim == nil || dim.Set != set.ID {
		return false
	}
	for _, sp := range set.Speakers {
		if o := v.output(sp.Target); o.known && math.Abs(o.level-dim.After[sp.Target]) > 0.3 {
			return false
		}
	}
	return true
}

// act sends one change to a set. A switch that would be much louder is asked about.
func (v *view) act(id string, body map[string]interface{}) {
	what := "speakers"
	for key := range body {
		what += " " + key
	}
	body["set"] = id
	v.out.put(what, func() error {
		var said struct {
			OK   *bool   `json:"ok"`
			Rise float64 `json:"rise"`
			Note string  `json:"note"`
		}
		if err := v.client.call("POST", "/api/speakers/act", body, &said); err != nil {
			return err
		}
		if said.Note != "" {
			v.out.say(said.Note)
		}
		if said.OK != nil && !*said.OK {
			v.feed.mu.Lock()
			defer v.feed.mu.Unlock()
			v.asking = &sheet{title: fmt.Sprintf("%.0f dB louder than it was", said.Rise), list: []string{"Leave it", "Play it"}, pick: func(i int) {
				if i == 1 {
					v.act(id, map[string]interface{}{"select": true, "confirm": true})
				}
			}}
		}
		return nil
	})
}

func (v *view) speakerKey(e *tcell.EventKey, now time.Time) {
	v.feed.mu.Lock()
	defer v.feed.mu.Unlock()
	sets := v.feed.speakers.Sets
	if len(sets) == 0 {
		return
	}
	v.setAt = max(0, min(v.setAt, len(sets)-1))
	switch e.Key() {
	case tcell.KeyUp:
		v.setAt = max(0, v.setAt-1)
		return
	case tcell.KeyDown:
		v.setAt = min(len(sets)-1, v.setAt+1)
		return
	case tcell.KeyEnter:
		v.act(sets[v.setAt].ID, map[string]interface{}{"select": true})
		return
	}
	// The rest is for the set that plays, whichever is marked.
	at := v.playing()
	if at < 0 {
		return
	}
	id := sets[at].ID
	level := func() float64 {
		if s, ok := v.sent["speakers"]; ok && time.Since(s.at) < keepSent {
			return s.value
		}
		if i := v.playing(); i >= 0 {
			if db, known := listening(v.speakersOf(i)); known {
				return db
			}
		}
		return faderLow
	}
	set := func(db float64) {
		v.sent["speakers"] = sent{db, now}
		v.act(id, map[string]interface{}{"level": db})
	}
	list := v.speakersOf(at)
	_, known := listening(list)
	switch r := e.Rune(); {
	case (r == '+' || r == '=') && known:
		set(min(faderHigh, level()+1))
	case r == '-' && known:
		set(max(faderLow, level()-1))
	case r == 'l' && known:
		v.asking = typeLevel(sets[at].Name+", dB", level, faderLow, faderHigh, set)
	case r == 'm':
		v.act(id, map[string]interface{}{"mute": !allMuted(list, false)})
	case r == 'd':
		v.act(id, map[string]interface{}{"dim": !v.dimmed(at)})
	case r == 's' && slices.ContainsFunc(list, func(o speaker) bool { return o.role == "LFE" }):
		v.act(id, map[string]interface{}{"sub": allMuted(list, true)})
	}
}

// playing is the chosen set, or -1.
func (v *view) playing() int {
	for i, set := range v.feed.speakers.Sets {
		if set.ID == v.feed.speakers.Selected {
			return i
		}
	}
	return -1
}

func (v *view) speakerPage(s tcell.Screen, room area, now time.Time, dt float64) {
	sets := v.feed.speakers.Sets
	if len(sets) == 0 {
		text(s, 2, room.y+1, room.w-4, dim, "No speaker sets yet. Make them on the Overview of the web console.")
		return
	}
	v.setAt = max(0, min(v.setAt, len(sets)-1))
	playing, y := v.playing(), room.y
	for i, set := range sets {
		if y >= room.y+room.h {
			return
		}
		list := v.speakersOf(i)
		if level := (area{34, y, 9, 1}); i == playing {
			v.takes(area{0, y, room.w, 1}, func(int, int) { v.setAt = i }, nil)
			v.takes(level, func(int, int) { v.setAt = i; v.tap('l') }, func(step int) { v.tap(map[int]rune{-1: '+', 1: '-'}[step]) })
		} else {
			v.takes(area{0, y, room.w, 1}, func(int, int) {
				if v.setAt == i { // the second click plays it
					v.tapKey(tcell.KeyEnter)
				}
				v.setAt = i
			}, nil)
		}
		text(s, 2, y, 24, bright, set.Name)
		text(s, 27, y, 8, dim, set.Layout)
		if db, known := listening(list); known {
			textRight(s, 34, y, 9, bright, faderText(db, true))
		}
		x := 46
		if i == playing {
			x += text(s, x, y, room.w-x, accent.Bold(true), "chosen") + 2
			if allMuted(list, false) {
				x += text(s, x, y, room.w-x, alarm.Bold(true), "MUTE") + 2
			}
			if v.dimmed(i) {
				x += text(s, x, y, room.w-x, alarm.Bold(true), "DIM") + 2
			}
			if allMuted(list, true) {
				text(s, x, y, room.w-x, dim, "sub off")
			}
		}
		if i == v.setAt {
			text(s, 0, y, 1, accent, "▶")
			tint(s, y, room.w)
		}
		y++
	}
	list := v.speakersOf(v.setAt)
	base, known := listening(list)
	y++
	if y >= room.y+room.h {
		return
	}
	if v.spatial && v.around(s, area{room.x, y, room.w, room.y + room.h - y}, list, sets[v.setAt].Layout, now, dt) {
		return
	}
	bar := 48
	run := max(0, room.w-bar-15)
	text(s, 2, y, 20, dim, "Speaker")
	textRight(s, 26, y, 9, dim, "Level")
	textRight(s, 36, y, 8, dim, "Trim")
	textRight(s, bar+run, y, 14, dim, "RMS    Peak")
	y++
	for _, o := range list {
		if y >= room.y+room.h {
			return
		}
		text(s, 2, y, 4, accent, o.role)
		text(s, 7, y, 18, plain, o.name)
		if !o.known {
			textRight(s, 24, y, 12, dim, "not reported")
			y++
			continue
		}
		textRight(s, 26, y, 9, bright, faderText(o.level, true))
		// Where the saved trim would put it, when that is somewhere else.
		if by := max(base+o.trim, o.low) - o.level; known && math.Abs(by) > 0.3 {
			textRight(s, 36, y, 8, dim, fmt.Sprintf("%+.1f", by))
		} else if known {
			textRight(s, 36, y, 8, dim, "same")
		}
		if o.mute {
			text(s, 46, y, 1, alarm.Reverse(true), "M")
		}
		if o.cell != nil && run > 4 {
			v.lanes(s, area{bar, y, run, 1}, *o.cell, now, dt)
			rms := noLevel
			for _, key := range o.cell.keys {
				if pair, ok := v.feed.rms[key]; ok && v.hasRMS(now) {
					rms = max(rms, pair[0])
				}
			}
			textRight(s, bar+run, y, 7, plain, figure(rms))
			textRight(s, bar+run+7, y, 7, plain, figure(v.top(*o.cell, now)))
		}
		y++
	}
	if y+1 < room.y+room.h {
		text(s, 2, y+1, room.w-4, dim, "The level moves all speakers alike. Trim: by how much restoring the saved trims in the web console would move them.")
	}
}
