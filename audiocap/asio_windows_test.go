//go:build windows && amd64 && cgo && audiocapture

package audiocap

import (
	"fmt"
	"math"
	"os"
	"testing"
	"time"
)

func TestAMissingASIODriverIsAnError(t *testing.T) {
	if _, err := Open(Endpoint{Name: "No such driver", ASIO: []string{"Analog 1 (1)"}}); err == nil {
		t.Fatal("opened a driver that is not there")
	}
}

// Reads a real driver's inputs for three seconds and prints their peaks:
// RMEDIY_ASIO="ASIO MADIface USB" go test -tags audiocapture -v -run RealASIO ./audiocap
func TestRealASIOInputs(t *testing.T) {
	driver := os.Getenv("RMEDIY_ASIO")
	if driver == "" {
		t.Skip("RMEDIY_ASIO is not set")
	}
	e := Endpoint{Name: driver}
	for i := 1; i <= 12; i++ {
		e.ASIO = append(e.ASIO, fmt.Sprintf("Analog %d (1)", i))
	}
	for i := 1; i <= 64; i++ {
		e.ASIO = append(e.ASIO, fmt.Sprintf("MADI %d (1)", i))
	}
	for round := 0; round < 2; round++ { // opening it again has to work too
		began := time.Now()
		s, err := Open(e)
		if err != nil {
			t.Fatal(err)
		}
		t.Logf("open after %v: %d channels at %d Hz", time.Since(began), s.Channels, s.Rate)
		peaks, frames, gaps := make([]float64, s.Channels), 0, 0
		for end := time.Now().Add(3 * time.Second); time.Now().Before(end); time.Sleep(10 * time.Millisecond) {
			err := s.Read(func(samples []float32, n int, gap bool) {
				frames += n
				if gap {
					gaps++
				}
				for i, v := range samples {
					peaks[i%s.Channels] = max(peaks[i%s.Channels], math.Abs(float64(v)))
				}
			})
			if err != nil {
				t.Fatal(err)
			}
		}
		began = time.Now()
		s.Close()
		t.Logf("%d frames, %d gaps, closed after %v", frames, gaps, time.Since(began))
		if frames < s.Rate*2 {
			t.Errorf("only %d frames in three seconds", frames)
		}
		for i, p := range peaks {
			if p > 0 {
				t.Logf("%s %.1f dBFS", e.ASIO[i], 20*math.Log10(p))
			}
		}
	}
}
