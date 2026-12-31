package term

import (
	"strings"
	"testing"
	"time"
)

// Exercise frame freshness separately from the freshness of one cell.
// This uses the existing simulation screen and never opens a socket.
func TestAnalyserAudit(t *testing.T) {
	now := time.Unix(1000, 0)
	s := newScreen(t, 100, 30)
	v := example(now)
	v.page = 1
	f := v.feed
	f.take([]byte(`{"type":"audio","data":{"loud":{"pb/0,pb/1":{"run":1,"n":0}}}}`), now)
	f.take([]byte(`{"type":"audio","data":{"loud":{"pb/0,pb/1":{"run":1,"n":4,"b":[-23,-23,-23,-23],"p":[-6,-6,-6,-6]}},"sides":{"pb/0,pb/1":{"ll":0.01,"rr":0.01,"lr":0.005}}}}`), now)
	for i := 0; i <= 40; i++ {
		at := now.Add(time.Duration(i) * 50 * time.Millisecond)
		if i > 0 {
			f.take([]byte(`{"type":"audio","data":{"bands":{"pb/0":[-45,-40,-60]}}}`), at)
		}
		v.draw(s, at)
		if i == 0 || i == 40 {
			s.Show()
			for _, line := range strings.Split(picture(s), "\n") {
				if strings.Contains(line, "Momentary") {
					t.Logf("after %d ms: %s", 50*i, line)
				}
			}
		}
	}
	// A single channel at index 12 and band zero, then index 1 and band 20.
	for _, key := range []string{"pb/12", "pb/1"} {
		c := cell{keys: []string{key}}
		f.audio.Bands = make([]float64, 31)
		values := make([]float64, 31)
		for i := range values {
			values[i] = -60
		}
		if key == "pb/12" {
			values[0] = 0
		}
		f.frame.Bands = map[string][]float64{key: values}
		v.spectrum(s, area{0, 0, 100, 12}, c, true, now, .25)
		t.Logf("after %s, held dB under pb/120: %g", key, v.peaks["pb/120"].db)
	}
}
