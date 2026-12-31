package adi

import (
	"encoding/hex"
	"encoding/json"
	"fmt"
	"math"
	"os"
	"regexp"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/n00bmax/RMEdiy/internal/config"
	"github.com/n00bmax/RMEdiy/internal/midiport"
)

// RME lists two different Source enums for the ADI-2 Pro and they are not a
// prefix of each other: index 3 is "Analog" in normal mode and "Optical" in
// DAC mode. Serving the wrong one made the API disagree with the device's own
// display.
func TestSourceOptionsFollowBasicMode(t *testing.T) {
	oldID, oldStatus := config.Running.ADI.ID, CurrentDeviceStatusMap
	defer func() { config.Running.ADI.ID, CurrentDeviceStatusMap = oldID, oldStatus }()

	config.Running.ADI.ID = Pro
	CurrentDeviceStatusMap = map[int]map[int]int{12: {6: 0}} // Auto
	if got := sourceOptionsFor()[3]; got != "Analog" {
		t.Errorf("normal mode index 3 = %q, want Analog", got)
	}

	CurrentDeviceStatusMap = map[int]map[int]int{12: {6: basicModeDAC}}
	if got := sourceOptionsFor()[3]; got != "Optical" {
		t.Errorf("DAC mode index 3 = %q, want Optical", got)
	}

	config.Running.ADI.ID = DAC
	if got := sourceOptionsFor()[2]; got != "Optical" {
		t.Errorf("ADI-2 DAC index 2 = %q, want Optical", got)
	}
}

// The served model must carry the resolved list, not the build-time default.
func TestModelForDeviceResolvesSource(t *testing.T) {
	oldID, oldStatus := config.Running.ADI.ID, CurrentDeviceStatusMap
	defer func() { config.Running.ADI.ID, CurrentDeviceStatusMap = oldID, oldStatus }()

	config.Running.ADI.ID = Pro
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
	config.Running.ADI.ID, CurrentDeviceStatusMap = Pro24, nil

	raw, err := os.ReadFile("../../static/ods_sheets/Examples.csv")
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
		for address, values := range ParseStatus(data) {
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
		id             DeviceID
		address, index int
		want           string // options joined, "-" for a parameter it lacks
	}{
		{Pro, 0, 1, "+4 dBu,+13 dBu,+19 dBu,+24 dBu"},
		{Pro24, 0, 1, "+1 dBu,+7 dBu,+13 dBu,+19 dBu,+24 dBu"},
		{Pro, 0, 10, "Auto,ADC,RME,none"},
		{Pro24, 0, 10, "RME,none"},
		{Pro, 0, 11, "-"},
		{Pro, 9, 2, "Lo-Power,Hi-Power"},
		{Pro24, 9, 2, "IEM,Lo-Power,Hi-Power"},
		{DAC, 3, 2, "-5 dBu,+1 dBu,+7 dBu,+13 dBu"},
		{Pro, 3, 19, "-"},
		{Pro24, 3, 19, "Line 1/2,Ph. 3/4"},
		{Pro24, 3, 2, "+1 dBu,+7 dBu,+13 dBu,+19 dBu,+24 dBu"},
		{Pro, 3, 2, "+4 dBu,+13 dBu,+19 dBu,+24 dBu"},
		{Pro, 12, 1, "-"},
		{DAC, 12, 15, "Auto,INT,SPDIF c,Optical"},
		{DAC, 12, 40, "-"},
		{Pro, 12, 40, "Auto,Coax,Optical"},
	} {
		config.Running.ADI.ID = c.id
		p, ok := LookupParam(c.address, c.index)
		got := strings.Join(p.Options, ",")
		if !ok {
			got = "-"
		}
		if got != c.want {
			t.Errorf("%s %d.%d = %q, want %q", Devices[c.id], c.address, c.index, got, c.want)
		}
	}

	// The factory key assignments, in RME's own numbering.
	config.Running.ADI.ID = Pro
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
	config.Running.ADI.ID, CurrentDeviceStatusMap = Pro, nil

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
	config.Running.ADI.ID, CurrentDeviceStatusMap = Pro24, nil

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
	config.Running.ADI.ID = Pro
	if _, ok := LookupParam(0, 13); ok {
		t.Error("the Pro has no balanced impedance switch")
	}
}

func TestSetCurrentStatusMapInitializesNewAddress(t *testing.T) {
	CurrentDeviceStatusMap = map[int]map[int]int{}

	SetCurrentStatusMap(map[int]map[int]int{0: {2: 1}})

	if CurrentDeviceStatusMap[0][2] != 1 {
		t.Fatalf("expected status map to be initialized, got %#v", CurrentDeviceStatusMap)
	}
}

func TestMatchSignatureIdentifiesTheModel(t *testing.T) {
	cases := map[string]DeviceID{
		"ADI-2 Pro Midi Port 1 4":    Pro,
		"ADI-2 DAC":                  DAC,
		"ADI-2/4 Pro SE Midi Port 1": Pro24,
	}
	for name, want := range cases {
		got, ok := matchSignature(name)
		if !ok {
			t.Errorf("matchSignature(%q) found nothing", name)
			continue
		}
		if got != want {
			t.Errorf("matchSignature(%q) = %#x, want %#x", name, uint8(got), uint8(want))
		}
	}
	if _, ok := matchSignature("UFX+ Midi Port 1 0"); ok {
		t.Error("a Fireface port must not be read as an ADI-2")
	}
}

func TestDeviceIDFromSysExReadsTheReply(t *testing.T) {
	// Payload as the driver delivers it: manufacturer header, device id,
	// command, then data. The framing byte is optional.
	reply := []byte{0x00, 0x20, 0x0d, byte(Pro), 0x01, 0x00}
	id, ok := deviceIDFromSysEx(reply)
	if !ok || id != Pro {
		t.Fatalf("deviceIDFromSysEx = %#x, %v; want %#x, true", uint8(id), ok, uint8(Pro))
	}
	framed := append([]byte{0xF0}, reply...)
	if id, ok := deviceIDFromSysEx(framed); !ok || id != Pro {
		t.Fatalf("framed deviceIDFromSysEx = %#x, %v; want %#x, true", uint8(id), ok, uint8(Pro))
	}
	if _, ok := deviceIDFromSysEx([]byte{0x00, 0x20, 0x0d, 0x42, 0x01}); ok {
		t.Error("an unknown device id must be rejected")
	}
	if _, ok := deviceIDFromSysEx([]byte{0x7e, 0x00, 0x06, 0x02}); ok {
		t.Error("a non-RME manufacturer must be rejected")
	}
}

func TestStatusRequestForTargetsOneDevice(t *testing.T) {
	message := statusRequestFor(Pro24)
	want := []byte{0xF0, 0x00, 0x20, 0x0d, byte(Pro24), 0x03, 0x09, 0xF7}
	if len(message) != len(want) {
		t.Fatalf("statusRequestFor returned % X, want % X", message, want)
	}
	for i := range want {
		if message[i] != want[i] {
			t.Fatalf("statusRequestFor returned % X, want % X", message, want)
		}
	}
}

// After a PC restart the saved numbers led to a network MIDI port.
func TestSavedPortsFollowTheUnitByName(t *testing.T) {
	ins := []midiport.Port{{Number: 3, Name: "UFX+ Midi Port 4 3"}, {Number: 4, Name: "ADI-2 Pro Midi Port 1 4"}, {Number: 5, Name: "Desktop-RTP-midi 5"}}
	outs := []midiport.Port{{Number: 0, Name: "Microsoft GS Wavetable Synth 0"}, {Number: 5, Name: "ADI-2 Pro Midi Port 1 5"}, {Number: 6, Name: "Desktop-RTP-midi 6"}}
	if in, out, moved := movedADIPorts(Pro, 5, 6, ins, outs); !moved || in != 4 || out != 5 {
		t.Fatalf("got in %d, out %d, moved %v", in, out, moved)
	}
	if _, _, moved := movedADIPorts(Pro, 4, 5, ins, outs); moved {
		t.Fatal("ports that lead to the unit were changed")
	}
	// Behind an ordinary interface no port carries the unit's name.
	if in, out, moved := movedADIPorts(DAC, 5, 6, ins, outs); moved || in != 5 || out != 6 {
		t.Fatalf("a saved port was changed without a better one: in %d, out %d", in, out)
	}
}

func TestALateADIIsFound(t *testing.T) {
	ins := []midiport.Port{{Number: 4, Name: "ADI-2 Pro Midi Port 1 4"}, {Number: 5, Name: "Desktop-RTP-midi 5"}}
	outs := []midiport.Port{{Number: 5, Name: "ADI-2 Pro Midi Port 1 5"}, {Number: 6, Name: "Desktop-RTP-midi 6"}}
	var none, saved config.Config
	none.ADI.InPort, none.ADI.OutPort = -1, -1
	saved.ADI.ID, saved.ADI.InPort, saved.ADI.OutPort = Pro, 5, 6
	for name, cfg := range map[string]config.Config{"no ADI-2 at the start": none, "saved ports of another device": saved} {
		if id, in, out, ok := lateADI(cfg, ins, outs, name != "no ADI-2 at the start"); !ok || id != Pro || in != 4 || out != 5 {
			t.Errorf("%s: got %#x on in %d, out %d, %v", name, id, in, out, ok)
		}
	}
	saved.ADI.InPort, saved.ADI.OutPort = 4, 5
	if _, _, _, ok := lateADI(saved, ins, outs, true); ok {
		t.Error("the right ports were opened again")
	}
	if _, _, _, ok := lateADI(none, ins[1:], outs[1:], false); ok {
		t.Error("something was found where there is no ADI-2")
	}
}

func TestSysExRequestsDoNotShareMemory(t *testing.T) {
	old, oldCommand := sysexDeviceBase, rmeSysExCommandBase
	defer func() { sysexDeviceBase, rmeSysExCommandBase = old, oldCommand }()
	SetSysexBase()
	a, b := generateSysexStatusRequest(), generateSysexStatusRequest()
	a[5] = 0x7E
	if b[5] == 0x7E || len(sysexDeviceBase) != 5 || rmeSysExCommandBase[5] != 0x02 {
		t.Errorf("shared: % X, base % X", b, rmeSysExCommandBase)
	}
}

// A written value is kept before the unit answers, which made a unit on the
// wrong port read as answering.
func TestAWriteIsNotAnAnswer(t *testing.T) {
	statusMu.Lock()
	savedMap, savedAt := CurrentDeviceStatusMap, lastUpdate
	CurrentDeviceStatusMap, lastUpdate = map[int]map[int]int{12: {5: 1}}, time.Time{}
	statusMu.Unlock()
	defer func() {
		statusMu.Lock()
		CurrentDeviceStatusMap, lastUpdate = savedMap, savedAt
		statusMu.Unlock()
	}()
	if StatusLoaded() {
		t.Fatal("a unit that never answered counts as loaded")
	}
}

func TestSendCommandReportsABadParameter(t *testing.T) {
	if err := SendCommand(99, 1, 1); err == nil {
		t.Error("address 99 does not exist and no error came back")
	}
}

// brokerOnce starts the status broker's fan-out loop for the whole test
// binary.
//
// SetCurrentStatusMap publishes, and Publish is a send on a channel of
// capacity one that only the fan-out loop drains - so without the loop the
// second publish blocks forever. main() starts it in initRmediy() before
// anything can write; a test binary never calls that, which is why this
// helper exists. Stop() closes a channel and cannot be undone, so the loop is
// started once and left running for the binary's lifetime.
var brokerOnce sync.Once

func startTheStatusBroker(t *testing.T) {
	t.Helper()
	brokerOnce.Do(func() {
		go StatusBroker.Start()
		// One subscriber that is never drained, so the fan-out loop's
		// non-blocking send to a full subscriber is exercised too: a stalled
		// console must not wedge the SysEx path.
		StatusBroker.Subscribe()
	})
}

// The ADI-2 status map is written from a goroutine per inbound SysEx message
// and read from every HTTP handler, the websocket hub and the RGB sampler.
// Nothing synchronised any of it, so a burst of status messages - which is
// exactly what the initial full sync after startup is - raced the readers and
// brought the process down with "fatal error: concurrent map writes".
//
// Reported by Bruno Bonfils (asyd) in #5, with a stack from a real ADI-2 DAC.
//
// Run with -race. Without the lock this fails; without -race it may well pass,
// which is why it went unnoticed for so long.
func TestTheStatusMapSurvivesConcurrentReadersAndWriters(t *testing.T) {
	startTheStatusBroker(t)

	previous := StatusSnapshot()
	t.Cleanup(func() { replaceStatusMap(previous) })
	replaceStatusMap(map[int]map[int]int{})

	var wg sync.WaitGroup
	const writers, readers, rounds = 4, 4, 200

	// Writers: what SysExListener does, one goroutine per message.
	for w := 0; w < writers; w++ {
		wg.Add(1)
		go func(w int) {
			defer wg.Done()
			for i := 0; i < rounds; i++ {
				SetCurrentStatusMap(map[int]map[int]int{
					w: {1: i, 2: i + 1, 3: i + 2},
				})
			}
		}(w)
	}

	// Readers: the shapes the rest of the program actually uses - a count, a
	// single parameter, and a whole-map marshal for the API and the hub.
	for r := 0; r < readers; r++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := 0; i < rounds; i++ {
				_ = StatusLoaded()
				_, _ = StatusValue(0, 1)
				if _, err := json.Marshal(StatusSnapshot()); err != nil {
					t.Error(err)
					return
				}
			}
		}()
	}

	wg.Wait()
}

// A snapshot must be a copy, or handing it to json.Marshal is no safer than
// handing over the map itself.
func TestAStatusSnapshotDoesNotAliasTheLiveMap(t *testing.T) {
	previous := StatusSnapshot()
	t.Cleanup(func() { replaceStatusMap(previous) })
	replaceStatusMap(map[int]map[int]int{4: {11: 1000}})

	snapshot := StatusSnapshot()
	snapshot[4][11] = 2500
	snapshot[99] = map[int]int{1: 1}

	if value, ok := StatusValue(4, 11); !ok || value != 1000 {
		t.Fatalf("writing to the snapshot reached the live map: got %d, %v", value, ok)
	}
	if _, ok := StatusValue(99, 1); ok {
		t.Fatal("adding an address to the snapshot reached the live map")
	}
}

/* A port whose handle has gone stale: every send fails, which is what
 * "error preparing sysex header" is. Its name matches no real device, so the
 * reopen that follows cannot find anything either - exactly the state the
 * process is in after a wake with the ADI-2 unplugged. */
type deadOutPort struct {
	closes int
	sends  int
}

func TestTheReopenBackoffStopsAFailingPortHammering(t *testing.T) {
	/* A device that is genuinely unplugged fails the send, fails the reopen,
	 * and without a backoff does both again on every poll - two rtmidi errors
	 * on stderr every five seconds for the life of the process, which buries
	 * the one line saying what happened. */
	savedNow, savedAt, savedOut := Now, adiReopenAt, Out
	t.Cleanup(func() { Now, adiReopenAt, Out = savedNow, savedAt, savedOut })

	base := time.Date(2026, 12, 23, 10, 0, 0, 0, time.UTC)
	clock := base
	Now = func() time.Time { return clock }

	dead := &deadOutPort{}
	Out = dead
	adiReopenAt = time.Time{}

	// First failure: allowed to try a reopen, which closes the dead port.
	if err := adiSend([]byte{0xF0, 0xF7}); err == nil {
		t.Fatal("a send on a stale handle should fail")
	}
	if dead.closes != 1 {
		t.Fatalf("the first failure made %d reopen attempts, want 1", dead.closes)
	}

	// Four more polls inside the window: refused before the port is touched.
	for i := 0; i < 4; i++ {
		clock = clock.Add(time.Second)
		Out = dead
		if err := adiSend([]byte{0xF0, 0xF7}); err == nil {
			t.Fatal("a send inside the backoff window should still fail")
		}
	}
	if dead.closes != 1 {
		t.Fatalf("the backoff let %d reopens through in its window, want 1 - "+
			"an unplugged device would log two rtmidi errors every poll", dead.closes)
	}

	// Past the window: tried again, so a device that comes back is found.
	clock = clock.Add(adiReopenGap)
	Out = dead
	if err := adiSend([]byte{0xF0, 0xF7}); err == nil {
		t.Fatal("a send after the window should still fail with no device")
	}
	if dead.closes != 2 {
		t.Fatalf("after the window the reopen count is %d, want 2 - the backoff "+
			"never expires, so a device that comes back is never retried", dead.closes)
	}
}

func TestReopeningNeedsAPortToReadTheNameFrom(t *testing.T) {
	// The name is read off the live port before it is closed, so there is
	// nothing to re-resolve when no port was ever open. Returning an error
	// here is what keeps the caller from opening index 0 as a fallback.
	saved := Out
	t.Cleanup(func() { Out = saved })
	Out = nil
	if _, err := reopenADIOut(); err == nil {
		t.Fatal("reopening with no port open should fail rather than guess")
	}
}

func TestADeafListenerIsNoticedButNotAtStartup(t *testing.T) {
	/* A dead input handle is silent: unlike a failed send it logs nothing, so
	 * the only evidence is that requests go out and nothing comes back. The
	 * trap is the startup case - nothing has ever arrived then either, and
	 * treating that as deaf restarts the listener on every poll forever,
	 * which is how the first version behaved. */
	savedLast := adiLastUpdate()
	t.Cleanup(func() {
		statusMu.Lock()
		lastUpdate = savedLast
		statusMu.Unlock()
	})

	now := time.Date(2026, 12, 23, 10, 0, 0, 0, time.UTC)
	window := 30 * time.Second

	statusMu.Lock()
	lastUpdate = time.Time{}
	statusMu.Unlock()
	if ListenerLooksDeaf(now, window) {
		t.Fatal("a listener that has never had a reply is starting up, not deaf")
	}

	statusMu.Lock()
	lastUpdate = now.Add(-window / 2)
	statusMu.Unlock()
	if ListenerLooksDeaf(now, window) {
		t.Fatal("a reply inside the window must not count as deaf; one dropped " +
			"poll would otherwise restart the listener")
	}

	statusMu.Lock()
	lastUpdate = now.Add(-window - time.Second)
	statusMu.Unlock()
	if !ListenerLooksDeaf(now, window) {
		t.Fatal("no reply for longer than the window is exactly the wake case " +
			"and must be noticed")
	}
}
