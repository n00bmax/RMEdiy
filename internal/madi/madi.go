package madi

import (
	"cmp"
	"fmt"
	"github.com/n00bmax/RMEdiy/internal/hub"
	"maps"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/n00bmax/RMEdiy/internal/adi"
	"github.com/n00bmax/RMEdiy/internal/config"
	"github.com/n00bmax/RMEdiy/internal/midiport"
	"github.com/n00bmax/RMEdiy/pkg/converters"
	"gitlab.com/gomidi/midi/v2"
	"gitlab.com/gomidi/midi/v2/drivers"
	"k8s.io/klog/v2"
)

// RME converters and preamps (ADI-6432, ADI-648, ADI-642, ADI-8 QS, M-32 and
// M-16, Micstasy, DMC-842, OctaMic XTC, 12Mic, AVB Tool) are remote controlled over MIDI with a documented
// SysEx protocol:
//
//	F0 00 20 0D <model> <device> <command> ... F7
//
// 00 20 0D is the manufacturer id, <model> identifies the product, <device> is
// 00h-7Eh for a specific unit or 7Fh to broadcast, and 10h asks for status.
// 20h sets a value and 30h is a value response.
//
// The transport is the interesting part: RME embed MIDI invisibly into the
// MADI stream (channel 56's user data), so a converter sitting on the far end
// of a MADI cable appears on one of the host interface's MIDI ports. On a
// Fireface UFX+ that is MIDI Port 3 (optical) and Port 4 (coaxial).

const (
	rmeBroadcastDevice = 0x7F
	// rmeStatusRequest is what we send; rmeValueResponse is what a device
	// sends back. Telling them apart matters because a MADI loop echoes our
	// own queries straight back at us.
	rmeStatusRequest  = 0x10
	rmeValueResponse  = 0x30
	rmeMinReplyLength = 8
)

// madiModels maps model ids to names. Each id comes from that unit's own
// manual, and nothing is listed without one: a request to an id nothing
// recognises gets no answer and no error, so a guess looks like a dead cable.
// The MADI Converter, MADI Router, ADI-8 DS and ADI-192 DD manuals describe no
// SysEx at all, so they cannot be found this way.
var madiModels = map[byte]string{
	converters.ModelMSeries:  "M-32/M-16", // the dump says which; see decodeMSeries
	0x41:                     "ADI-8 QS",
	converters.ModelDMC842:   "DMC-842",
	converters.ModelADI642:   "ADI-642",
	0x63:                     "ADI-6432",
	converters.ModelADI648:   "ADI-648",
	converters.ModelMicstasy: "Micstasy",
	converters.ModelOctaMic:  "OctaMic XTC",
	converters.Model12Mic:    "12Mic",
	converters.Model12MicD:   "12Mic-D",
	converters.ModelAVBTool:  "AVB Tool",
}

func madiModelName(id byte) string {
	if name, ok := madiModels[id]; ok {
		return name
	}
	return fmt.Sprintf("RME model %#02x", id)
}

// MADIDevice is one unit that answered a status request.
type MADIDevice struct {
	// Key names this unit in meters and device ids. See unitKey.
	Key       string    `json:"key,omitempty"`
	Model     string    `json:"model"`
	ModelID   int       `json:"model_id"`
	DeviceID  int       `json:"device_id"`
	PortName  string    `json:"port_name"`
	InPort    int       `json:"midi_port_in"`
	OutPort   int       `json:"midi_port_out"`
	Reply     string    `json:"reply"`
	FirstSeen time.Time `json:"first_seen"`
	// Parameters are the index/value pairs a value response carries. RME have
	// not published the meaning of each index for every model, so they are
	// exposed raw rather than guessed at.
	Parameters map[int]int `json:"parameters,omitempty"`
	// State is the same dump decoded, for the models whose table RME do
	// publish. Today that is the ADI-6432; see pkg/converters. Absent for
	// anything else, so a client can tell "not decoded" from "all clear".
	State    *converters.MADI6432State `json:"state,omitempty"`
	State8QS *converters.MADI8QSState  `json:"state_8qs,omitempty"`
	// Report is the decoded dump of every other model; see pkg/converters.
	Report *converters.MADIReport `json:"report,omitempty"`
	// PanelID is the ID the unit's own front panel shows, which is one more
	// than the nibble on the wire, and Bank is the address byte's high
	// nibble. Both are carried so nobody has to redo the split downstream -
	// and because telling someone to look for ID 4 when the panel reads 5
	// sends them hunting a fault that is not there.
	PanelID int `json:"panel_id,omitempty"`
	Bank    int `json:"bank"`
	// MADIFirst/MADILast are the eight MADI channels this unit replaces in
	// the stream, where that is defined. See MADIChannelBlock.
	MADIFirst int `json:"madi_first,omitempty"`
	MADILast  int `json:"madi_last,omitempty"`
	// LinePosition is its measured place among the units on its port, from 1.
	LinePosition int `json:"line_position,omitempty"`
}

// MADIScan is the outcome of one sweep.
type MADIScan struct {
	Scanned []string     `json:"scanned"`
	Devices []MADIDevice `json:"devices"`
	// Busy lists ports that could not be opened. On Windows a MIDI port is
	// exclusive, so RME's own MIDI Remote holding a port looks exactly like
	// an empty bus unless we say so.
	Busy     []string  `json:"busy,omitempty"`
	Detail   string    `json:"detail"`
	ScanAt   time.Time `json:"scanned_at"`
	Duration string    `json:"duration"`
}

var (
	lastMADIScan   MADIScan
	lastMADIScanMu sync.RWMutex
)

/* Fold a fresh status reply into the stored scan.
 *
 * The scan ran at boot and then every madi.rescan_seconds - 300 by
 * default - and every reading the Hardware page draws from a converter came
 * out of it: lock, sync, clock source, the ADI-8 QS's INPUT selector,
 * every front-panel lamp. So the markers were being recomputed sixty
 * times a second over a state that was up to five minutes old, and
 * turning the 8 QS's selector from Digital to Analog did nothing on
 * screen until a rescan happened to land. The poller that already holds
 * these ports for level requests asks for status as well now, and this
 * is where the answer lands.
 *
 * It reports whether anything changed. It updates in place rather than appending: a status reply is new
 * values for a device the scan already found, never a discovery. A
 * device the scan has not seen is ignored here and left to the scan,
 * which is the thing that knows how to pair ports by name. */
func updateMADIDeviceState(port string, model, device int, params map[int]int) bool {
	if len(params) == 0 {
		return false
	}
	lastMADIScanMu.Lock()
	defer lastMADIScanMu.Unlock()
	for i := range lastMADIScan.Devices {
		d := &lastMADIScan.Devices[i]
		if d.PortName != port || d.ModelID != model || d.DeviceID != device {
			continue
		}
		before := d.Parameters
		return d.setParameters(params) && !maps.Equal(before, d.Parameters)
	}
	return false
}

// setParameters stores a dump and decodes it. A partial dump of a model that
// has a decoder is refused, because it would replace the full one: the OctaMic
// XTC answers a level request with a status reply that holds only levels.
func (d *MADIDevice) setParameters(params map[int]int) bool {
	// Levels are published as meters. Left in here they would make every dump
	// a change of settings.
	switch d.ModelID {
	case converters.ModelMSeries:
		maps.DeleteFunc(params, func(i, _ int) bool { return i >= 7 && i <= 38 })
	case converters.ModelOctaMic:
		maps.DeleteFunc(params, func(i, _ int) bool { return i >= 26 && i <= 31 })
	}
	report, ok := converters.Decode(d.ModelID, params)
	if _, decodes := converters.Decoders[d.ModelID]; decodes && !ok {
		return false
	}
	d.Parameters = params
	if ok {
		d.Report = report
		if report.Model != "" {
			d.Model = report.Model
		}
	}
	if decoded, ok := converters.DecodeADI6432(d.ModelID, params); ok {
		d.State = &decoded
	}
	if decoded, ok := converters.DecodeADI8QS(d.ModelID, params); ok {
		d.State8QS = &decoded
	}
	return true
}

// parseMADIStatusReply reads a 30h value response, returning the model,
// device id and parameter map. It is the decoding half of
// madiDeviceFromReply without the discovery half, so a poller can refresh
// a device the scan already paired.
func parseMADIStatusReply(msg []byte) (model, device int, params map[int]int, ok bool) {
	start := 0
	if len(msg) > 0 && msg[0] == 0xF0 {
		start = 1
	}
	// manufacturer (3) + model + device + command
	if len(msg) < start+6 {
		return 0, 0, nil, false
	}
	if msg[start] != 0x00 || msg[start+1] != 0x20 || msg[start+2] != 0x0D {
		return 0, 0, nil, false
	}
	if msg[start+5] != rmeValueResponse {
		return 0, 0, nil, false
	}
	return int(msg[start+3]), int(msg[start+4]),
		parseMADIParameters(int(msg[start+3]), msg[start+6:]), true
}

// madiScanRun keeps the timer's scan and a requested one off the same port.
var madiScanRun sync.Mutex

func LastMADIScan() MADIScan {
	lastMADIScanMu.RLock()
	defer lastMADIScanMu.RUnlock()
	// A copy of the list: a status reply writes into it in place.
	scan := lastMADIScan
	scan.Devices = slices.Clone(scan.Devices)
	for i := range scan.Devices {
		scan.Devices[i].LinePosition = madiLinePosition(scan.Devices[i])
	}
	return scan
}

// madiSearches says whether a MIDI port may have converters behind it.
func madiSearches(name string) bool {
	if midiport.LooksLikeRME(name) {
		return true
	}
	for _, part := range config.Current().MADI.Ports {
		if part = strings.TrimSpace(part); part != "" && strings.Contains(strings.ToLower(name), strings.ToLower(part)) {
			return true
		}
	}
	return false
}

// ListenMADI opens every RME-looking MIDI port and reports any SysEx that
// arrives, without sending anything.
//
// This separates two very different failures. If a scan finds nothing but a
// passive listen sees traffic, the device is there and the query is wrong. If
// neither sees anything, the transport is not carrying MIDI at all - which on
// a UFX+ means MIDI over MADI is not reaching the driver.
func ListenMADI(seconds int) MADIScan {
	if seconds <= 0 {
		seconds = 10
	}
	seconds = min(seconds, 30) // a converter not polled for longer reads as offline
	// Our own polling has to stop, or it answers the question by itself.
	madiScanRun.Lock()
	defer madiScanRun.Unlock()
	defer madiHoldPortsForScan()()
	started := time.Now()
	scan := MADIScan{ScanAt: started}

	var mu sync.Mutex
	var seen []MADIDevice
	var stops []func()

	for _, in := range midi.GetInPorts() {
		name := in.String()
		if !madiSearches(name) {
			continue
		}
		if adi.Available.Load() && in.Number() == config.Current().ADI.InPort {
			continue
		}
		port, err := midi.InPort(in.Number())
		if err != nil {
			continue
		}
		scan.Scanned = append(scan.Scanned, name)
		portName, portNumber := name, in.Number()
		stop, err := port.Listen(func(msg []byte, _ int32) {
			device, ok := parseMADIReply(msg)
			if !ok {
				device = MADIDevice{Model: "unrecognised SysEx", Reply: fmt.Sprintf("% X", msg)}
			}
			device.PortName = portName
			device.InPort = portNumber
			device.FirstSeen = time.Now()
			mu.Lock()
			seen = append(seen, device)
			mu.Unlock()
		}, drivers.ListenConfig{SysEx: true, SysExBufferSize: midiport.SysExBuffer})
		if err != nil {
			_ = port.Close()
			continue
		}
		stops = append(stops, func() { stop(); _ = port.Close() })
	}

	time.Sleep(time.Duration(seconds) * time.Second)
	for _, stop := range stops {
		stop()
	}

	mu.Lock()
	scan.Devices = seen
	mu.Unlock()
	scan.Duration = time.Since(started).Round(time.Millisecond).String()
	if len(scan.Devices) == 0 {
		scan.Detail = fmt.Sprintf("listened on %d port(s) for %ds; no SysEx arrived", len(scan.Scanned), seconds)
	} else {
		scan.Detail = fmt.Sprintf("saw %d message(s) while listening", len(scan.Devices))
	}
	klog.Infof("MADI listen: %s", scan.Detail)
	return scan
}

// OnFound is called when a scan found converters, or lost the last one. What was found is
// worth remembering over a restart.
var OnFound func()

// restoreMADIScan puts the last scan back after a restart.
func RestoreScan(cached MADIScan) {
	lastMADIScanMu.Lock()
	defer lastMADIScanMu.Unlock()
	if len(lastMADIScan.Devices) == 0 {
		lastMADIScan = cached
		lastMADIScan.Detail = fmt.Sprintf("%s (from the last scan, not re-queried)", cached.Detail)
	}
}

// ScanMADI sweeps every model and every device id on every RME-looking MIDI
// port. It takes about half a minute and is what the scan button runs. 10h only
// requests status, so nothing is changed on any device that answers.
//
// It takes the ports from the level pollers for the duration, because
// a MIDI port admits one owner and a scan that cannot open a port reports
// the device as gone rather than as unexamined.
func ScanMADI() MADIScan {
	madiScanRun.Lock()
	defer madiScanRun.Unlock()
	defer madiHoldPortsForScan()()
	forgetMADIOrder() // the cables may have moved
	return scanMADI(true)
}

// ScanMADIQuick broadcasts to each model and listens. It is fast enough to
// run at startup, which is the point: before this, a MADI converter was
// invisible until somebody pressed a button, so the device rail was empty on
// a machine that had one plugged in and working.
func ScanMADIQuick() MADIScan {
	madiScanRun.Lock()
	defer madiScanRun.Unlock()
	defer madiHoldPortsForScan()()
	return scanMADI(false)
}

func scanMADI(full bool) MADIScan {
	started := time.Now()
	scan := MADIScan{ScanAt: started}
	before := LastMADIScan()

	ins := midi.GetInPorts()
	outs := midi.GetOutPorts()
	outList := make([]midiport.Port, 0, len(outs))
	for _, port := range outs {
		outList = append(outList, midiport.Port{Number: port.Number(), Name: port.String()})
	}

	for _, in := range ins {
		name := in.String()
		if !madiSearches(name) {
			continue
		}
		// Skip the port the ADI-2 is already using; it is held open by the
		// SysEx listener and is not a MADI transport anyway.
		if adi.Available.Load() && in.Number() == config.Current().ADI.InPort {
			continue
		}
		out, ok := midiport.MatchingOut(name, outList)
		if !ok {
			continue
		}
		found, err := probeMADIPort(in.Number(), out.Number, name, before.Devices, full)
		if err != nil {
			scan.Busy = append(scan.Busy, fmt.Sprintf("%s (%v)", name, err))
			continue
		}
		scan.Scanned = append(scan.Scanned, name)
		scan.Devices = append(scan.Devices, found...)
	}

	scan.Duration = time.Since(started).Round(time.Millisecond).String()
	busy := ""
	if len(scan.Busy) > 0 {
		busy = fmt.Sprintf("; %d port(s) in use by another application, close it and scan again", len(scan.Busy))
	}
	switch {
	case len(scan.Scanned) == 0 && len(scan.Busy) > 0:
		scan.Detail = "every RME MIDI port is held by another application" + busy
	case len(scan.Scanned) == 0:
		scan.Detail = "no RME MIDI ports available to scan"
	case len(scan.Devices) == 0:
		scan.Detail = fmt.Sprintf("scanned %d port(s); nothing answered a status request%s", len(scan.Scanned), busy)
	default:
		scan.Detail = fmt.Sprintf("found %d device(s)%s", len(scan.Devices), busy)
	}

	scan = MergeScan(before, scan)
	lastMADIScanMu.Lock()
	lastMADIScan = scan
	lastMADIScanMu.Unlock()
	hub.Invalidate(hub.MADI)
	// Finding hardware is worth remembering: a scan is a deliberate act and
	// the result should outlive a restart.
	if len(scan.Devices) > 0 || len(before.Devices) > 0 {
		if OnFound != nil {
			OnFound()
		}
	}
	klog.Infof("MADI scan: %s", scan.Detail)
	return scan
}

func probeMADIPort(inPort, outPort int, portName string, known []MADIDevice, full bool) ([]MADIDevice, error) {
	in, err := midi.InPort(inPort)
	if err != nil {
		return nil, fmt.Errorf("cannot open input: %w", err)
	}
	defer in.Close()
	out, err := midi.OutPort(outPort)
	if err != nil {
		return nil, fmt.Errorf("cannot open output: %w", err)
	}
	defer out.Close()

	var mu sync.Mutex
	found := map[string]MADIDevice{}

	stop, err := in.Listen(func(msg []byte, _ int32) {
		device, ok := parseMADIReply(msg)
		if !ok {
			return
		}
		device.PortName = portName
		device.InPort, device.OutPort = inPort, outPort
		device.FirstSeen = time.Now()
		device.PanelID = MADIPanelID(device.DeviceID)
		device.Bank = MADIBank(device.DeviceID)
		if first, last, ok := MADIChannelBlock(device.ModelID, device.DeviceID); ok {
			device.MADIFirst, device.MADILast = first, last
		}
		mu.Lock()
		found[fmt.Sprintf("%d/%d", device.ModelID, device.DeviceID)] = device
		mu.Unlock()
	}, drivers.ListenConfig{SysEx: true, SysExBufferSize: midiport.SysExBuffer})
	if err != nil {
		return nil, fmt.Errorf("cannot listen: %w", err)
	}
	defer stop()

	ask := func(q [2]byte, quiet time.Duration) {
		if err := out.Send([]byte{0xF0, 0x00, 0x20, 0x0D, q[0], q[1], rmeStatusRequest, 0xF7}); err == nil {
			time.Sleep(quiet)
		}
	}
	answered := func() map[string]bool {
		mu.Lock()
		defer mu.Unlock()
		list := map[string]bool{}
		for key := range found {
			list[key] = true
		}
		return list
	}
	for _, q := range madiQueries(known, full) {
		ask(q, 8*time.Millisecond)
	}
	// Replies arrive asynchronously, so collect after the whole sweep rather
	// than waiting between queries.
	time.Sleep(600 * time.Millisecond)

	// Units on one line talk over each other: one that is answering loses what arrives
	// meanwhile, and a lost answer made a working converter disappear. So who did not
	// answer is asked again, now that the others are quiet.
	if len(answered()) > 0 || len(known) > 0 {
		for _, q := range madiAskAgain(answered()) {
			ask(q, 8*time.Millisecond)
		}
		time.Sleep(300 * time.Millisecond)
	}
	for range 2 {
		for _, d := range known {
			if midiport.Normalize(d.PortName) == midiport.Normalize(portName) && !answered()[madiKey(d)] {
				ask([2]byte{byte(d.ModelID), byte(d.DeviceID)}, 250*time.Millisecond)
			}
		}
	}

	mu.Lock()
	defer mu.Unlock()
	devices := make([]MADIDevice, 0, len(found))
	for _, device := range found {
		devices = append(devices, device)
	}
	return devices, nil
}

// madiAskAgain lists the broadcasts to models of which nobody has answered.
func madiAskAgain(answered map[string]bool) [][2]byte {
	models := map[byte]bool{}
	for key := range answered {
		var model, device int
		if n, _ := fmt.Sscanf(key, "%d/%d", &model, &device); n == 2 {
			models[byte(model)] = true
		}
	}
	return slices.DeleteFunc(madiQueries(nil, false), func(q [2]byte) bool { return models[q[0]] })
}

// madiQueries lists who a scan asks, as model and device id.
func madiQueries(known []MADIDevice, full bool) [][2]byte {
	var ask [][2]byte
	// A broadcast to every model in the Premium Line block, and to the named
	// ones outside it, such as the ADI-8 QS at 41h.
	for model := byte(0x60); model <= 0x6F; model++ {
		ask = append(ask, [2]byte{model, rmeBroadcastDevice})
	}
	for model := range madiModels {
		if model < 0x60 || model > 0x6F {
			ask = append(ask, [2]byte{model, rmeBroadcastDevice})
			// The 12Mic family's table has ids 0 to 15 and does not mention a broadcast.
			if deviceIDs(model) == 16 {
				ask = append(ask, [2]byte{model, 0})
			}
		}
	}
	// A unit with its "MIDI Remote offset" changed may answer only its own id.
	// The sweep that finds it takes half a minute, so it is behind the Scan
	// button. Once found, the quick pass asks for it by that id.
	for _, d := range known {
		ask = append(ask, [2]byte{byte(d.ModelID), byte(d.DeviceID)})
	}
	if full {
		for model := range madiModels {
			for device := byte(0); device < deviceIDs(model); device++ {
				ask = append(ask, [2]byte{model, device})
			}
		}
	}
	return ask
}

// deviceIDs is how many ids a model can be set to.
func deviceIDs(model byte) byte {
	switch int(model) {
	case converters.Model12Mic, converters.Model12MicD, converters.ModelAVBTool:
		return 16
	}
	return rmeBroadcastDevice
}

// parseMADIReply recognises a Premium Line answer and pulls out the model and
// device ids. The driver may or may not include the F0 framing byte.
func parseMADIReply(msg []byte) (MADIDevice, bool) {
	start := 0
	if len(msg) > 0 && msg[0] == 0xF0 {
		start = 1
	}
	if len(msg) < start+5 {
		return MADIDevice{}, false
	}
	if msg[start] != midiport.SysExHeader[0] || msg[start+1] != midiport.SysExHeader[1] || msg[start+2] != midiport.SysExHeader[2] {
		return MADIDevice{}, false
	}
	model := msg[start+3]
	// An ADI-2 answering its own id is not a MADI device.
	if _, isADI := adi.Devices[adi.DeviceID(model)]; isADI {
		return MADIDevice{}, false
	}
	if len(msg) < start+6 {
		return MADIDevice{}, false
	}
	command := msg[start+5]
	// Reject our own query coming back. A MADI chain can loop the stream, and
	// an echoed status request is byte-identical to a device that answered -
	// except for this byte. Without the check every id in the sweep "finds" a
	// device, which is exactly what a live UFX+ produced.
	if command == rmeStatusRequest {
		return MADIDevice{}, false
	}
	if command != rmeValueResponse {
		return MADIDevice{}, false
	}
	device := MADIDevice{
		Model:    madiModelName(model),
		ModelID:  int(model),
		DeviceID: int(msg[start+4]),
		Reply:    fmt.Sprintf("% X", msg),
	}
	// A partial dump still proves the unit is there.
	device.setParameters(parseMADIParameters(device.ModelID, msg[start+6:]))
	return device, true
}

// parseMADIParameters reads the parameters that follow the command byte of a
// value response: an index and a value each, or an index and two values on the
// OctaMic XTC and the 12Mic family, which are joined low byte first.
func parseMADIParameters(model int, payload []byte) map[int]int {
	size := 2
	if converters.TwoBytes(model) {
		size = 3
	}
	params := map[int]int{}
	for i := 0; i+size <= len(payload) && payload[i] != 0xF7; i += size {
		value := int(payload[i+1])
		if size == 3 {
			value |= int(payload[i+2]) << 7
		}
		params[int(payload[i])] = value
	}
	if len(params) == 0 {
		return nil
	}
	return params
}

// StartMADIDiscovery looks for MADI converters once, shortly after startup.
//
// Nothing used to do this. ScanMADI was reachable only from its HTTP handler,
// so a converter that was present, powered and answering did not appear in
// the device rail until somebody happened to press Scan - and since the rail
// is the only place it would have been mentioned, there was nothing to
// suggest pressing it. The symptom was "the 6432 is working but RMEdiy does
// not show it", which reads as a protocol failure rather than a missing call.
//
// It runs in a goroutine because even the quick pass puts SysEx on the bus and
// waits for replies, and it waits a moment first so the ADI-2's own listener
// has claimed its port and will be skipped rather than probed.
func StartMADIDiscovery() {
	go func() {
		time.Sleep(3 * time.Second)
		Rescan() // merges, so a port another program holds keeps its device
		klog.Infof("MADI discovery: %s", LastMADIScan().Detail)
	}()

	// Level meters are a separate poll from the status scan: the scan is a
	// few seconds apart, a meter has to be a few times a second.
	StartMADILevelPolling(time.Duration(config.Current().MADI.LevelIntervalMS) * time.Millisecond)

	every := time.Duration(config.Current().MADI.RescanSeconds) * time.Second
	if every <= 0 {
		return
	}
	go func() {
		ticker := time.NewTicker(every)
		defer ticker.Stop()
		for range ticker.C {
			Rescan()
		}
	}()
}

// rescanMADI repeats the quick pass so a converter powered on after startup
// turns up on its own.
//
// The care here is in not *losing* a device. A port held by another
// application - RME's own MIDIRemote, most obviously - cannot be probed, and
// a scan that could not look is not evidence that nothing is there. So a
// device previously seen on a port that came back busy is carried forward,
// and only a port that was actually scanned is allowed to retire one.
func Rescan() {
	before := LastMADIScan()
	if scan := ScanMADIQuick(); len(scan.Devices) != len(before.Devices) {
		klog.Infof("MADI rescan: %s (was %d device(s))", scan.Detail, len(before.Devices))
	}
}

// mergeMADIScan carries a previously known device forward when the port it
// was found on could not be probed this time.
func MergeScan(before, scan MADIScan) MADIScan {
	// Without the number at the end of a port's name. Windows can change that,
	// and then the same unit stood in the list twice.
	scanned := map[string]bool{}
	for _, name := range scan.Scanned {
		scanned[midiport.Normalize(name)] = true
	}
	seen := map[string]bool{}
	for _, device := range scan.Devices {
		seen[midiport.Normalize(device.PortName)+madiKey(device)] = true
	}
	carried := 0
	for _, device := range before.Devices {
		// Present again, or its port really was looked at and stayed quiet:
		// either way this scan is authoritative for it.
		if seen[midiport.Normalize(device.PortName)+madiKey(device)] || scanned[midiport.Normalize(device.PortName)] {
			continue
		}
		scan.Devices = append(scan.Devices, device)
		carried++
	}
	if carried > 0 {
		scan.Detail = fmt.Sprintf("%s; %d kept from an earlier scan on a port that was busy", scan.Detail, carried)
	}
	// Units answer in any order, and the Hardware page draws them in this one.
	slices.SortFunc(scan.Devices, func(a, b MADIDevice) int {
		return cmp.Or(cmp.Compare(a.PortName, b.PortName), cmp.Compare(a.ModelID, b.ModelID), cmp.Compare(a.DeviceID, b.DeviceID))
	})
	nameMADIUnits(scan.Devices)
	return scan
}

// nameMADIUnits gives each unit its Key: model and device id, and the MIDI port
// too for the second of two that agree in both. Two MADI lines can each hold,
// say, an ADI-8 QS with ID 1, and they shared one set of meters and settings.
// Most rigs have no such pair and keep the short key their dashboards use. A unit
// that was once the second keeps its longer key when the first is unplugged.
func nameMADIUnits(devices []MADIDevice) {
	madiSecondMu.Lock()
	defer madiSecondMu.Unlock()
	taken := map[string]bool{}
	for i := range devices {
		d := &devices[i]
		d.Key = madiKey(*d)
		unit := midiport.Normalize(d.PortName) + " " + d.Key
		if taken[d.Key] || madiSecond[unit] {
			madiSecond[unit] = true
			d.Key += "@" + strings.Map(func(r rune) rune {
				if unicode.IsLetter(r) || unicode.IsDigit(r) {
					return r
				}
				return -1
			}, midiport.Normalize(d.PortName))
		}
		taken[d.Key] = true
	}
}

var (
	madiSecondMu sync.Mutex
	madiSecond   = map[string]bool{} // by port, model and device id
)

// unitKey is the unit's own key, which madiKey is not when two units share a
// model and a device id.
func (d MADIDevice) UnitKey() string { return cmp.Or(d.Key, madiKey(d)) }

func madiKey(d MADIDevice) string { return fmt.Sprintf("%d/%d", d.ModelID, d.DeviceID) }
