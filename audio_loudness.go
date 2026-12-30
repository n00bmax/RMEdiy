package main

import (
	"math"
	"slices"
	"strconv"
	"strings"
)

// Loudness and true peak after ITU-R BS.1770, and how the two sides of a pair
// belong together. Both are measured for a cell: one channel, or a pair written
// as "pb/62,pb/63".

type biquad struct{ b0, b1, b2, a1, a2, z1, z2 float64 }

func (f *biquad) next(x float64) float64 {
	y := f.b0*x + f.z1
	f.z1 = f.b1*x - f.a1*y + f.z2
	f.z2 = f.b2*x - f.a2*y
	return y
}

// kWeighting is the standard's two filters: a shelf for what the head does to
// the treble, and a low cut. The standard lists them for 48 kHz only; these are
// the analogue filters behind that list, set for any rate.
func kWeighting(rate int) [2]biquad {
	k, q := math.Tan(math.Pi*1681.974450955533/float64(rate)), 0.7071752369554196
	vh := math.Pow(10, 3.999843853973347/20)
	vb := math.Pow(vh, 0.4996667741545416)
	a := 1 + k/q + k*k
	shelf := biquad{b0: (vh + vb*k/q + k*k) / a, b1: 2 * (k*k - vh) / a, b2: (vh - vb*k/q + k*k) / a,
		a1: 2 * (k*k - 1) / a, a2: (1 - k/q + k*k) / a}
	k, q = math.Tan(math.Pi*38.13547087602444/float64(rate)), 0.5003270373238773
	a = 1 + k/q + k*k
	return [2]biquad{shelf, {b0: 1, b1: -2, b2: 1, a1: 2 * (k*k - 1) / a, a2: (1 - k/q + k*k) / a}}
}

// truePeakTaps estimates the signal at three points between two samples. The
// fourth point of each step is the sample itself.
var truePeakTaps = func() (taps [3][12]float64) {
	for p := range taps {
		sum := 0.0
		for k := range taps[p] {
			x := float64(k) - 6 + float64(p+1)/4
			taps[p][k] = math.Sin(math.Pi*x) / (math.Pi * x) * math.Pow(math.Cos(math.Pi*x/13), 2)
			sum += taps[p][k]
		}
		for k := range taps[p] {
			taps[p][k] /= sum
		}
	}
	return taps
}()

type truePeak struct {
	recent [12]float64
	at     int
	max    float64
}

func (t *truePeak) add(v float64) {
	t.recent[t.at] = v
	t.at = (t.at + 1) % len(t.recent)
	t.max = max(t.max, math.Abs(v))
	for p := range truePeakTaps {
		sum := 0.0
		for k, c := range truePeakTaps[p] {
			sum += c * t.recent[(t.at+k)%len(t.recent)]
		}
		t.max = max(t.max, math.Abs(sum))
	}
}

// loudReading is what a cell did since the last frame: the loudness of each
// tenth of a second that ended, and the highest true peak. The page makes the
// longer figures from it, because it knows when somebody started them.
type loudReading struct {
	Blocks []float64 `json:"b"`
	Peak   float64   `json:"tp"`
}

type loudBank struct {
	channels []int
	filters  [][2]biquad
	peaks    []truePeak
	sum      float64
	frames   int
	block    int // frames in a tenth of a second
	blocks   []float64
}

func newLoudBank(channels []int, rate int) *loudBank {
	b := &loudBank{channels: channels, filters: make([][2]biquad, len(channels)), peaks: make([]truePeak, len(channels)), block: rate / 10}
	for i := range b.filters {
		b.filters[i] = kWeighting(rate)
	}
	return b
}

// add takes one frame, which holds a sample for every channel of the device.
func (b *loudBank) add(frame []float32) {
	for i, c := range b.channels {
		v := soundSample(frame[c])
		b.peaks[i].add(v)
		v = b.filters[i][1].next(b.filters[i][0].next(v))
		b.sum += v * v
	}
	if b.frames++; b.frames < b.block {
		return
	}
	db := audioSilence
	if mean := b.sum / float64(b.frames); mean > 0 {
		db = math.Max(db, -0.691+10*math.Log10(mean))
	}
	b.blocks = append(b.blocks, math.Round(100*db)/100)
	b.sum, b.frames = 0, 0
}

func (b *loudBank) read() loudReading {
	peak := 0.0
	for i := range b.peaks {
		peak = max(peak, b.peaks[i].max)
		b.peaks[i].max = 0
	}
	r := loudReading{Blocks: append([]float64{}, b.blocks...), Peak: audioSilence}
	if peak > 0 {
		r.Peak = math.Round(100*math.Max(audioSilence, 20*math.Log10(peak))) / 100
	}
	b.blocks = b.blocks[:0]
	return r
}

// louder says which of two devices with the same channels is the one playing.
func (r loudReading) louder(than loudReading) bool {
	return r.Peak > than.Peak || (r.Peak == than.Peak && len(r.Blocks) > len(than.Blocks))
}

const phasePoints = 160 // drawn from each frame, of about 2400 samples

// sidesReading is a pair since the last frame: the mean of left times left, right
// times right and left times right. The correlation follows from it.
type sidesReading struct {
	LL float64 `json:"ll"`
	RR float64 `json:"rr"`
	LR float64 `json:"lr"`
}

// phaseReading adds samples to draw, left and right in turn, in ten thousandths
// of full scale.
type phaseReading struct {
	sidesReading
	Points []int `json:"p"`
}

func (r sidesReading) louder(than sidesReading) bool { return r.LL+r.RR > than.LL+than.RR }

type phaseBank struct {
	left, right, step int // step 0 keeps no samples to draw
	ll, rr, lr        float64
	frames            int
	points            []int
}

func newPhaseBank(channels []int, rate int) *phaseBank {
	return &phaseBank{left: channels[0], right: channels[1], step: max(1, rate/20/phasePoints)}
}

func (b *phaseBank) add(frame []float32) {
	l, r := soundSample(frame[b.left]), soundSample(frame[b.right])
	b.ll += l * l
	b.rr += r * r
	b.lr += l * r
	if b.step > 0 && b.frames%b.step == 0 && len(b.points) < 4*phasePoints {
		b.points = append(b.points, int(math.Round(l*1e4)), int(math.Round(r*1e4)))
	}
	b.frames++
}

func (b *phaseBank) read() phaseReading {
	n := float64(max(b.frames, 1))
	r := phaseReading{sidesReading: sidesReading{b.ll / n, b.rr / n, b.lr / n}, Points: append([]int{}, b.points...)}
	b.ll, b.rr, b.lr, b.frames, b.points = 0, 0, 0, 0, b.points[:0]
	return r
}

// soundSample leaves out what is not a number, and nonsense.
func soundSample(v float32) float64 {
	if s := float64(v); math.Abs(s) < 1e6 {
		return s
	}
	return 0
}

// cellChannels finds a cell among a device's channels. Two outputs measured on the
// same channel are no pair: it would be compared with itself.
func cellChannels(cell string, keys []string) []int {
	var out []int
	for _, key := range strings.Split(cell, ",") {
		at := -1
		for c, k := range keys {
			if k != "" && k == key {
				at = c
			}
		}
		if at < 0 || slices.Contains(out, at) {
			return nil
		}
		out = append(out, at)
	}
	return out
}

// cellsHere keeps a bank for every cell that is wanted and on this device.
func cellsHere[T any](had map[string]T, wanted, keys []string, size int, make1 func([]int) T) map[string]T {
	out := map[string]T{}
	for _, cell := range wanted {
		channels := cellChannels(cell, keys)
		if len(channels) == 0 || len(channels) > 2 || len(channels) < size {
			continue
		}
		bank, ok := had[cell]
		if !ok {
			bank = make1(channels)
		}
		out[cell] = bank
	}
	return out
}

// audioCell says whether a page asked for something that can be a cell.
func audioCell(cell string) bool {
	keys := strings.Split(cell, ",")
	for _, key := range keys {
		side, n, _ := strings.Cut(key, "/")
		if _, err := strconv.Atoi(n); err != nil || (side != "in" && side != "pb" && side != "out") {
			return false
		}
	}
	return len(keys) <= 2
}
