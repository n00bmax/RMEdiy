package main

import (
	"fmt"
	"sync"
	"time"

	"github.com/n00bmax/RMEdiy/internal/adi"
	"github.com/n00bmax/RMEdiy/internal/broker"
	"gitlab.com/gomidi/midi/v2"
	"gitlab.com/gomidi/midi/v2/drivers"
	"k8s.io/klog/v2"
)

// StatusBroker carries each new set of the ADI-2's settings.
var StatusBroker = broker.New[map[int]map[int]int]()

var SysExHeader = []byte{0x00, 0x20, 0x0d}

// lastUpdate is when the ADI-2 last said anything, lastChange when it last
// said something new. Both are written from SysExListener's goroutines and
// read from the API handlers and the terminal UI's footer, so both go through
// statusMu like the status map itself - a time.Time is three words wide, so an
// unsynchronised read can see a torn value, not merely a stale one.
var lastUpdate time.Time
var lastChange time.Time

func markStatusUpdate() {
	statusMu.Lock()
	defer statusMu.Unlock()
	lastUpdate = time.Now()
}

func adiLastUpdate() time.Time {
	statusMu.RLock()
	defer statusMu.RUnlock()
	return lastUpdate
}

/* A listener is deaf when a request has gone out and nothing has come back
 * for long enough. The zero time is "nothing has ever arrived", which at
 * startup is normal rather than deaf - restarting the listener before the
 * first reply has had time to land would restart it forever.
 */
func adiListenerLooksDeaf(now time.Time, after time.Duration) bool {
	last := adiLastUpdate()
	if last.IsZero() {
		return false
	}
	return now.Sub(last) > after
}

func adiPollInterval() time.Duration {
	if interval := time.Duration(currentConfig().Sync.Interval) * time.Second; interval > 0 {
		return interval
	}
	return 10 * time.Second
}

func adiDeafAfter() time.Duration { return 3 * adiPollInterval() }

func statusTimes() (update, change time.Time) {
	statusMu.RLock()
	defer statusMu.RUnlock()
	return lastUpdate, lastChange
}

type (
	DeviceID        uint8
	CommandID       uint8
	ParamTransfer   uint8
	RequestCommand  uint8
	ParamCommand    CommandID
	TransferCommand CommandID
)

var ADIDevices = map[DeviceID]string{
	ADI2DAC: "ADI-2 DAC",
	ADI2Pro: "ADI-2 PRO",
	ADI24:   "ADI-2 2/4",
}

type RMERequest struct {
	CommandID
	Option uint8
}

// Device IDs
const (
	ADI2DAC DeviceID = iota + 0x71
	ADI2Pro
	ADI24
)

// CommandIDs
const (
	RemoteParam ParamCommand = iota + 1
	DeviceParam
	DeviceRequest RequestCommand = iota + 1
	DeviceRequestPreset
	NameTransferToRemote TransferCommand = iota + 1
	NameTransferToDevice
	Status
)

// Parameter-Transfers
const (
	InputChannel ParamTransfer = iota
	InputEQLeftAndBassTreble
	InputEQRight
	LineOutEQChannel
	LineOutEQLeftAndBassTreble
	LineOutEQRight
	Phones12EQChannel
	Phones12EQLeftAndBassTreble
	Phones12EQRight
	Phones34EQChannel
	Phones34EQLeftAndBassTreble
	Phones34EQRight
	Device
	PresetEQChannel
	PresetEQLeftAndBassTreble
	PresetEQRight
)

type RMESysExMessage struct {
	Header [3]byte
	DeviceID
	CommandID
}

// CurrentDeviceStatusMap is the shadow of the ADI-2's parameters: address ->
// index -> value.
//
// Reach it through the accessors below rather than directly. It is written
// from one goroutine per inbound SysEx message and read from every HTTP
// handler, the websocket hub, the RGB sampler and the terminal UI, and Go
// kills the process outright on a concurrent map write. Bruno Bonfils (asyd)
// reported exactly that against a real ADI-2 DAC in #5, with the crash landing
// in SetCurrentStatusMap during the initial full status sync.
//
// TestEveryStatusMapAccessGoesThroughTheAccessors enforces the indirection, so
// a new reader cannot quietly reopen this.
var CurrentDeviceStatusMap = map[int]map[int]int{}

// statusMu guards every access to CurrentDeviceStatusMap and to the maps
// inside it.
var statusMu sync.RWMutex

// statusSnapshot returns a deep copy.
//
// A copy rather than the map itself, because the callers hand what they get to
// json.Marshal or to a broker subscriber, both of which read it later and on
// another goroutine - so returning the live map under a lock that has already
// been released would be no safer than returning it with no lock at all.
func statusSnapshot() map[int]map[int]int {
	statusMu.RLock()
	defer statusMu.RUnlock()
	out := make(map[int]map[int]int, len(CurrentDeviceStatusMap))
	for address, values := range CurrentDeviceStatusMap {
		copied := make(map[int]int, len(values))
		for index, value := range values {
			copied[index] = value
		}
		out[address] = copied
	}
	return out
}

// statusAddress returns a copy of one address's parameters.
func statusAddress(address int) (map[int]int, bool) {
	statusMu.RLock()
	defer statusMu.RUnlock()
	values, ok := CurrentDeviceStatusMap[address]
	if !ok {
		return nil, false
	}
	copied := make(map[int]int, len(values))
	for index, value := range values {
		copied[index] = value
	}
	return copied, true
}

// statusValue reads one parameter.
func statusValue(address, index int) (int, bool) {
	statusMu.RLock()
	defer statusMu.RUnlock()
	values, ok := CurrentDeviceStatusMap[address]
	if !ok {
		return 0, false
	}
	value, ok := values[index]
	return value, ok
}

// statusLoaded reports whether the device has told us anything yet. Values alone
// do not show that: a write puts its value here before the unit has answered.
func statusLoaded() bool {
	statusMu.RLock()
	defer statusMu.RUnlock()
	return len(CurrentDeviceStatusMap) > 0 && !lastUpdate.IsZero()
}

// replaceStatusMap swaps the whole shadow. Tests only.
func replaceStatusMap(values map[int]map[int]int) {
	statusMu.Lock()
	defer statusMu.Unlock()
	CurrentDeviceStatusMap = values
}

/* Windows invalidates a MIDI handle across sleep, and rtmidi only finds out
 * when it tries to use it: every send then fails with "error preparing sysex
 * header" and the port stays dead for the life of the process. A wake was
 * therefore indistinguishable from an ADI-2 that had been unplugged - the
 * console kept serving the shadow state it captured before the machine slept,
 * so every value looked right and every write silently went nowhere.
 *
 * So a send that fails reopens the port once and tries again. Reopening has
 * to re-resolve the name rather than reuse the handle, because gomidi appends
 * the port index to the name ("ADI-2 Pro Midi Port 1 6") and the index moves
 * when the device list is rebuilt - which is exactly what a wake does. The
 * saved name's trailing index is dropped for the comparison, the same way the
 * discovery pairing does it.
 */
// adiNow is time.Now, named so a test can drive the backoff without sleeping.
var adiNow = time.Now

var (
	adiOutMu     sync.Mutex
	adiReopenAt  time.Time
	adiReopenGap = 5 * time.Second
)

// adiSend writes one SysEx message, reopening the port if the handle has gone
// stale. The returned error is the second attempt's, so a caller that logs it
// reports the reason the retry failed rather than the reason the retry ran.
func adiSend(message []byte) error {
	adiOutMu.Lock()
	defer adiOutMu.Unlock()

	if out == nil {
		return fmt.Errorf("no ADI-2 MIDI output port is open")
	}
	if err := sendOnce(out, message); err == nil {
		return nil
	} else {
		klog.V(2).InfoS("ADI-2 MIDI send failed, reopening the port", "err", err)
	}

	/* Back off. A device that is genuinely unplugged fails the send, fails
	 * the reopen, and would do both again on the next poll - two rtmidi
	 * errors on stderr every five seconds for the life of the process,
	 * which buries the one line that says what actually happened. */
	if now := adiNow(); now.Sub(adiReopenAt) < adiReopenGap {
		return fmt.Errorf("ADI-2 MIDI out is not usable; last reopen was %s ago",
			now.Sub(adiReopenAt).Truncate(time.Millisecond))
	} else {
		adiReopenAt = now
	}

	next, err := reopenADIOut()
	if err != nil {
		return fmt.Errorf("reopening the ADI-2 MIDI out: %w", err)
	}
	out = next
	// A successful reopen clears the backoff, so a device that comes and goes
	// is retried promptly rather than being punished for the last failure.
	adiReopenAt = time.Time{}
	return sendOnce(out, message)
}

func sendOnce(port drivers.Out, message []byte) error {
	send, err := midi.SendTo(port)
	if err != nil {
		return err
	}
	return send(message)
}

// reopenADIOut closes the current port and finds it again by name.
//
// By name, not by the index in config.ADI.OutPort, and that is the whole
// point: gomidi numbers ports by their position in a list Windows rebuilds on
// wake, and on this machine "Microsoft GS Wavetable Synth" sits in output
// slot 0 - so reopening index 6 can hand back a wavetable synth that accepts
// every SysEx message and does nothing with it. The name is read off the
// live port before it is closed.
func reopenADIOut() (drivers.Out, error) {
	if out == nil {
		return nil, fmt.Errorf("no ADI-2 MIDI output port to reopen")
	}
	want := out.String()
	// A close that fails is not worth reporting: the handle being unusable is
	// the reason we are here.
	_ = out.Close()

	ports := midi.GetOutPorts()
	names := make([]string, len(ports))
	for i, port := range ports {
		names[i] = port.String()
	}
	at := matchOutPortName(want, names)
	if at < 0 {
		return nil, fmt.Errorf("no MIDI out port matches %q any more", want)
	}
	port := ports[at]
	if err := port.Open(); err != nil {
		return nil, fmt.Errorf("%s: %w", port.String(), err)
	}
	klog.InfoS("reopened the ADI-2 MIDI out port", "was", want, "now", port.String())
	return port, nil
}

// matchOutPortName finds the port that is the same device as want, ignoring
// the index gomidi appends to every name. It returns -1 rather than a guess:
// there is deliberately no positional fallback, because the index is the one
// thing known to have moved, and an earlier version of the discovery code
// happily paired the ADI-2 with "Microsoft GS Wavetable Synth" by position.
// A synth accepts SysEx and silently discards it, so the wrong answer here
// looks exactly like a working port.
func matchOutPortName(want string, names []string) int {
	target := normalizePortName(want)
	if target == "" {
		return -1
	}
	for i, name := range names {
		if normalizePortName(name) == target {
			return i
		}
	}
	return -1
}

func GetRMEStatus() error {
	if err := adiSend(generateSysexStatusRequest()); err != nil {
		return fmt.Errorf("ADI-2 status request failed: %w", err)
	}
	return nil
}

// adiLookEvery is how often an ADI-2 that never answered is looked for.
const adiLookEvery = 30 * time.Second

// lateADI says which ADI-2 to use when the one from the start never answered:
// it was switched on later, or Windows started RMEdiy before the USB devices.
// It goes by port name only and sends nothing.
func lateADI(cfg Config, ins, outs []MIDIPort, available bool) (id DeviceID, in, out int, ok bool) {
	if _, known := ADIDevices[cfg.ADI.ID]; known && !cfg.ADI.Auto {
		in, out, moved := movedADIPorts(cfg.ADI.ID, cfg.ADI.InPort, cfg.ADI.OutPort, ins, outs)
		return cfg.ADI.ID, in, out, moved || !available
	}
	for _, port := range ins {
		found, named := matchSignature(port.Name)
		if !named {
			continue
		}
		if pair, paired := matchingOutPort(port.Name, outs); paired {
			same := available && found == cfg.ADI.ID && port.Number == cfg.ADI.InPort && pair.Number == cfg.ADI.OutPort
			return found, port.Number, pair.Number, !same
		}
	}
	return 0, 0, 0, false
}

func lookForADI() {
	ins, outs := ListMIDIPorts()
	was := adiAvailable.Load()
	id, in, outNumber, ok := lateADI(currentConfig(), ins, outs, was)
	if !ok || in < 0 || outNumber < 0 {
		return
	}
	port, err := midi.OutPort(outNumber)
	if err != nil {
		klog.V(2).InfoS("the ADI-2 MIDI out port does not open yet", "port", outNumber, "err", err)
		return
	}
	setADIDevice(id, in, outNumber)
	adiOutMu.Lock()
	if out != nil {
		_ = out.Close()
	}
	out = port
	setSysexBase()
	adiOutMu.Unlock()
	listenMu.Lock()
	listenName = "" // the name belongs to the port that never answered
	listenMu.Unlock()
	if err := RestartSysExListener(); err != nil {
		klog.V(2).InfoS("cannot listen for the ADI-2 yet", "err", err)
		return
	}
	adiAvailable.Store(true)
	klog.Infof("ADI-2: %s on MIDI in %d, out %d, found after the start", ADIDevices[id], in, outNumber)
	if !was {
		rgbSync.Resume()
	}
	hub.Invalidate(topicStatus)
}

// StartADIStatusPolling asks the ADI-2 for its full parameter state on a
// ticker, for as long as the process runs.
//
// This used to live inside the terminal UI's setup, so a -headless run asked
// the device once at startup and never again: every value the console, the
// API and Home Assistant served was a shadow captured at boot. A colour
// written from the console reached the hardware and then read back as the old
// one, which looked exactly like a write that had failed.
func StartADIStatusPolling() {
	interval := adiPollInterval()
	/* The poll is also the listener's watchdog. The ADI-2 answers every
	 * request, so a request that went out and produced no reply for several
	 * intervals means the input handle has died - which, unlike a failed
	 * send, is completely silent: the console keeps serving whatever it held
	 * before the machine slept and nothing anywhere says the device stopped
	 * talking. Three intervals, so an ordinary dropped reply is not enough. */
	deaf := adiDeafAfter()
	go func() {
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		looked := time.Now()
		for range ticker.C {
			if adiLastUpdate().IsZero() && time.Since(looked) >= adiLookEvery {
				looked = time.Now()
				lookForADI()
			}
			if !adiAvailable.Load() {
				continue
			}
			if err := GetRMEStatus(); err != nil {
				klog.V(2).ErrorS(err, "ADI-2 status poll failed")
				continue
			}
			if !adiListenerLooksDeaf(adiNow(), deaf) {
				continue
			}
			klog.InfoS("no ADI-2 reply for several polls, restarting the listener",
				"quiet_for", adiNow().Sub(adiLastUpdate()).Truncate(time.Second))
			if err := RestartSysExListener(); err != nil {
				klog.ErrorS(err, "could not restart the ADI-2 SysEx listener")
			}
		}
	}()
	klog.Infof("ADI-2 status polling every %v", interval)
}
func SetCurrentStatusMap(vals map[int]map[int]int) {
	klog.V(3).Info(vals)
	change := false
	statusMu.Lock()
	for i, p := range vals {
		for k, v := range p {
			if k == 0 {
				continue
			}
			_, exists := CurrentDeviceStatusMap[i]
			if !exists {
				CurrentDeviceStatusMap[i] = make(map[int]int)
			}
			if CurrentDeviceStatusMap[i][k] != v {
				change = true
			}
			CurrentDeviceStatusMap[i][k] = v

		}
	}
	if change {
		// The whole parameter map at Info level floods a headless log on every
		// SysEx frame; it is a debugging aid, not an event.
		klog.V(3).Infoln(CurrentDeviceStatusMap)
		lastChange = time.Now()
	}
	statusMu.Unlock()

	// Publish a copy, outside the lock.
	//
	// Publishing the live map handed every subscriber - the terminal UI's
	// update loops and the websocket hub - a map this function goes straight
	// back to mutating, so the readers raced the writer however carefully they
	// locked at their own end. And Publish can block on a slow subscriber,
	// which under the lock would stall every inbound SysEx message behind it.
	if change {
		StatusBroker.Publish(statusSnapshot())
	}
}
func SendCommand(channel, parameterIndex, parameterValue int) error {
	parameterValue = limitADI(channel, parameterIndex, parameterValue)
	var mess = []byte{}
	if channel == 12 {
		klog.V(3).Infoln(channel, parameterIndex)

		mess = append([]byte{}, rmeSysExCommandBase...)
		mess = append(mess, adi.GenerateDeviceCommand(parameterIndex, parameterValue)...)

	} else if channel >= 0 && channel <= 15 {
		klog.V(3).Infoln(channel, parameterIndex)
		mess = append([]byte{}, rmeSysExCommandBase...)
		if adi.IsEQAddress(channel) {
			// EQ frequencies need the factor-of-ten flag to reach past 2047 Hz.
			mess = append(mess, adi.GenerateEQCommand(channel, parameterIndex, parameterValue)...)
		} else {
			mess = append(mess, adi.GenerateChannelCommand(channel, parameterIndex, parameterValue)...)
		}
	} else {
		return fmt.Errorf("the ADI-2 has no address %d", channel)
	}
	if len(mess) != len(rmeSysExCommandBase)+3 {
		return fmt.Errorf("%d is out of range for ADI-2 parameter %d.%d", parameterValue, channel, parameterIndex)
	}
	mess = append(mess, SysExClose...)

	klog.V(3).Infof("ADI-2 SysEx % X", mess)

	// The result of the send was being discarded, so a write that never left
	// the machine looked identical to one the device applied.
	if err := adiSend(mess); err != nil {
		klog.ErrorS(err, "ADI-2 SysEx send failed",
			"address", channel, "index", parameterIndex, "value", parameterValue)
		return err
	}

	// The ADI-2 does not echo a parameter it was told to change, and the next
	// status poll can be a full interval away. Without this the console shows
	// the old value for up to ten seconds after a click, which reads as the
	// write having been ignored.
	SetCurrentStatusMap(map[int]map[int]int{channel: {parameterIndex: parameterValue}})
	return nil
}
