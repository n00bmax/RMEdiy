package signalrgb

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/julienschmidt/httprouter"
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
	router := httprouter.New()
	router.GET("/levels", APILevels)
	srv := httptest.NewServer(router)
	t.Cleanup(srv.Close)
	// The address a page inside the effect has.
	ask := func(pass string) (*websocket.Conn, int) {
		conn, res, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(srv.URL, "http")+"/levels?pass="+pass, http.Header{"Origin": {"null"}})
		if res == nil {
			t.Fatal(err)
		}
		return conn, res.StatusCode
	}
	for _, wrong := range []string{"", "a-key", "0000"} {
		if conn, code := ask(wrong); conn != nil || code != http.StatusForbidden && code != http.StatusUnauthorized {
			t.Errorf("pass %q answered %d", wrong, code)
		}
	}
	conn, code := ask(levelsPass())
	if conn == nil {
		t.Fatalf("the pass was answered with %d", code)
	}
	defer conn.Close()
	// The second one is the sign of life: nothing has changed.
	for range 2 {
		_ = conn.SetReadDeadline(time.Now().Add(5 * time.Second))
		_, data, err := conn.ReadMessage()
		if err != nil || string(data) != `{"in/0":-200,"out/10":-12.3,"out/2":1.5}` {
			t.Fatalf("the levels are %s (%v)", data, err)
		}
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
