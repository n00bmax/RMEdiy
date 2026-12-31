package madi

import (
	"encoding/xml"
	"os"
	"strings"
	"testing"

	"github.com/n00bmax/RMEdiy/internal/converters"
)

// panelIDs reads the ids off a unit's vector maps.
func panelIDs(t *testing.T, slug string) (ports, lamps map[string]bool) {
	t.Helper()
	type shape struct {
		ID string `xml:"id,attr"`
	}
	ports, lamps = map[string]bool{}, map[string]bool{}
	for _, face := range []string{"front", "back"} {
		data, err := os.ReadFile("../../web_static/img/" + slug + "-" + face + ".svg")
		if err != nil {
			t.Fatal(err)
		}
		var f struct {
			Groups []struct {
				shape
				Circles  []shape `xml:"circle"`
				Rects    []shape `xml:"rect"`
				Polygons []shape `xml:"polygon"`
			} `xml:"g"`
		}
		if err := xml.Unmarshal(data, &f); err != nil {
			t.Fatalf("%s %s: %v", slug, face, err)
		}
		into := map[string]map[string]bool{"sockets": ports, "lamps": lamps}
		for _, g := range f.Groups {
			for _, s := range append(append(g.Circles, g.Rects...), g.Polygons...) {
				if m := into[g.ID]; m != nil {
					if m[s.ID] {
						t.Errorf("%s: %q is on the map twice", slug, s.ID)
					}
					m[s.ID] = true
				}
			}
		}
	}
	return ports, lamps
}

// Every lamp and socket a decoder names has a place on the picture, and every
// lamp on a picture is either decoded or listed here as not in the dump.
func TestPanelsMatchThePictures(t *testing.T) {
	big, da := map[int]int{3: 2}, map[int]int{3: 1}
	for _, c := range []struct {
		slug    string
		model   int
		set     map[int]int
		missing string
	}{
		{"m16ad", converters.ModelMSeries, nil, "midi-din midi-madi"},
		{"m32ad", converters.ModelMSeries, big, "midi-din midi-madi"},
		{"m16da", converters.ModelMSeries, da, "midi-din midi-madi"},
		{"m32da", converters.ModelMSeries, map[int]int{3: 3}, "midi-din midi-madi"},
		{"micstasy", converters.ModelMicstasy, nil, "remote-midi remote-optn"},
		{"dmc842", converters.ModelDMC842, nil, "remote-midi remote-optn par-"},
		{"adi642", converters.ModelADI642, nil, ""},
		{"adi648", converters.ModelADI648, map[int]int{0x20: 4}, "midi-din midi-madi matrix-in- matrix-out-"},
		{"octamicxtc", converters.ModelOctaMic, nil, "midi- sig-"},
	} {
		d, _ := reportOf(t, madiDump(c.model, 0, c.set, 87))
		ports, lamps := panelIDs(t, c.slug)
		for id := range d.Report.Panel {
			if !lamps[id] {
				t.Errorf("%s: lamp %q is decoded and not on the picture", c.slug, id)
			}
		}
		for id := range d.Report.Sockets {
			if !ports[id] {
				t.Errorf("%s: socket %q is reported and not on the picture", c.slug, id)
			}
		}
	next:
		for id := range lamps {
			if _, ok := d.Report.Panel[id]; ok {
				continue
			}
			for _, m := range strings.Fields(c.missing) {
				if id == m || strings.HasSuffix(m, "-") && strings.HasPrefix(id, m) {
					continue next
				}
			}
			t.Errorf("%s: lamp %q is on the picture and never decoded", c.slug, id)
		}
	}
}

func expectPanel(t *testing.T, r *converters.MADIReport, want map[string]string) {
	t.Helper()
	for id, v := range want {
		if r.Panel[id] != v {
			t.Errorf("lamp %s is %q, want %q", id, r.Panel[id], v)
		}
	}
}

// A chosen clock without a signal flashes, on every unit.
func TestAMissingClockSourceFlashes(t *testing.T) {
	d, _ := reportOf(t, madiDump(converters.ModelADI642, 0, map[int]int{80: 2}, 88))
	expectPanel(t, d.Report, map[string]string{"clock-aes": "flash", "clock-madi": "off"})
	d, _ = reportOf(t, madiDump(converters.ModelADI642, 0, map[int]int{80: 2, 85: 4}, 88))
	expectPanel(t, d.Report, map[string]string{"clock-aes": "on"})
	d, _ = reportOf(t, madiDump(converters.ModelADI648, 0, map[int]int{0x20: 5}, 0x40))
	expectPanel(t, d.Report, map[string]string{"clock-adat": "flash", "clock-madi": "off"})
	d, _ = reportOf(t, madiDump(converters.ModelADI648, 0, map[int]int{0x20: 4, 2: 2}, 0x40))
	expectPanel(t, d.Report, map[string]string{"clock-madi": "on"})
}

func TestPanelLampsFollowTheManuals(t *testing.T) {
	// M-32 DA: +24 dBu, optical chosen and redundancy on coax, locked and not
	// synced, word clock chosen with none there, quad speed, MADI remote.
	d, _ := reportOf(t, madiDump(converters.ModelMSeries, 0, map[int]int{0: 0b1001000, 1: 0b0100010, 2: 0b1000100, 3: 0b1100011, 6: 2}, 40))
	expectPanel(t, d.Report, map[string]string{"level-24": "on", "level-19": "on", "level-13": "off", "block-33": "on",
		"in-opt": "flash", "in-bnc": "on", "madi-sync": "flash", "clock-wck": "flash", "clock-madi": "off", "speed-qs": "on",
		"hold-ar": "on", "hold-on": "off", "remote-madi": "on", "adat-sync-1": "off"})
	if s := d.Report.Sockets["madi-bnc-in"]; s.State != "live" || s.Why != "locked, NOT synced" {
		t.Errorf("coaxial input: %+v", s)
	}
	if s := d.Report.Sockets["midi-in"]; s.State != "idle" {
		t.Errorf("DIN sockets with MADI remote: %+v", s)
	}

	d, _ = reportOf(t, madiDump(converters.ModelMicstasy, 0, map[int]int{0: 85, 1: 1, 2: 0b1010001, 24: 0b0010000}, 26))
	expectPanel(t, d.Report, map[string]string{"48v-1": "on", "ms-1": "on", "ms-2": "on", "ms-3": "off", "inst-1": "on",
		"clock-aes": "flash", "clock-441": "off"})
	if d.Report.Displays[0] != "76.5" || d.Report.Displays[1] != "-09" {
		t.Errorf("gain displays %q", d.Report.Displays[:2])
	}
	if d.Report.Sockets["in-1"].State != "idle" || d.Report.Sockets["in-2"].State != "live" {
		t.Error("the front input is chosen on mic 1 and the rear one on mic 2")
	}

	d, _ = reportOf(t, madiDump(converters.ModelDMC842, 0, map[int]int{0: 6, 1: 2, 18: 0b0000001}, 23))
	expectPanel(t, d.Report, map[string]string{"stereo-1": "on", "stereo-2": "on", "stereo-3": "off", "sync-1": "flash", "sync-2": "off"})
	if d.Report.Displays[0] != "06" || d.Report.Displays[1] != "" {
		t.Errorf("gain displays %q", d.Report.Displays[:2])
	}
}

// Special cases from the operating chapters, which the MIDI tables leave out.
func TestSpecialCasesFromTheManuals(t *testing.T) {
	// Micstasy on its internal clock: a lamp flashes for an input out of sync.
	d, _ := reportOf(t, madiDump(converters.ModelMicstasy, 0, map[int]int{26: 0b0001101}, 26))
	expectPanel(t, d.Report, map[string]string{"clock-int": "on", "clock-optn": "flash", "clock-aes": "off", "clock-wck": "off"})
	if s := d.Report.Sockets["word-in"].State; s != "unknown" {
		t.Errorf("word clock is not chosen and its socket reads %q", s)
	}
	// M-32 DA on ADAT clock: only ADAT 1 is the reference.
	d, f := reportOf(t, madiDump(converters.ModelMSeries, 0, map[int]int{0: 0b1001, 1: 0b1000000, 2: 0b1000, 3: 3, 5: 1}, 40))
	expectPanel(t, d.Report, map[string]string{"clock-adat": "flash", "hold-on": "on", "hold-ar": "off"})
	expectFacts(t, f, map[string]string{"MADI channels from": "33"})
	// ADI-642: MADI remote switches the MIDI input off, not the output.
	d, f = reportOf(t, madiDump(converters.ModelADI642, 0, map[int]int{72: 1, 79: 0x49, 81: 2, 87: 0b0011000}, 87))
	expectPanel(t, d.Report, map[string]string{"adc": "on"})
	expectFacts(t, f, map[string]string{"delay comp": "follows the first unit, position 2", "route phones": "MADI in 2-3"})
	if in, out := d.Report.Sockets["midi-in"].Why, d.Report.Sockets["midi-out"].Why; !strings.Contains(in, "off") || !strings.Contains(out, "comes out") {
		t.Errorf("DIN sockets: %q, %q", in, out)
	}
	// OctaMic XTC: word clock chosen without a signal, and ADAT 2 at 96 kHz.
	d, f = reportOf(t, madiDump(converters.ModelOctaMic, 0, map[int]int{14: 2 | 3<<7, 21: 1 | 5<<7}, 31))
	expectPanel(t, d.Report, map[string]string{"lock-wc": "flash"})
	expectFacts(t, f, map[string]string{"route ADAT 2 out": "AES in, second half"})
}
