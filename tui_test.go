package main

import (
	"testing"

	"github.com/n00bmax/RMEdiy/internal/adi"
	"github.com/n00bmax/RMEdiy/internal/devices"
)

func TestHealthLineNamesTheDeviceThatIsQuiet(t *testing.T) {
	got := healthLine([]devices.Entry{{Name: "UFX+", Online: true, Status: "global"}, {Name: "ADI-6432", Status: "no reply"}})
	if want := "[green]UFX+[white], [red]ADI-6432: no reply"; got != want {
		t.Errorf("got %q, want %q", got, want)
	}
}

// A half typed volume must never reach the unit: "-" used to go out as 0 dB.
func TestATypedValueIsSentOnlyWhenItIsOne(t *testing.T) {
	volume := adi.Parameter{ParameterKey: adi.ParameterKey{Index: 12, Name: "Volume"}, Min: -1145, Max: 60}
	for _, text := range []string{"-", "", "abc", "61", "-1146"} {
		if v, err := typedValue(text, volume); err == nil {
			t.Errorf("%q was taken as %d", text, v)
		}
	}
	if v, err := typedValue(" -200 ", volume); err != nil || v != -200 {
		t.Errorf("-200 read as %d, %v", v, err)
	}
}
