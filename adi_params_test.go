package main

import "testing"

// RME lists two different Source enums for the ADI-2 Pro and they are not a
// prefix of each other: index 3 is "Analog" in normal mode and "Optical" in
// DAC mode. Serving the wrong one made the API disagree with the device's own
// display.
func TestSourceOptionsFollowBasicMode(t *testing.T) {
	oldID, oldStatus := config.ADI.ID, CurrentDeviceStatusMap
	defer func() { config.ADI.ID, CurrentDeviceStatusMap = oldID, oldStatus }()

	config.ADI.ID = ADI2Pro
	CurrentDeviceStatusMap = map[int]map[int]int{12: {6: 0}} // Auto
	if got := sourceOptionsFor()[3]; got != "Analog" {
		t.Errorf("normal mode index 3 = %q, want Analog", got)
	}

	CurrentDeviceStatusMap = map[int]map[int]int{12: {6: basicModeDAC}}
	if got := sourceOptionsFor()[3]; got != "Optical" {
		t.Errorf("DAC mode index 3 = %q, want Optical", got)
	}

	config.ADI.ID = ADI2DAC
	if got := sourceOptionsFor()[2]; got != "Optical" {
		t.Errorf("ADI-2 DAC index 2 = %q, want Optical", got)
	}
}

// The served model must carry the resolved list, not the build-time default.
func TestModelForDeviceResolvesSource(t *testing.T) {
	oldID, oldStatus := config.ADI.ID, CurrentDeviceStatusMap
	defer func() { config.ADI.ID, CurrentDeviceStatusMap = oldID, oldStatus }()

	config.ADI.ID = ADI2Pro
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
