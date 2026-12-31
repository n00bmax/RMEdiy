package totalmix

import (
	"math"
	"testing"
	"time"

	"github.com/n00bmax/RMEdiy/internal/config"
	"github.com/n00bmax/RMEdiy/internal/measure"
	"github.com/n00bmax/RMEdiy/internal/tmremote"
)

func TestMeasurementAuditSources(t *testing.T) {
	s := New(config.TotalMixConfig{Mode: config.TotalMixModeGlobal, Enabled: true})
	s.online, s.device = true, "Desk"
	s.applyOSC("/level/out/0", []interface{}{float32(-24)})
	s.rms.device, s.rms.at, s.rms.post = "Desk", time.Now(), true
	s.rms.hold.short = true
	s.rms.rows[2] = []tmremote.Reading{{RMS: -30, Peak: -20}}
	s.noteRemoteLevelsLocked(s.rms.at)
	s.peaksSince()
	s.applyOSC("/level/out/0", []interface{}{float32(-2)})
	t.Logf("Remote -20, OSC -2, current %v, history %v", s.Meters(), s.peaksSince())
	b := measure.NewLoudBank([]int{0}, 48000)
	for i := range 2400 {
		v := float32(0)
		if i == 1200 {
			v = 1
		}
		b.Add([]float32{v})
	}
	t.Logf("50 ms before break, internal amplitude %.2f, published %v", b.Peaks[0].Max, b.Read().Peaks)
	b.Broken(true)
	t.Logf("after break, internal amplitude %.2f, published %+v", b.Peaks[0].Max, b.Read())
}

func TestMeasurementAuditHistory(t *testing.T) {
	// Compare an existing OSC reading followed by two changes in a single
	// publication interval. Check both history and current-snapshot semantics.
	s := New(config.TotalMixConfig{Mode: config.TotalMixModeGlobal, Enabled: true})
	s.TestOnline(true)
	for _, v := range []float32{-30, 0, -18} {
		s.applyOSC("/level/out/0", []interface{}{v})
	}
	current, peak := s.Meters(), s.peaksSince()
	t.Logf("one flush, -30 / 0 / -18: current %v history %v", current, peak)
	if v, ok := peak["out/0"]; current["out/0"] != -18 || !ok || v != 0 {
		t.Error("bad meter state")
	}
	// Every frame (-1), then either offset of the old 10 Hz sampler.
	for _, offset := range []int{-1, 0, 1} {
		h := levelHistory{}
		for i := 0; i <= 20; i++ {
			v := []float32{-20, -40}[i%2]
			if offset < 0 || i%2 == offset {
				h.add(time.Unix(100, int64(i)*50000000), map[string][2]float32{"out/0": {v, v}}, func() map[string]float32 { return nil })
			}
		}
		if h.second == 100 {
			h.finish(101, nil)
		}
		t.Logf("history alternating -20/-40, phase %d (-1 means all): %.1f, equally timed mean %.2f dB", offset, float64(h.rows["out/0"].rms[100])/10, 10*math.Log10(.00505))
	}
}
