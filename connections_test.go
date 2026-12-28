package main

import (
	"testing"
	"time"
)

func TestConnectionsRecordLossReturnAndSleep(t *testing.T) {
	var l connectionLog
	at := time.Date(2026, 1, 1, 12, 0, 0, 0, time.UTC)
	step := func(after time.Duration, devices ...DeviceEntry) {
		at = at.Add(after)
		l.look(devices, at)
	}
	desk := func(up bool) DeviceEntry { return DeviceEntry{ID: "ufx", Name: "Fireface UFX+", Online: up} }
	unit := DeviceEntry{ID: "madi", Name: "ADI-8 QS", Online: true}

	step(0, desk(false)) // never heard from is not a loss
	if n := len(l.list()); n != 0 {
		t.Fatalf("a device not seen yet gave %d events", n)
	}
	step(2*time.Second, desk(true), unit)
	step(2*time.Second, desk(true), unit)
	step(2*time.Second, desk(false), unit)
	step(10*time.Second, desk(true)) // and the converter left the list
	got := l.list()
	if len(got) != 5 {
		t.Fatalf("got %d events: %+v", len(got), got)
	}
	if got[0].Name != "ADI-8 QS" || got[0].Up || got[0].Seconds != 14 {
		t.Errorf("a device that left the list: %+v", got[0])
	}
	if got[1].Name != "Fireface UFX+" || !got[1].Up || got[1].Seconds != 10 {
		t.Errorf("a device that came back should say how long it was gone: %+v", got[1])
	}
	step(time.Hour, desk(true))
	if e := l.list()[0]; !e.Slept || e.Seconds != 3600 {
		t.Errorf("an hour without a look is a sleep: %+v", e)
	}
}
