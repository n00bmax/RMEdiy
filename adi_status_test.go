package main

import (
	"strings"
	"testing"

	"github.com/n00bmax/RMEdiy/internal/adi"
	"github.com/n00bmax/RMEdiy/internal/config"
)

// The two words an ADI-2 Pro sent while set to internal clock at 48 kHz, with
// ADAT on its optical input. Its own settings said the same, so
// this pins the byte order, which RME's table does not give.
func liveADIStatus() []byte {
	return []byte{0x00, 0x20, 0x0D, 0x72, 0x07, 0x15,
		0x3A, 0x5E, 0x08, 0x09, 0x00, 0x14, 0x4A, 0x00, 0x01, 0x02}
}

func TestTheStatusWordsAgreeWithTheUnitsOwnSettings(t *testing.T) {
	s, ok := parseADIStatus(liveADIStatus())
	if !ok {
		t.Fatal("a real status message was refused")
	}
	io := s.IO
	if io.Clock != "Internal" || io.Rate != "48 kHz" || io.SPDIFSource != "Optical" {
		t.Errorf("clock %q, rate %q, SPDIF from %q", io.Clock, io.Rate, io.SPDIFSource)
	}
	want := ADIDigitalIn{Lock: true, Sync: true, ADAT: true, Rate: "48 kHz", Bits24: true}
	if io.SPDIF != want {
		t.Errorf("ADAT is on the optical input and it reads %+v", io.SPDIF)
	}
	msg := liveADIStatus()
	msg[6] &^= 1 << 5 // the same words without ADAT
	s, _ = parseADIStatus(msg)
	in := s.IO.SPDIF
	if !in.Lock || !in.Sync || in.Rate != "48 kHz" || !in.Bits24 || !in.NonAudio {
		t.Errorf("SPDIF reads %+v", in)
	}
	if io.AES != (ADIDigitalIn{}) {
		t.Errorf("AES has no signal and reads %+v", io.AES)
	}
	if len(io.Faults) != 0 {
		t.Errorf("a healthy unit reports %v", io.Faults)
	}
}

func TestSyncThatComesAndGoesIsUnsteady(t *testing.T) {
	var h adiSyncHistory
	read := func(lock, sync bool) string {
		in := ADIDigitalIn{Lock: lock, Sync: sync}
		h.settle(&in, false)
		return in.SyncState
	}
	if got := read(true, true); got != "synced" {
		t.Errorf("first reading: %q", got)
	}
	if got := read(true, false); got != "unsteady" {
		t.Errorf("one dropout: %q", got)
	}
	for i := 0; i < 9; i++ {
		read(true, true)
	}
	if got := read(true, true); got != "synced" {
		t.Errorf("ten good readings later: %q", got)
	}
	read(false, false)
	if got := read(true, false); got != "none" {
		t.Errorf("a new signal without sync: %q", got)
	}
}

func TestSRCMakesSyncMeaningless(t *testing.T) {
	h := adiSyncHistory{true, false}
	in := ADIDigitalIn{Lock: true}
	h.settle(&in, true)
	if in.SyncState != "src" || len(h) != 0 {
		t.Errorf("state %q, history %v", in.SyncState, h)
	}
	// The converter is off for DSD, and an empty input has no state.
	in = ADIDigitalIn{Lock: true, DSD: true}
	h.settle(&in, true)
	if in.SyncState != "none" {
		t.Errorf("DSD: %q", in.SyncState)
	}
	in = ADIDigitalIn{}
	h.settle(&in, true)
	if in.SyncState != "" {
		t.Errorf("empty input: %q", in.SyncState)
	}
}

func TestStatusFaultsAreNamed(t *testing.T) {
	msg := append(liveADIStatus(), 0x00, 0x08)
	msg[9] |= 1 << 4  // bit 25 of word 1
	msg[13] |= 1 << 3 // bit 24 of word 2
	s, _ := parseADIStatus(msg)
	got := strings.Join(s.IO.Faults, "; ")
	want := "over-current on phones 1; power failure; DC detected on the line output"
	if got != want {
		t.Errorf("faults = %q, want %q", got, want)
	}
}

// An EX answers on the SE's device id. Its input reference level is sent as
// -6..4, and everything outside this program counts options from 0.
func TestTheEXHasItsOwnInputLists(t *testing.T) {
	adiStatusMu.Lock()
	old := adiStatus
	adiStatus = ADIStatus{Seen: true, Revision: 1}
	adiStatusMu.Unlock()
	oldID, oldStatus := config.Running.ADI.ID, CurrentDeviceStatusMap
	defer func() {
		adiStatusMu.Lock()
		adiStatus = old
		adiStatusMu.Unlock()
		config.Running.ADI.ID, CurrentDeviceStatusMap = oldID, oldStatus
	}()
	config.Running.ADI.ID, CurrentDeviceStatusMap = adi.Pro24, nil

	p, ok := LookupParam(0, 1)
	if !ok || len(p.Options) != 11 {
		t.Fatalf("Ref Level has %d options", len(p.Options))
	}
	for raw, want := range map[int]string{-6: "-35 dBu", 0: "+1 dBu", 2: "+13 dBu", 4: "+24 dBu"} {
		i := p.Display(raw)
		if got := p.Options[int(i)]; got != want {
			t.Errorf("wire value %d reads %q, want %q", raw, got, want)
		}
		if back := p.Raw(i); back != raw {
			t.Errorf("option %v is sent as %d, want %d", i, back, raw)
		}
	}
	if got := p.Raw(p.Default); got != 2 {
		t.Errorf("the default is sent as %d, want 2", got)
	}
	if _, ok := LookupParam(0, 13); !ok {
		t.Error("the EX has a balanced impedance switch")
	}
	config.Running.ADI.ID = adi.Pro
	if _, ok := LookupParam(0, 13); ok {
		t.Error("the Pro has no balanced impedance switch")
	}
}
