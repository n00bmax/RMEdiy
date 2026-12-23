package main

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
	"sync"
	"time"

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
	AD    []float64 `json:"ad"`
	DA    []float64 `json:"da"`
	RawAD []int     `json:"raw_ad"`
	RawDA []int     `json:"raw_da"`
	At    time.Time `json:"at"`
}

var (
	madiLevelMu sync.RWMutex
	madiLevels  = map[string]MADILevels{}
)

// MADILevelsFor returns the last reading for a device, if there is one.
func MADILevelsFor(modelID, deviceID int) (MADILevels, bool) {
	madiLevelMu.RLock()
	defer madiLevelMu.RUnlock()
	l, ok := madiLevels[fmt.Sprintf("%d/%d", modelID, deviceID)]
	return l, ok
}

// madiLevelDB turns a level byte into dBFS.
//
// The byte is 7 bit, as every SysEx data byte must be, and the unit reports 2
// with no signal at all - so 2 is the floor rather than 0, and anything at or
// below it is silence. The top of the scale is full scale, because the front
// panel's OVR lamp lights 0.2 dB below it and the same data drives both.
//
// What is NOT measured is the curve between the two. It is read as linear in
// dB across the usable range, which is what a 7-LED ladder implies and what
// makes the numbers agree with the front panel; if a reading ever contradicts
// the panel, this is the function that is wrong, and the raw byte is kept in
// the reading so that can be checked without re-running anything.
const (
	madiLevelFloorByte = 2
	madiLevelFloorDB   = -60.0
)

func madiLevelDB(b int) float64 {
	if b <= madiLevelFloorByte {
		return madiLevelFloorDB
	}
	if b > 127 {
		b = 127
	}
	span := float64(127 - madiLevelFloorByte)
	return madiLevelFloorDB * (1 - float64(b-madiLevelFloorByte)/span)
}

// parseMADILevels pulls the channel bytes out of a 31h reply. The driver may
// or may not include the F0 framing byte, the same ambiguity parseMADIReply
// handles, so both layouts are accepted.
func parseMADILevels(msg []byte) (model, device int, ad, da []int, ok bool) {
	if len(msg) > 0 && msg[0] == 0xF0 {
		msg = msg[1:]
	}
	if len(msg) < 7 || msg[0] != 0x00 || msg[1] != 0x20 || msg[2] != 0x0D {
		return 0, 0, nil, nil, false
	}
	if msg[5] != rmeLevelResponse {
		return 0, 0, nil, nil, false
	}
	payload := msg[6:]
	for len(payload) > 0 && payload[len(payload)-1] == 0xF7 {
		payload = payload[:len(payload)-1]
	}
	if len(payload) < 16 {
		return 0, 0, nil, nil, false
	}
	ad = make([]int, 8)
	da = make([]int, 8)
	for i := 0; i < 8; i++ {
		ad[i] = int(payload[i] & 0x7F)
		da[i] = int(payload[8+i] & 0x7F)
	}
	return int(msg[3]), int(msg[4]), ad, da, true
}

// pollMADILevels asks one device for its meters on a ticker until stop closes.
// It holds the port open for the life of the poll, because reopening it per
// request costs more than the request does.
func pollMADILevels(dev MADIDevice, every time.Duration, stop <-chan struct{}) {
	in, err := midi.InPort(dev.InPort)
	if err != nil {
		klog.Warningf("MADI levels: cannot open %s in: %v", dev.PortName, err)
		return
	}
	defer in.Close()
	out, err := midi.OutPort(dev.OutPort)
	if err != nil {
		klog.Warningf("MADI levels: cannot open %s out: %v", dev.PortName, err)
		return
	}
	defer out.Close()

	key := fmt.Sprintf("%d/%d", dev.ModelID, dev.DeviceID)
	listen, err := in.Listen(func(msg []byte, _ int32) {
		model, device, ad, da, ok := parseMADILevels(msg)
		if !ok || model != dev.ModelID || device != dev.DeviceID {
			return
		}
		reading := MADILevels{
			AD: make([]float64, 8), DA: make([]float64, 8),
			RawAD: ad, RawDA: da, At: time.Now(),
		}
		for i := range ad {
			reading.AD[i] = madiLevelDB(ad[i])
			reading.DA[i] = madiLevelDB(da[i])
		}
		madiLevelMu.Lock()
		madiLevels[key] = reading
		madiLevelMu.Unlock()
		hub.Invalidate(topicMeters)
	}, drivers.ListenConfig{SysEx: true, SysExBufferSize: 512})
	if err != nil {
		klog.Warningf("MADI levels: cannot listen on %s: %v", dev.PortName, err)
		return
	}
	defer listen()

	klog.Infof("MADI levels: polling %s (model %#x, device %d) every %v",
		dev.Model, dev.ModelID, dev.DeviceID, every)
	query := []byte{0xF0, 0x00, 0x20, 0x0D, byte(dev.ModelID), byte(dev.DeviceID),
		rmeLevelRequest, 0xF7}
	ticker := time.NewTicker(every)
	defer ticker.Stop()
	for {
		if err := out.Send(query); err != nil {
			klog.V(2).Infof("MADI levels: send failed on %s: %v", dev.PortName, err)
			return
		}
		select {
		case <-stop:
			return
		case <-ticker.C:
		}
	}
}

// addMADIMeters writes every polled converter's channels into a meter map,
// under keys of the form madi/<model>-<device>/ad/<n>. The prefix keeps them
// out of TotalMix's in/pb/out namespace, where a bare index would collide.
func addMADIMeters(into map[string]float32) {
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
	}
}

// StartMADILevelPolling keeps one poller running per device that supports the
// level request. It is reconciled rather than started once, because a rescan
// can find a converter that was not there at boot - and because a poller
// whose port has gone away returns, so something has to notice and start it
// again when the device comes back.
//
// Only models known to answer 11h are polled. A request to a model that does
// not understand it draws no reply and no error, which is indistinguishable
// from a dead cable, so a silent poller would be a permanent false negative
// rather than a harmless no-op.
var madiLevelModels = map[int]bool{
	0x41: true, // ADI-8 QS, manual ch. 19.2
}

func StartMADILevelPolling(every time.Duration) {
	if every <= 0 {
		every = 100 * time.Millisecond
	}
	running := map[string]chan struct{}{}
	var mu sync.Mutex

	go func() {
		for {
			scan := LastMADIScan()
			want := map[string]MADIDevice{}
			for _, d := range scan.Devices {
				if madiLevelModels[d.ModelID] {
					want[madiKey(d)] = d
				}
			}
			mu.Lock()
			for key, stop := range running {
				if _, ok := want[key]; !ok {
					close(stop)
					delete(running, key)
				}
			}
			for key, dev := range want {
				if _, ok := running[key]; ok {
					continue
				}
				stop := make(chan struct{})
				running[key] = stop
				go func(d MADIDevice, stop chan struct{}, key string) {
					pollMADILevels(d, every, stop)
					// The poll returned, so the port is gone or the device
					// stopped answering. Drop the reading rather than leave
					// the last one to be drawn as live, and clear the slot so
					// the next pass starts a fresh poller.
					madiLevelMu.Lock()
					delete(madiLevels, key)
					madiLevelMu.Unlock()
					mu.Lock()
					if running[key] == stop {
						delete(running, key)
					}
					mu.Unlock()
				}(dev, stop, key)
			}
			mu.Unlock()
			time.Sleep(5 * time.Second)
		}
	}()
}

// meterSnapshot is the one place a meter map is assembled: TotalMix's
// channels plus every polled converter's. The hub and the REST endpoint both
// read it, because they each built their own and only the hub's learned
// about the converters - so the websocket carried an ADI-8 QS input and
// GET /api/totalmix/meters did not, for the same device at the same moment.
func meterSnapshot(device *TotalMixService) map[string]float32 {
	var meters map[string]float32
	if device != nil {
		meters = device.Meters()
	}
	if meters == nil {
		meters = map[string]float32{}
	}
	addMADIMeters(meters)
	return meters
}
