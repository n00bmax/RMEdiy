package signalrgb

import (
	"fmt"
	"image/color"
	"image/png"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/n00bmax/RMEdiy/internal/config"
	"github.com/n00bmax/RMEdiy/internal/hub"
)

// configured is a server where reading needs a login, with this API key.
func configured(t *testing.T, key string) {
	before := config.Current()
	t.Cleanup(func() { config.Set(before) })
	next := before
	next.Auth = config.AuthConfig{Mode: config.AuthModeAPIKey, RequireAuthForReads: true}
	next.ADI.Rmediator.APIKey, next.ADI.Rmediator.Port = key, "4444"
	config.Set(next)
}

// An effect comes without a login, and from an address any effect has.
func TestTheLevelsNeedThePass(t *testing.T) {
	configured(t, "a-key")
	was, mayRead := readMeters, hub.Default.MayRead
	t.Cleanup(func() { readMeters, hub.Default.MayRead = was, mayRead })
	readMeters = func() map[string]float32 {
		return map[string]float32{"out/10": -12.34, "out/2": 1.5, "in/0": -300, "madi/65/4/ad/0": -20}
	}
	hub.Default.MayRead = func(r *http.Request) bool { return r.Header.Get("Origin") == "" }
	ask := func(pass string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(http.MethodGet, "/api/signalrgb/levels.png?pass="+pass, nil)
		r.Header.Set("Origin", "https://signalrgbmarketplace.pages.dev")
		w := httptest.NewRecorder()
		APILevels(w, r, nil)
		return w
	}
	for _, wrong := range []string{"", "a-key", "0000"} {
		if w := ask(wrong); w.Code != http.StatusForbidden && w.Code != http.StatusUnauthorized || w.Header().Get("Access-Control-Allow-Origin") != "" {
			t.Errorf("pass %q answered %d", wrong, w.Code)
		}
	}
	w := ask(levelsPass())
	if w.Code != http.StatusOK || w.Header().Get("Access-Control-Allow-Origin") != "*" {
		t.Fatalf("the pass was answered with %d", w.Code)
	}
	img, err := png.Decode(w.Body)
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for x := 0; x < img.Bounds().Dx(); x += 2 {
		id, level := color.NRGBAModel.Convert(img.At(x, 0)).(color.NRGBA), color.NRGBAModel.Convert(img.At(x+1, 0)).(color.NRGBA)
		got = append(got, fmt.Sprintf("%d/%d %.2f", id.R, id.G, (float64(level.R)*256+float64(level.G))/100-200))
	}
	if all := strings.Join(got, ", "); all != "1/2 1.50, 1/10 -12.34, 2/0 -200.00" {
		t.Errorf("the picture says %s", all)
	}
}

func TestTheEffectIsInstalledWithItsPass(t *testing.T) {
	configured(t, "a-key")
	data, err := pluginFile(ourEffect)
	if err != nil {
		t.Fatal(err)
	}
	text := string(data)
	if !strings.Contains(text, `const PASS = "`+levelsPass()+`"`) || !strings.Contains(text, `default="4444"`) || strings.Contains(text, "a-key") {
		t.Error("the pass or the port is not in the installed effect, or the key is")
	}
	configured(t, "")
	if levelsPass() != "" {
		t.Error("a pass without a key could be guessed")
	}
	// SignalRGB reads the settings from the top of the file, and makes the variables itself.
	if !strings.HasPrefix(text, "<head>") {
		t.Error("the effect does not begin with its head, and SignalRGB would not load it")
	}
	for _, name := range []string{"rmediy_host", "rmediy_port", "bus", "floor_db", "mode", "smoothing", "saturation"} {
		if strings.Contains(text, "\n    let "+name+" ") || strings.Contains(text, "\n    const "+name+" ") {
			t.Errorf("%s is declared twice", name)
		}
	}
}
