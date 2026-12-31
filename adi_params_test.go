package main

import (
	"encoding/hex"
	"fmt"
	"math"
	"os"
	"regexp"
	"sort"
	"strings"
	"testing"

	"github.com/n00bmax/RMEdiy/internal/adi"
	"github.com/n00bmax/RMEdiy/internal/config"
)

// RME lists two different Source enums for the ADI-2 Pro and they are not a
// prefix of each other: index 3 is "Analog" in normal mode and "Optical" in
// DAC mode. Serving the wrong one made the API disagree with the device's own
// display.
func TestSourceOptionsFollowBasicMode(t *testing.T) {
	oldID, oldStatus := config.Running.ADI.ID, CurrentDeviceStatusMap
	defer func() { config.Running.ADI.ID, CurrentDeviceStatusMap = oldID, oldStatus }()

	config.Running.ADI.ID = adi.Pro
	CurrentDeviceStatusMap = map[int]map[int]int{12: {6: 0}} // Auto
	if got := sourceOptionsFor()[3]; got != "Analog" {
		t.Errorf("normal mode index 3 = %q, want Analog", got)
	}

	CurrentDeviceStatusMap = map[int]map[int]int{12: {6: basicModeDAC}}
	if got := sourceOptionsFor()[3]; got != "Optical" {
		t.Errorf("DAC mode index 3 = %q, want Optical", got)
	}

	config.Running.ADI.ID = adi.DAC
	if got := sourceOptionsFor()[2]; got != "Optical" {
		t.Errorf("ADI-2 DAC index 2 = %q, want Optical", got)
	}
}

// The served model must carry the resolved list, not the build-time default.
func TestModelForDeviceResolvesSource(t *testing.T) {
	oldID, oldStatus := config.Running.ADI.ID, CurrentDeviceStatusMap
	defer func() { config.Running.ADI.ID, CurrentDeviceStatusMap = oldID, oldStatus }()

	config.Running.ADI.ID = adi.Pro
	CurrentDeviceStatusMap = map[int]map[int]int{12: {6: basicModeDAC}}

	for _, param := range ModelForDevice()[3] {
		if param.Name != "Source" {
			continue
		}
		if len(param.Options) != len(sourceOptionsDAC) {
			t.Fatalf("served %d options, want %d", len(param.Options), len(sourceOptionsDAC))
		}
		if param.Options[3] != "Optical" {
			t.Errorf("served index 3 = %q, want Optical", param.Options[3])
		}
		if param.Max != float64(len(sourceOptionsDAC)-1) {
			t.Errorf("Max = %v, want %d", param.Max, len(sourceOptionsDAC)-1)
		}
		return
	}
	t.Fatal("no Source parameter on address 3")
}

// RME's sheet carries the full settings dump of an ADI-2/4 Pro SE. Most of
// it is at its documented default, so decoding it checks the byte layout, the
// index, the scale and the option order in one go. Gains used to be read as
// tenths of a dB when the wire counts half dB steps: 7.0 dB of loudness came
// out as 1.4, and a write of +2 dB left as +10.
func TestRMEsExampleDumpReadsInRange(t *testing.T) {
	oldID, oldStatus := config.Running.ADI.ID, CurrentDeviceStatusMap
	defer func() { config.Running.ADI.ID, CurrentDeviceStatusMap = oldID, oldStatus }()
	config.Running.ADI.ID, CurrentDeviceStatusMap = adi.Pro24, nil

	raw, err := os.ReadFile("static/ods_sheets/Examples.csv")
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]int{}
	for _, line := range regexp.MustCompile(`F0 00 20 0D 73 01 [0-9A-F ]+F7`).FindAllString(string(raw), -1) {
		data, err := hex.DecodeString(strings.ReplaceAll(line, " ", ""))
		if err != nil {
			t.Fatal(err)
		}
		data = data[6 : len(data)-1]
		for address, values := range adi.ParseStatus(data) {
			for index, value := range values {
				got[fmt.Sprintf("%d.%d", address, index)] = value
			}
		}
	}
	if len(got) < 200 {
		t.Fatalf("decoded only %d parameters", len(got))
	}
	checked, off := 0, []string{}
	for address, params := range ModelForDevice() {
		for _, p := range params {
			value, ok := got[fmt.Sprintf("%d.%d", address, p.Index)]
			if !ok {
				continue
			}
			checked++
			if shown := p.Display(value); math.Abs(shown-p.Default) > 0.001 {
				off = append(off, fmt.Sprintf("%d.%d %s: raw %d reads %v, default %v",
					address, p.Index, p.Name, value, shown, p.Default))
			}
			if shown := p.Display(value); shown < p.Min || shown > p.Max {
				t.Errorf("%d.%d %s reads %v, outside %v..%v", address, p.Index, p.Name, shown, p.Min, p.Max)
			}
		}
	}
	sort.Strings(off)
	if checked < 277 || checked-len(off) < 220 {
		t.Errorf("%d checked, %d not at the default:\n%s", checked, len(off), strings.Join(off, "\n"))
	}
	for key, want := range map[string]float64{
		"3.21": 7, "3.22": 7, "3.23": -30, "3.12": -52.5, "7.4": 6, "7.6": 8.5, "7.8": 500, "7.14": 5000,
	} {
		var address, index int
		fmt.Sscanf(key, "%d.%d", &address, &index)
		p, ok := LookupParam(address, index)
		if shown := p.Display(got[key]); !ok || shown != want {
			t.Errorf("%s %s reads %v, want %v", key, p.Name, shown, want)
		}
	}
}

// The sheet states this one outright: "-1.5dB Gain EQ gives send value -3".
func TestEQGainIsSentInHalfDBSteps(t *testing.T) {
	p, _ := LookupParam(4, 4)
	if raw := p.Raw(-1.5); raw != -3 {
		t.Errorf("-1.5 dB is sent as %d, want -3", raw)
	}
	if raw := p.Raw(p.Max); raw != 24 {
		t.Errorf("+12 dB is sent as %d, want 24", raw)
	}
}

func TestModelMatchesTheConnectedUnit(t *testing.T) {
	oldID, oldStatus := config.Running.ADI.ID, CurrentDeviceStatusMap
	defer func() { config.Running.ADI.ID, CurrentDeviceStatusMap = oldID, oldStatus }()
	CurrentDeviceStatusMap = nil

	for _, c := range []struct {
		id             adi.DeviceID
		address, index int
		want           string // options joined, "-" for a parameter it lacks
	}{
		{adi.Pro, 0, 1, "+4 dBu,+13 dBu,+19 dBu,+24 dBu"},
		{adi.Pro24, 0, 1, "+1 dBu,+7 dBu,+13 dBu,+19 dBu,+24 dBu"},
		{adi.Pro, 0, 10, "Auto,ADC,RME,none"},
		{adi.Pro24, 0, 10, "RME,none"},
		{adi.Pro, 0, 11, "-"},
		{adi.Pro, 9, 2, "Lo-Power,Hi-Power"},
		{adi.Pro24, 9, 2, "IEM,Lo-Power,Hi-Power"},
		{adi.DAC, 3, 2, "-5 dBu,+1 dBu,+7 dBu,+13 dBu"},
		{adi.Pro, 3, 19, "-"},
		{adi.Pro24, 3, 19, "Line 1/2,Ph. 3/4"},
		{adi.Pro24, 3, 2, "+1 dBu,+7 dBu,+13 dBu,+19 dBu,+24 dBu"},
		{adi.Pro, 3, 2, "+4 dBu,+13 dBu,+19 dBu,+24 dBu"},
		{adi.Pro, 12, 1, "-"},
		{adi.DAC, 12, 15, "Auto,INT,SPDIF c,Optical"},
		{adi.DAC, 12, 40, "-"},
		{adi.Pro, 12, 40, "Auto,Coax,Optical"},
	} {
		config.Running.ADI.ID = c.id
		p, ok := LookupParam(c.address, c.index)
		got := strings.Join(p.Options, ",")
		if !ok {
			got = "-"
		}
		if got != c.want {
			t.Errorf("%s %d.%d = %q, want %q", adi.Devices[c.id], c.address, c.index, got, c.want)
		}
	}

	// The factory key assignments, in RME's own numbering.
	config.Running.ADI.ID = adi.Pro
	for index, want := range map[int]string{26: "Source Analog", 27: "Source AES", 28: "AutoDark", 29: "DIM", 24: "Source USB 1/2"} {
		p, _ := LookupParam(12, index)
		if got := p.Options[int(p.Default)]; got != want {
			t.Errorf("%s defaults to %q, want %q", p.Name, got, want)
		}
	}
}

// RME's transfer map has "EQ left and Bass/Treble" and "EQ right". The right
// address was offered the switches as well, and they did nothing.
func TestSharedEQSettingsAreOnTheLeftOnly(t *testing.T) {
	oldID, oldStatus := config.Running.ADI.ID, CurrentDeviceStatusMap
	defer func() { config.Running.ADI.ID, CurrentDeviceStatusMap = oldID, oldStatus }()
	config.Running.ADI.ID, CurrentDeviceStatusMap = adi.Pro, nil

	for _, index := range []int{2, 20, 21, 26, 27, 28} {
		if _, ok := LookupParam(4, index); !ok {
			t.Errorf("4.%d is missing from the left side", index)
		}
		for _, address := range []int{2, 5, 8, 11} {
			if _, ok := LookupParam(address, index); ok {
				t.Errorf("%d.%d is offered on a right side", address, index)
			}
		}
	}
	if _, ok := LookupParam(5, 11); !ok {
		t.Error("the right side lost its bands")
	}
	if _, ok := LookupParam(1, 21); ok {
		t.Error("an ADI-2 Pro was given Bass/Treble on its input without reporting it")
	}
}
