package audio

import (
	"fmt"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"

	"github.com/n00bmax/RMEdiy/audiocap"
	"github.com/n00bmax/RMEdiy/internal/totalmix"
)

// audioFirst is where each kind of connector starts in TotalMix's channel
// list. A device that is not here is not guessed at.
var audioFirst = map[string]map[string]int{
	"UFX+": {"Analog": 0, "AES": 12, "ADAT": 14, "MADI": 30},
}

var (
	audioWave = regexp.MustCompile(`mfacewave(\d+)_`)
	audioName = regexp.MustCompile(`^(Analog|AES|ADAT|MADI)(?: \((\d+)[-+](\d+)\))?$`)
)

// audioWhole is how many channels the interface has on macOS and in ASIO, where it is one device
// with all of them in TotalMix's order. They stay that many at every sample rate
// (UFX+ manual, chapter 15.4). A device with another number is not guessed at.
var audioWhole = map[string]int{"UFX+": 94}

// audioBlock is one audio device, or a part of one, and the TotalMix channels it carries.
type audioBlock struct {
	audiocap.Endpoint
	side         string // pb or in
	first, count int
}

// audioASIO is the ASIO driver of an interface.
var audioASIO = map[string]string{"UFX+": "ASIO MADIface USB"}

var audioUnit = regexp.MustCompile(`\((\d+)\)$`)

// asioBlock is all inputs of the interface TotalMix is showing, as one device. The driver
// serves every unit that is connected, and its channel names end with the unit's number,
// which TotalMix shows too: "Fireface UFX+ (1)". Without that number it is not known
// which unit is meant, and none is taken.
func asioBlock(device string) (audioBlock, bool) {
	unit := audioUnit.FindStringSubmatch(device)
	for model, driver := range audioASIO {
		if unit == nil || !strings.Contains(device, model) {
			continue
		}
		kinds := []string{"Analog", "AES", "ADAT", "MADI"}
		b := audioBlock{Endpoint: audiocap.Endpoint{ID: "asio/" + driver, Name: driver, Device: device, Active: true}, side: "in", count: audioWhole[model]}
		for i, kind := range kinds {
			end := b.count
			if i+1 < len(kinds) {
				end = audioFirst[model][kinds[i+1]]
			}
			for n := audioFirst[model][kind]; n < end; n++ {
				b.ASIO = append(b.ASIO, fmt.Sprintf("%s %d (%s)", kind, n-audioFirst[model][kind]+1, unit[1]))
			}
		}
		return b, true
	}
	return audioBlock{}, false
}

// key says which TotalMix channel is heard there. An input carries the output of
// the same number while that has Loopback on. Until TotalMix has said, it is not
// known whose audio it is, and it has no name.
func (b audioBlock) key(channel int, desk *totalmix.Service) string {
	side, n := b.side, b.first+channel
	if side == "in" {
		looped, known := desk.LoopedBack(n)
		if !known {
			return ""
		}
		if looped {
			side = "out"
		}
	}
	return side + "/" + strconv.Itoa(n)
}

// audioBlocks finds the active devices of the interface TotalMix is showing.
// The names say which channels a device carries, but anybody can rename one, and
// Windows calls the first of them "Speakers". The driver keeps the same number
// for the same channels, and another entry with that number has the real name.
// Two devices can use one number, so the device is part of the comparison.
func audioBlocks(all []audiocap.Endpoint, device string, inputs bool) []audioBlock {
	var first map[string]int
	model := ""
	for name, f := range audioFirst {
		if strings.Contains(device, name) {
			model, first = name, f
		}
	}
	if first == nil {
		return nil
	}
	if slices.ContainsFunc(all, func(e audiocap.Endpoint) bool { return e.Total > 0 }) {
		return wholeBlocks(all, model, inputs)
	}
	type span struct{ first, count int }
	known := map[string]map[span]bool{}
	wave := func(e audiocap.Endpoint) string {
		m := audioWave.FindStringSubmatch(e.Path)
		if m == nil || !strings.Contains(e.Device, model) {
			return ""
		}
		return m[1]
	}
	for _, e := range all {
		w, m := wave(e), audioName.FindStringSubmatch(e.Name)
		if w == "" || m == nil {
			continue
		}
		from, to := 1, 2
		if m[2] != "" {
			from, _ = strconv.Atoi(m[2])
			to, _ = strconv.Atoi(m[3])
		}
		if known[w] == nil {
			known[w] = map[span]bool{}
		}
		known[w][span{first[m[1]] + from - 1, to - from + 1}] = true
	}
	var out []audioBlock
	for _, e := range all {
		if !e.Active || (!e.Render && !inputs) {
			continue
		}
		spans := known[wave(e)]
		if len(spans) != 1 {
			continue // no name to go by, or two that disagree
		}
		side := "in"
		if e.Render {
			side = "pb"
		}
		for s := range spans {
			out = append(out, audioBlock{Endpoint: e, side: side, first: s.first, count: s.count})
		}
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].side > out[j].side || (out[i].side == out[j].side && out[i].first < out[j].first)
	})
	return out
}

// wholeBlocks does the same on macOS. With two such interfaces nothing says which
// one TotalMix is showing, so neither is taken.
func wholeBlocks(all []audiocap.Endpoint, model string, inputs bool) []audioBlock {
	var out []audioBlock
	for _, e := range all {
		if !strings.Contains(e.Device, model) || e.Total != audioWhole[model] {
			continue
		}
		if len(out) > 0 && out[0].Path != e.Path {
			return nil
		}
		b := audioBlock{Endpoint: e, side: "in", first: e.First, count: e.Count}
		if e.Render {
			b.side = "pb"
		}
		out = append(out, b)
	}
	return slices.DeleteFunc(out, func(b audioBlock) bool { return b.side == "in" && !inputs })
}
