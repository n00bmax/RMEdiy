package madi

// Level meter polling for Premium Line converters.
//
// Chapter 19.2 of the ADI-8 QS manual documents a second request alongside the
// status one: 11h asks for level meter data and the unit answers with message
// type 31h carrying one byte per channel -
//
//	F0 00 20 0D 41 <dev> 31 <AD1..AD8> <DA1..DA8> F7
//
// The reply is a peak-since-last-request: the manual says the stored value is
// transmitted with the next request and then reset, so polling at a steady
// rate gives a proper peak-reading meter rather than a sampled instant, and
// two pollers would each see half the peaks. There is one poller per device
// for that reason.
//
// RME publish the frame but not a byte-to-dB table, so the scale here is
// measured rather than quoted, and the raw byte is carried alongside the dB
// figure so a client can show what the device actually said. See
// madiLevelDB.

import (
	"fmt"
	"github.com/n00bmax/RMEdiy/internal/hub"
	"sort"
	"sync"
	"sync/atomic"
	"time"

	"github.com/n00bmax/RMEdiy/internal/converters"
	"github.com/n00bmax/RMEdiy/internal/midiport"
	"gitlab.com/gomidi/midi/v2"
	"gitlab.com/gomidi/midi/v2/drivers"
	"k8s.io/klog/v2"
)

const (
	rmeLevelRequest  = 0x11
	rmeLevelResponse = 0x31
)

// MADILevels is one reading from one unit.
type MADILevels struct {
	AD []float64 `json:"ad"`
	DA []float64 `json:"da"`
	// GainReduction is how much the limiter is pulling each input down. The
	// table marks the field A/D only, so there is no output equivalent and
	// nothing should invent one.
	GainReduction []float64 `json:"gain_reduction"`
	OverAD        []bool    `json:"over_ad"`
	OverDA        []bool    `json:"over_da"`
	// The reply exactly as it arrived, for the diagnostics endpoint.
	Raw   string    `json:"raw"`
	RawAD []int     `json:"raw_ad"`
	RawDA []int     `json:"raw_da"`
	At    time.Time `json:"at"`
}

var (
	madiLevelMu sync.RWMutex
	madiLevels  = map[string]MADILevels{}
)

// MADILevelsFor returns the last reading for a device, if there is one.
func MADILevelsFor(d MADIDevice) (MADILevels, bool) {
	madiLevelMu.RLock()
	defer madiLevelMu.RUnlock()
	l, ok := madiLevels[d.UnitKey()]
	return l, ok
}

// Below the console's own MIN_DB, so a silent converter channel draws as
// nothing rather than as a bar pinned at the scale's bottom.
const madiLevelSilent = -144.0

// madiLevelDB turns a level byte into dBFS.
//
// The byte is not a 0..127 level. Chapter 19.2's table splits it into two
// three-bit fields:
//
//	bits 0-2  level      0 = < -60 dBFS   4 = < -3 dBFS
//	                     1 = < -30 dBFS   5 = < -1 dBFS
//	                     2 = < -12 dBFS   6 = < 0 dBFS
//	                     3 = < -6 dBFS    7 = over
//	bits 3-5  gain reduction, A/D only
//	                     0 = none         4 = > 6 dB
//	                     1 = < 1 dB       5 = > 9 dB
//	                     2 = > 1 dB       6 = > 12 dB
//	                     3 = > 3 dB       7 = > 15 dB
//
// So it is an eight-step ladder, which is what the front panel's seven LEDs
// plus OVR show, and not a continuous reading at all. An earlier version of
// this file read the whole byte as a linear 0..127 value, which made every
// real reading look like silence: the live unit sends 1 and 2, and those are
// the -60..-30 and -30..-12 bands, not two counts above a floor of zero.
//
// Each step means "below this threshold", so the step a channel is on tells
// you it reached the previous threshold and not the next one. The lower edge
// of that band is what gets reported, because it is the part that is known -
// reporting the upper edge would turn a signal somewhere under -12 dBFS into
// a claim of -12 dBFS, and a meter that overstates is worse than a coarse
// one.
var madiLevelBands = [8]float64{
	madiLevelSilent, // below -60 dBFS: nothing worth drawing
	-60, -30, -12, -6, -3, -1, 0,
}

// madiGainReduction is the dB of limiting the step stands for, again as the
// lower edge: step 2 is "more than 1 dB" and is reported as 1.
var madiGainReduction = [8]float64{0, 0, 1, 3, 6, 9, 12, 15}

func madiLevelDB(b int) float64 {
	return madiLevelBands[b&0x07]
}

// madiLevelGR is the gain reduction a byte reports. It is meaningful on the
// AD channels only - the table marks the field "A/D only" - so a caller must
// not read it off a DA byte.
func madiLevelGR(b int) float64 {
	return madiGainReduction[(b>>3)&0x07]
}

// madiLevelOver reports the top step, which is an overload rather than a
// level: the table calls it "over" instead of giving it a threshold.
func madiLevelOver(b int) bool { return b&0x07 == 7 }

// Lower edges of the steps the other units send, silence first. The Micstasy
// and DMC-842 share fourteen steps; the M series has its own for AD and DA.
var (
	micLevelBands = []float64{madiLevelSilent, -70, -60, -50, -42, -36, -30, -24, -18, -12, -6, -3, -1, 0}
	mADLevelBands = []float64{madiLevelSilent, -42, -18, -9, -3, 0}
	mDALevelBands = []float64{madiLevelSilent, -54, -36, -18, -9, -3, 0}
	mGainBands    = []float64{0, 1, 3, 6, 9, 12, 15, 18}
)

func step(bands []float64, i int) float64 {
	if i >= len(bands) {
		i = len(bands) - 1
	}
	return bands[i]
}

// netMicLevels is how many levels a unit of the 12Mic family sends.
var netMicLevels = map[int]int{converters.Model12Mic: 16, converters.Model12MicD: 16, converters.ModelAVBTool: 12}

// octaMicLevelDB is the formula from the OctaMic XTC's level meter table. The 12Mic
// family's is the same.
func octaMicLevelDB(v int) float64 {
	switch {
	case v >= 126:
		return 0
	case v >= 95:
		return float64(v-125) * 0.2
	case v >= 23:
		return float64(v-107) * 0.5
	case v >= 1:
		return float64(v - 65)
	}
	return madiLevelSilent
}

// parseMADILevels reads the meters out of any reply that carries them. Most
// units send 31h with a byte per channel. The M series has its levels in the
// status dump, and the OctaMic XTC sends them as status parameters.
func parseMADILevels(msg []byte) (model, device int, l MADILevels, ok bool) {
	if len(msg) > 0 && msg[0] == 0xF0 {
		msg = msg[1:]
	}
	if len(msg) < 7 || msg[0] != 0x00 || msg[1] != 0x20 || msg[2] != 0x0D {
		return 0, 0, l, false
	}
	model, device = int(msg[3]), int(msg[4])
	payload := msg[6:]
	for len(payload) > 0 && payload[len(payload)-1] == 0xF7 {
		payload = payload[:len(payload)-1]
	}
	l = MADILevels{Raw: fmt.Sprintf("% X", msg), At: time.Now()}
	ad := func(raw int, db float64, over bool) {
		l.RawAD, l.AD, l.OverAD = append(l.RawAD, raw), append(l.AD, db), append(l.OverAD, over)
	}
	da := func(raw int, db float64, over bool) {
		l.RawDA, l.DA, l.OverDA = append(l.RawDA, raw), append(l.DA, db), append(l.OverDA, over)
	}
	switch {
	case msg[5] == rmeLevelResponse && model == 0x41 && len(payload) >= 16:
		for i := 0; i < 8; i++ {
			a, d := int(payload[i]&0x7F), int(payload[8+i]&0x7F)
			ad(a, madiLevelDB(a), madiLevelOver(a))
			da(d, madiLevelDB(d), madiLevelOver(d))
			l.GainReduction = append(l.GainReduction, madiLevelGR(a))
		}
	case msg[5] == rmeLevelResponse && (model == converters.ModelMicstasy || model == converters.ModelDMC842) && len(payload) >= 8:
		for _, b := range payload[:8] {
			v := int(b & 0x0F)
			ad(int(b), step(micLevelBands, v), v >= 13)
		}
	case msg[5] == rmeLevelResponse && netMicLevels[model] > 0 && len(payload) >= netMicLevels[model]:
		// The microphones, then every output before its volume, then the same after it.
		// What leaves the socket is the last part.
		n := netMicLevels[model]
		mics, outs := 12, 2
		if model == converters.ModelAVBTool {
			mics, outs = 4, 4
		}
		for _, b := range payload[:mics] {
			ad(int(b), octaMicLevelDB(int(b)), b >= 126)
		}
		for _, b := range payload[n-outs : n] {
			da(int(b), octaMicLevelDB(int(b)), b >= 126)
		}
	case msg[5] == rmeValueResponse && model == converters.ModelMSeries:
		p := parseMADIParameters(model, payload)
		info, known := p[3]
		if !known {
			return 0, 0, MADILevels{}, false
		}
		count := 16
		if converters.Bit(info, 1) {
			count = 32
		}
		for i := 0; i < count; i++ {
			v, sent := p[7+i]
			if !sent {
				break
			}
			if converters.Bit(info, 0) {
				da(v, step(mDALevelBands, v&7), v&7 >= 6)
				continue
			}
			ad(v, step(mADLevelBands, v&7), v&7 >= 5)
			gr := 0.0
			if converters.Bit(v, 6) {
				gr = mGainBands[v>>3&7]
			}
			l.GainReduction = append(l.GainReduction, gr)
		}
	case msg[5] == rmeValueResponse && model == converters.ModelOctaMic:
		p := parseMADIParameters(model, payload)
		for i := 26; i <= 31; i++ {
			pair, sent := p[i]
			if !sent {
				return 0, 0, MADILevels{}, false
			}
			for _, v := range []int{converters.LowByte(pair), converters.HighByte(pair)} {
				if i < 30 {
					ad(v, octaMicLevelDB(v), v >= 126)
				} else {
					da(v, octaMicLevelDB(v), v >= 126)
				}
			}
		}
	}
	return model, device, l, len(l.AD)+len(l.DA) > 0
}

/* A scan and the level poller cannot both hold a MIDI port.
 *
 * The poller opens its device's in and out port and keeps them for as long
 * as the device is there, which is right for a 20 Hz poll - reopening a
 * port per tick is expensive and loses replies. But a MIDI port on Windows
 * admits one owner, so while the poller holds UFX+ Midi Port 3, a scan of
 * that port opens nothing and hears nothing. The symptom was the ADI-6432
 * dropping off the Hardware page: a full 29-second sweep came back "scanned 4
 * ports; nothing answered", and the converter that had been answering all
 * session looked unplugged.
 *
 * It is not a lock ordering problem, it is a handover. A scan announces
 * that it wants the ports, every poller finishes its tick and closes, the
 * scan runs, and the pollers reopen. madiScanWanted is what the poller
 * checks between ticks, and the RWMutex is what makes the scan wait for
 * them to actually let go rather than racing them to the port.
 */
var (
	madiScanGate   sync.RWMutex
	madiScanWanted atomic.Int32
)

// madiHoldPortsForScan takes the ports away from the level pollers. The
// returned function gives them back; call it with defer.
func madiHoldPortsForScan() func() {
	madiScanWanted.Add(1)
	madiScanGate.Lock()
	return func() {
		madiScanGate.Unlock()
		madiScanWanted.Add(-1)
	}
}

/* One poller per MIDI port, not per device.
 *
 * Two converters answer on UFX+ Midi Port 3, and a port can only be
 * opened once - so a goroutine each would have had the second one fail
 * to open, silently, for the whole life of the process. The poller
 * serves every device it was given: a status request to all of them so
 * the Hardware page's readings are live, and a level request to the ones
 * whose model is documented to answer 11h.
 */
func pollMADIPort(devs []MADIDevice, every time.Duration, stop <-chan struct{}) {
	for {
		select {
		case <-stop:
			return
		default:
		}
		madiScanGate.RLock()
		done := pollMADIPortHolding(devs, every, stop)
		madiScanGate.RUnlock()
		if done {
			return
		}
		// Out of the way long enough for the waiting scan to take the lock.
		select {
		case <-stop:
			return
		case <-time.After(300 * time.Millisecond):
		}
	}
}

// How often each device is asked for its status. Fast enough that turning
// a knob on the front panel shows up while the hand is still on it, slow
// enough to leave the port to the level stream.
const madiStatusEvery = time.Second

// madiHeard is when each converter last sent its status.
var (
	madiHeardMu sync.Mutex
	madiHeard   = map[string]time.Time{}
	madiReplies = map[string]int{}
)

// MADIStatusSeen is how the status poll of one converter is doing.
type MADIStatusSeen struct {
	Replies int       `json:"replies"`
	Last    time.Time `json:"last"`
}

// MADIStatusReplies counts each converter's answers to the status poll. Without
// them its settings would only follow the slow rescan, and look frozen.
func MADIStatusReplies() map[string]MADIStatusSeen {
	madiHeardMu.Lock()
	defer madiHeardMu.Unlock()
	out := map[string]MADIStatusSeen{}
	for key, at := range madiHeard {
		out[key] = MADIStatusSeen{Replies: madiReplies[key], Last: at}
	}
	return out
}

func NoteReply(key string, now time.Time) {
	madiHeardMu.Lock()
	madiHeard[key] = now
	madiReplies[key]++
	madiHeardMu.Unlock()
}

// madiAnswering is false once a converter that answered its status request has
// stopped. A full scan holds the port for half a minute, so silence has to be
// longer than that. One the poll has not heard yet was found by the scan.
func Answering(d MADIDevice, now time.Time) bool {
	madiHeardMu.Lock()
	defer madiHeardMu.Unlock()
	last, ok := madiHeard[d.UnitKey()]
	if !ok {
		// Remembered from an earlier run and silent in this one is not an answer.
		return !d.FirstSeen.Before(StartedAt)
	}
	return now.Sub(last) < 45*time.Second
}

var StartedAt = time.Now()

// madiPortsNow finds the two sides of a MIDI port by the name it had in a scan.
func PortsNow(name string, ins, outs []midiport.Port) (in, out int, ok bool) {
	for _, port := range ins {
		if midiport.Normalize(port.Name) != midiport.Normalize(name) {
			continue
		}
		pair, found := midiport.MatchingOut(port.Name, outs)
		return port.Number, pair.Number, found
	}
	return 0, 0, false
}

func pollMADIPortHolding(devs []MADIDevice, every time.Duration, stop <-chan struct{}) bool {
	if len(devs) == 0 {
		return true
	}
	port := devs[0]
	// By name: the saved number is from the last scan, perhaps before a restart
	// of the PC, and Windows may have given it to another device since.
	ins, outs := midiport.List()
	inPort, outPort, found := PortsNow(port.PortName, ins, outs)
	if !found {
		klog.V(2).Infof("MADI poll: %s is not there", port.PortName)
		return true
	}
	in, err := midi.InPort(inPort)
	if err != nil {
		klog.Warningf("MADI poll: cannot open %s in: %v", port.PortName, err)
		return true
	}
	defer in.Close()
	out, err := midi.OutPort(outPort)
	if err != nil {
		klog.Warningf("MADI poll: cannot open %s out: %v", port.PortName, err)
		return true
	}
	defer out.Close()

	units := map[string]string{} // the key of each unit polled, by the ids in its replies
	for _, d := range devs {
		units[madiKey(d)] = d.UnitKey()
	}

	answered := make(chan string, 1)
	order := &madiOrderTap{}
	listen, err := in.Listen(func(msg []byte, _ int32) {
		if order.take(msg) {
			return
		}
		// A reply can carry the settings, the levels or both.
		if model, device, params, ok := parseMADIStatusReply(msg); ok {
			ids := madiKey(MADIDevice{ModelID: model, DeviceID: device})
			select {
			case answered <- ids:
			default:
			}
			if key, ours := units[ids]; ours {
				NoteReply(key, time.Now())
				if updateMADIDeviceState(port.PortName, model, device, params) {
					hub.Invalidate(hub.MADI)
				}
			}
		}
		model, device, reading, ok := parseMADILevels(msg)
		key, ours := units[madiKey(MADIDevice{ModelID: model, DeviceID: device})]
		if !ok || !ours {
			return
		}
		madiLevelMu.Lock()
		madiLevels[key] = reading
		madiLevelMu.Unlock()
		hub.Invalidate(hub.Meters)
	}, drivers.ListenConfig{SysEx: true, SysExBufferSize: midiport.SysExBuffer})
	if err != nil {
		klog.Warningf("MADI poll: cannot listen on %s: %v", port.PortName, err)
		return true
	}
	defer listen()
	findMADIOrder(out.Send, order, devs)

	klog.Infof("MADI poll: %d device(s) on %s, levels every %v, status every %v",
		len(devs), port.PortName, every, madiStatusEvery)

	ticker := time.NewTicker(every)
	defer ticker.Stop()
	turn := madiStatusTurn{devs: devs, gap: madiStatusEvery / time.Duration(len(devs))}
	for {
		// A scan is waiting for this port. Close and let it have it; the
		// outer loop reopens once the scan is done.
		if madiScanWanted.Load() > 0 {
			return false
		}
		if d, due := turn.next(time.Now()); due {
			select { // an answer that came too late for its own turn
			case <-answered:
			default:
			}
			if err := out.Send(madiRequest(d, rmeStatusRequest)); err != nil {
				klog.V(2).Infof("MADI poll: status send failed on %s: %v", d.PortName, err)
				return true
			}
			if !waitForMADIStatus(answered, madiKey(d), stop) {
				return true
			}
			ticker.Reset(every)
		}
		for _, d := range devs {
			request, ok := madiLevelRequest[d.ModelID]
			if !ok {
				continue
			}
			if err := out.Send(madiRequest(d, request)); err != nil {
				klog.V(2).Infof("MADI poll: level send failed on %s: %v", d.PortName, err)
				return true
			}
		}
		select {
		case <-stop:
			return true
		case <-ticker.C:
		}
	}
}

func madiRequest(d MADIDevice, command byte) []byte {
	return []byte{0xF0, 0x00, 0x20, 0x0D, byte(d.ModelID), byte(d.DeviceID), command, 0xF7}
}

// madiStatusTurn asks one converter at a time for its settings.
//
// The ADI-8 QS does not answer a status request that has a level request right
// behind it. Sent that way it answered none, its settings followed only the
// rescan every five minutes, and turning a control on the unit did nothing here.
type madiStatusTurn struct {
	devs []MADIDevice
	gap  time.Duration
	at   time.Time
	i    int
}

func (t *madiStatusTurn) next(now time.Time) (MADIDevice, bool) {
	if len(t.devs) == 0 || now.Sub(t.at) < t.gap {
		return MADIDevice{}, false
	}
	t.at = now
	d := t.devs[t.i%len(t.devs)]
	t.i++
	return d, true
}

// waitForMADIStatus holds the level requests back until the converter has
// answered, or for a quarter of a second. It returns false when told to stop.
func waitForMADIStatus(answered <-chan string, key string, stop <-chan struct{}) bool {
	limit := time.NewTimer(250 * time.Millisecond)
	defer limit.Stop()
	for {
		select {
		case <-stop:
			return false
		case got := <-answered:
			if got == key {
				return true
			}
		case <-limit.C:
			return true
		}
	}
}

func AddMeters(into map[string]float32) {
	madiLevelMu.RLock()
	defer madiLevelMu.RUnlock()
	for key, reading := range madiLevels {
		// A reading nobody has refreshed is not a meter any more. The poll is
		// a few times a second, so a second of silence means the port went
		// away - and a stale number drawn as a live one is the failure this
		// whole project keeps running into.
		if time.Since(reading.At) > time.Second {
			continue
		}
		for i, db := range reading.AD {
			into[fmt.Sprintf("madi/%s/ad/%d", key, i)] = float32(db)
		}
		for i, db := range reading.DA {
			into[fmt.Sprintf("madi/%s/da/%d", key, i)] = float32(db)
		}
		// Limiter gain reduction, published alongside the levels so the
		// console can draw the front panel's limiter lamps. The table marks
		// the field A/D only, so there is no da equivalent here either.
		for i, gr := range reading.GainReduction {
			into[fmt.Sprintf("madi/%s/gr/%d", key, i)] = float32(gr)
		}
	}
}

// AllMADILevels returns every converter's last reading, raw bytes
// included, for the diagnostics endpoint.
func AllMADILevels() map[string]MADILevels {
	madiLevelMu.RLock()
	defer madiLevelMu.RUnlock()
	out := make(map[string]MADILevels, len(madiLevels))
	for k, v := range madiLevels {
		out[k] = v
	}
	return out
}

// Only models whose manual describes levels are asked. The others would not
// answer, which looks the same as a dead cable.
var madiLevelRequest = map[int]byte{
	0x41:                     rmeLevelRequest,  // manual 19.2
	converters.ModelMicstasy: rmeLevelRequest,  // manual 20.2
	converters.ModelDMC842:   rmeLevelRequest,  // manual 21.2
	converters.ModelOctaMic:  rmeLevelRequest,  // manual 29.2
	converters.Model12Mic:    rmeLevelRequest,  // chart 511
	converters.Model12MicD:   rmeLevelRequest,  // chart 511
	converters.ModelAVBTool:  rmeLevelRequest,  // chart 511
	converters.ModelMSeries:  rmeStatusRequest, // the levels are in the status dump
}

// StartMADILevelPolling keeps one poller running per device that supports the
// level request. It is reconciled rather than started once, because a rescan
// can find a converter that was not there at boot - and because a poller
// whose port has gone away returns, so something has to notice and start it
// again when the device comes back.
func StartMADILevelPolling(every time.Duration) {
	if every <= 0 {
		every = 50 * time.Millisecond
	}
	running := map[string]chan struct{}{}
	var mu sync.Mutex

	go func() {
		for {
			// Grouped by port, because that is the thing that can only be
			// opened once. Every scanned device is polled, not only the
			// level-capable ones: the status request is what keeps the Rig
			// page's lock, clock and input-selector readings live.
			byPort := map[string][]MADIDevice{}
			for _, d := range LastMADIScan().Devices {
				byPort[d.PortName] = append(byPort[d.PortName], d)
			}
			// Keyed by what is on the port as well as the port, so a converter
			// that turns up later gets a poller that knows about it.
			want := map[string][]MADIDevice{}
			for port, devs := range byPort {
				sort.Slice(devs, func(i, j int) bool { return devs[i].UnitKey() < devs[j].UnitKey() })
				key := port
				for _, d := range devs {
					key += " " + d.UnitKey()
				}
				want[key] = devs
			}
			mu.Lock()
			for key, stop := range running {
				if _, ok := want[key]; !ok {
					close(stop)
					delete(running, key)
				}
			}
			for key, devs := range want {
				if _, ok := running[key]; ok {
					continue
				}
				stop := make(chan struct{})
				running[key] = stop
				go func(devs []MADIDevice, stop chan struct{}, key string) {
					pollMADIPort(devs, every, stop)
					// The poll returned, so the port is gone or the devices
					// stopped answering. Drop the readings rather than leave
					// the last ones to be drawn as live, and clear the slot
					// so the next pass starts a fresh poller.
					madiLevelMu.Lock()
					for _, d := range devs {
						delete(madiLevels, d.UnitKey())
					}
					madiLevelMu.Unlock()
					mu.Lock()
					if running[key] == stop {
						delete(running, key)
					}
					mu.Unlock()
				}(devs, stop, key)
			}
			mu.Unlock()
			time.Sleep(5 * time.Second)
		}
	}()
}

// MADIChannelBlock is which eight MADI channels a unit occupies.
//
// This is read out of the manual rather than inferred. Chapter 19.1: "The
// lower nibble refers to the device ID (0..7), the higher nibble refers to
// the bank number (0..7)", so the SysEx address byte carries both and the
// device nibble is zero based. Chapter 9.5 numbers the front panel's ID from
// 1 and lists the blocks - ID 1: channels 1-8, ID 4: 25-32, ID 7: 49-56 -
// and chapter 12.3 states the rule behind the list: "only one block of eight
// channels is replaced, according to the ADI-8 QS ID".
//
// So a unit answering at SysEx device 4 is panel ID 5 and occupies channels
// 33-40. On the live rig that is the unit at 0x41/4, and 33/34 is where the
// desk shows its signal arriving - which is a check of the arithmetic, not
// the source of it.
//
// The Micstasy (11.4) and DMC-842 (10.2) manuals give the same list. The other
// converters fill the stream rather than taking a block of it.
func MADIChannelBlock(modelID, deviceID int) (first, last int, ok bool) {
	switch modelID {
	case 0x41, converters.ModelMicstasy, converters.ModelDMC842:
	default:
		return 0, 0, false
	}
	id := deviceID & 0x0F // the low nibble; the high nibble is the bank
	if id > 7 {
		return 0, 0, false
	}
	return id*8 + 1, id*8 + 8, true
}

// MADIPanelID is the ID as the unit's own front panel shows it, which is one
// more than the nibble on the wire. Worth having separately: telling someone
// to check for ID 4 when the panel reads 5 sends them looking for a fault
// that is not there.
func MADIPanelID(deviceID int) int { return (deviceID & 0x0F) + 1 }

// MADIBank is the bank the address byte names.
func MADIBank(deviceID int) int { return (deviceID >> 4) & 0x0F }
