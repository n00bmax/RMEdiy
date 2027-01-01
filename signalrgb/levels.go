package signalrgb

import (
	"bytes"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"strings"
	"time"

	"github.com/gorilla/websocket"
	"github.com/julienschmidt/httprouter"
	"github.com/n00bmax/RMEdiy/internal/auth"
	"github.com/n00bmax/RMEdiy/internal/config"
	"github.com/n00bmax/RMEdiy/internal/httpjson"
	"github.com/n00bmax/RMEdiy/internal/hub"
	"github.com/n00bmax/RMEdiy/internal/totalmix"
)

// levelsPass lets our lighting effect read the levels where reading needs a login. An
// effect cannot log in, and every effect has the address of SignalRGB's own website. The pass is made from the API key, which cannot be worked
// out from it, and it opens the levels only. Without a key there is none.
func levelsPass() string {
	key := config.Current().ADI.Rmediator.APIKey
	if key == "" {
		return ""
	}
	sum := hmac.New(sha256.New, []byte(key))
	sum.Write([]byte("rmediy: levels for the lighting effect"))
	return hex.EncodeToString(sum.Sum(nil))[:40]
}

const (
	levelsEvery = 50 * time.Millisecond // as often as TotalMix sends them
	levelsAlive = time.Second           // sent also when nothing changed, as a sign of life
)

// The pass is checked before, because an effect has no address of its own to go by.
var levelsUpgrader = websocket.Upgrader{CheckOrigin: func(*http.Request) bool { return true }}

// levelsFrame is the levels of TotalMix's three rows in tenths of a dB.
func levelsFrame(meters map[string]float32) []byte {
	out := make(map[string]float64, len(meters))
	for key, db := range meters {
		if row, _, _ := strings.Cut(key, "/"); row == "out" || row == "in" || row == "pb" {
			out[key] = math.Round(min(max(float64(db), -200), 100)*10) / 10
		}
	}
	data, _ := json.Marshal(out)
	return data
}

// APILevels is the websocket our effect listens on: the levels and nothing else.
func APILevels(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	want := levelsPass()
	if want == "" || !hmac.Equal([]byte(r.URL.Query().Get("pass")), []byte(want)) {
		if !auth.RequireRead(w, r) {
			return
		}
		if hub.Default.MayRead != nil && !hub.Default.MayRead(r) {
			httpjson.Error(w, http.StatusForbidden, "install the effect again from RMEdiy's Setup page")
			return
		}
	}
	conn, err := levelsUpgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer conn.Close()
	conn.SetReadLimit(512)
	gone := make(chan struct{})
	go func() {
		defer close(gone)
		for {
			if _, _, err := conn.NextReader(); err != nil {
				return
			}
		}
	}()
	tick := time.NewTicker(levelsEvery)
	defer tick.Stop()
	var last []byte
	var at time.Time
	for {
		if data := levelsFrame(readMeters()); !bytes.Equal(data, last) || time.Since(at) >= levelsAlive {
			_ = conn.SetWriteDeadline(time.Now().Add(5 * time.Second))
			if conn.WriteMessage(websocket.TextMessage, data) != nil {
				return
			}
			last, at = data, time.Now()
		}
		select {
		case <-gone:
			return
		case <-tick.C:
		}
	}
}

// readMeters is TotalMix's levels, and another set in the tests.
var readMeters = func() map[string]float32 {
	if totalmix.Main == nil {
		return nil
	}
	return totalmix.Main.Meters()
}

// pluginFile is a file as it is installed: the effect gets its pass and the port.
func pluginFile(name string) ([]byte, error) {
	data, err := signalRGBPlugin.ReadFile(name)
	if err != nil {
		return nil, err
	}
	data = bytes.Replace(data, []byte(`const PASS = "";`), []byte(fmt.Sprintf(`const PASS = %q;`, levelsPass())), 1)
	if port := config.Current().ADI.Rmediator.Port; port != "" {
		data = bytes.Replace(data, []byte(`max="65535" default="3333"`), []byte(fmt.Sprintf(`max="65535" default="%s"`, port)), 1)
	}
	return data, nil
}
