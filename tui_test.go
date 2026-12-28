package main

import "testing"

func TestHealthLineNamesTheDeviceThatIsQuiet(t *testing.T) {
	got := healthLine([]DeviceEntry{{Name: "UFX+", Online: true, Status: "global"}, {Name: "ADI-6432", Status: "no reply"}})
	if want := "[green]UFX+[white], [red]ADI-6432: no reply"; got != want {
		t.Errorf("got %q, want %q", got, want)
	}
}
