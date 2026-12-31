package measure

import (
	"math"
	"slices"
	"strconv"
	"strings"
	"sync/atomic"
)

// Loudness and true peak after ITU-R BS.1770, and how the two sides of a pair
// belong together. Both are measured for a cell: one channel, or a pair written
// as "pb/62,pb/63".

type biquad struct{ B0, B1, B2, A1, A2, z1, z2 float64 }

func (f *biquad) next(x float64) float64 {
	y := f.B0*x + f.z1
	f.z1 = f.B1*x - f.A1*y + f.z2
	f.z2 = f.B2*x - f.A2*y
	return y
}

// KWeighting is the standard's two filters: a shelf for what the head does to
// the treble, and a low cut. The standard lists them for 48 kHz only; these are
// the analogue filters behind that list, set for any rate.
func KWeighting(rate int) [2]biquad {
	k, q := math.Tan(math.Pi*1681.974450955533/float64(rate)), 0.7071752369554196
	vh := math.Pow(10, 3.999843853973347/20)
	vb := math.Pow(vh, 0.4996667741545416)
	a := 1 + k/q + k*k
	shelf := biquad{B0: (vh + vb*k/q + k*k) / a, B1: 2 * (k*k - vh) / a, B2: (vh - vb*k/q + k*k) / a,
		A1: 2 * (k*k - 1) / a, A2: (1 - k/q + k*k) / a}
	k, q = math.Tan(math.Pi*38.13547087602444/float64(rate)), 0.5003270373238773
	a = 1 + k/q + k*k
	return [2]biquad{shelf, {B0: 1, B1: -2, B2: 1, A1: 2 * (k*k - 1) / a, A2: (1 - k/q + k*k) / a}}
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

type TruePeak struct {
	recent [12]float64
	at     int
	Max    float64
}

func (t *TruePeak) Add(v float64) {
	t.recent[t.at] = v
	t.at = (t.at + 1) % len(t.recent)
	t.Max = max(t.Max, math.Abs(v))
	for p := range truePeakTaps {
		sum := 0.0
		for k, c := range truePeakTaps[p] {
			sum += c * t.recent[(t.at+k)%len(t.recent)]
		}
		t.Max = max(t.Max, math.Abs(sum))
	}
}

// LoudReading has the last tenths of a second that ended: their loudness and
// their highest true peak. The page makes the longer figures from it, because it
// knows when somebody started them. Each tenth is sent several times, so a frame
// that a page misses costs nothing. N counts them, so one that is missing is
// noticed. Within one Run they follow each other without a break. Lost says that
// the run began because audio was lost, and not after a pause. Tail is the highest true
// peak of the run before that no frame has carried: its last tenth was never finished.
type LoudReading struct {
	Run    int64     `json:"run"`
	Lost   bool      `json:"lost,omitempty"`
	N      int       `json:"n"`
	Blocks []float64 `json:"b"`
	Peaks  []float64 `json:"p"`
	Tail   []float64 `json:"tail,omitempty"` // one figure, or none
}

const loudRepeat = 5 // tenths of a second in each frame

var loudRuns atomic.Int64

// end says what lies between the last samples, when silence follows them.
func (t *TruePeak) end() {
	for range t.recent {
		t.Add(0)
	}
}

type LoudBank struct {
	channels []int
	filters  [][2]biquad
	Peaks    []TruePeak
	sum      float64
	frames   int
	block    int     // frames in a tenth of a second
	unread   float64 // the highest true peak of the tenths that ended since read
	now      LoudReading
}

func NewLoudBank(channels []int, rate int) *LoudBank {
	b := &LoudBank{channels: channels, filters: make([][2]biquad, len(channels)), Peaks: make([]TruePeak, len(channels)), block: rate / 10}
	for i := range b.filters {
		b.filters[i] = KWeighting(rate)
	}
	b.Broken(false)
	return b
}

// Broken starts a new run: what comes next does not follow what came before.
func (b *LoudBank) Broken(lost bool) {
	top := b.unread
	for i := range b.Peaks {
		if !lost {
			b.Peaks[i].end()
		}
		top = max(top, b.Peaks[i].Max)
	}
	tail := []float64(nil)
	if top > 0 {
		tail = []float64{peakDB(top)}
	}
	if b.now.N == 0 && len(b.now.Tail) > 0 { // another break, before anything was finished
		tail = []float64{slices.Max(append(tail, b.now.Tail...))}
	}
	b.now, b.unread = LoudReading{Run: loudRuns.Add(1), Lost: lost, Tail: tail}, 0
	b.sum, b.frames = 0, 0
	for i := range b.filters {
		for s := range b.filters[i] {
			b.filters[i][s].z1, b.filters[i][s].z2 = 0, 0
		}
		b.Peaks[i] = TruePeak{}
	}
}

// TakeOver begins a measurement on a device that was running already. It keeps the tenth
// that ended last and the one now being filled: the sound it was chosen for is in them.
func (b *LoudBank) TakeOver() {
	b.now = LoudReading{Run: loudRuns.Add(1), N: min(b.now.N, 1), Blocks: slices.Clone(lastOf(1, b.now.Blocks)), Peaks: slices.Clone(lastOf(1, b.now.Peaks))}
	b.unread = 0
}

// add takes one frame, which holds a sample for every channel of the device.
func (b *LoudBank) Add(frame []float32) {
	for i, c := range b.channels {
		v := Sample(frame[c])
		b.Peaks[i].Add(v)
		v = b.filters[i][1].next(b.filters[i][0].next(v))
		b.sum += v * v
	}
	if b.frames++; b.frames < b.block {
		return
	}
	db, peak := Silence, 0.0
	if mean := b.sum / float64(b.frames); mean > 0 {
		db = math.Max(db, -0.691+10*math.Log10(mean))
	}
	for i := range b.Peaks {
		peak = max(peak, b.Peaks[i].Max)
		b.Peaks[i].Max = 0
	}
	b.unread = max(b.unread, peak)
	b.now.N++
	// Fine enough that rounding does not decide on which side of a gate it is.
	b.now.Blocks = lastOf(loudRepeat, append(b.now.Blocks, math.Round(1e4*db)/1e4))
	b.now.Peaks = lastOf(loudRepeat, append(b.now.Peaks, peakDB(peak)))
	b.sum, b.frames = 0, 0
}

func peakDB(peak float64) float64 {
	return math.Round(100*math.Max(Silence, 20*math.Log10(peak))) / 100
}

func lastOf(n int, list []float64) []float64 { return list[max(0, len(list)-n):] }

func (b *LoudBank) Read() LoudReading {
	r := b.now
	b.unread = 0
	r.Blocks, r.Peaks = append([]float64{}, r.Blocks...), append([]float64{}, r.Peaks...)
	return r
}

const phasePoints = 160 // drawn from each frame, of about 2400 samples

// SidesReading is a pair since the last frame: the mean of left times left, right
// times right and left times right. The correlation follows from it.
type SidesReading struct {
	LL float64 `json:"ll"`
	RR float64 `json:"rr"`
	LR float64 `json:"lr"`
}

// PhaseReading adds samples to draw, left and right in turn, in ten thousandths
// of full scale.
type PhaseReading struct {
	SidesReading
	Points []int `json:"p"`
}

type PhaseBank struct {
	Left, Right, Step int // step 0 keeps no samples to draw
	ll, rr, lr        float64
	frames, pick      int
	random            uint32
	points            []int
}

func NewPhaseBank(channels []int, rate int) *PhaseBank {
	return &PhaseBank{Left: channels[0], Right: channels[1], Step: max(1, rate/20/phasePoints), random: 1}
}

func (b *PhaseBank) Add(frame []float32) {
	l, r := Sample(frame[b.Left]), Sample(frame[b.Right])
	b.ll += l * l
	b.rr += r * r
	b.lr += l * r
	if b.Step > 0 {
		// One sample out of each step, at a place that changes. Always the same
		// place would miss a tone that is in time with it.
		at := b.frames % b.Step
		if at == 0 {
			b.random ^= b.random << 13
			b.random ^= b.random >> 17
			b.random ^= b.random << 5
			b.pick = int(b.random % uint32(b.Step))
		}
		if at == b.pick && len(b.points) < 4*phasePoints {
			b.points = append(b.points, int(math.Round(l*1e4)), int(math.Round(r*1e4)))
		}
	}
	b.frames++
}

func (b *PhaseBank) Read() PhaseReading {
	n := float64(max(b.frames, 1))
	r := PhaseReading{SidesReading: SidesReading{b.ll / n, b.rr / n, b.lr / n}, Points: append([]int{}, b.points...)}
	b.ll, b.rr, b.lr, b.frames, b.points = 0, 0, 0, 0, b.points[:0]
	return r
}

// Sample leaves out what is not a number, and nonsense.
func Sample(v float32) float64 {
	if s := float64(v); math.Abs(s) < 1e6 {
		return s
	}
	return 0
}

// CellChannels finds a cell among a device's channels. Two outputs measured on the
// same channel are no pair: it would be compared with itself.
func CellChannels(cell string, keys []string) []int {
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

// CellsHere keeps a bank for every cell that is wanted and on this device.
func CellsHere[T any](had map[string]T, wanted, keys []string, size int, make1 func([]int) T) map[string]T {
	out := map[string]T{}
	for _, cell := range wanted {
		channels := CellChannels(cell, keys)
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
func IsCell(cell string) bool {
	keys := strings.Split(cell, ",")
	for _, key := range keys {
		side, n, _ := strings.Cut(key, "/")
		if _, err := strconv.Atoi(n); err != nil || (side != "in" && side != "pb" && side != "out") {
			return false
		}
	}
	return len(keys) <= 2
}
