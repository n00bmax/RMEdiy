package audio

import (
	"encoding/json"
	"os"
	"testing"
	"time"

	"github.com/n00bmax/RMEdiy/internal/measure"
)

// Measures MADI 1 and 2 of a real UFX+ through ASIO:
// RMEDIY_ASIO="Fireface UFX+ (1)" go test -tags audiocapture -v -run RealASIO ./internal/audio
func TestRealASIOMeasurement(t *testing.T) {
	device := os.Getenv("RMEDIY_ASIO")
	if device == "" {
		t.Skip("RMEDIY_ASIO is not set")
	}
	b, _ := asioBlock(device)
	a, err := openAudio(b, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	defer a.stream.Close()
	names := make([]string, b.count)
	names[30], names[31] = "in/30", "in/31"
	a.engine.Name(names)
	a.engine.Configure(measure.Cells{Bands: []string{"in/30"}, Loud: []string{"in/30,in/31"}, Phase: []string{"in/30,in/31"}})
	for end := time.Now().Add(3 * time.Second); time.Now().Before(end); time.Sleep(10 * time.Millisecond) {
		now := time.Now()
		if err := a.stream.Read(func(s []float32, n int, gap bool) { a.engine.Push(s, n, gap, now) }); err != nil {
			t.Fatal(err)
		}
	}
	got, _ := json.Marshal(a.engine.Read(time.Now()))
	t.Logf("%.1500s", got)
}
