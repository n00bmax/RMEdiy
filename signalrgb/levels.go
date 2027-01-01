package signalrgb

import (
	"bytes"
	"cmp"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"math"
	"net/http"
	"slices"
	"strconv"
	"strings"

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

// levelsPicture holds the levels as colours, two pixels a channel: its row and number,
// then its level in hundredths of a dB above -200. SignalRGB runs an effect as a page of
// an https website, and such a page may load nothing from this computer but pictures.
func levelsPicture(meters map[string]float32) *image.NRGBA {
	rows := map[string]uint8{"out": 1, "in": 2, "pb": 3}
	type channel struct {
		row, number uint8
		level       uint16
	}
	var all []channel
	for key, db := range meters {
		name, rest, _ := strings.Cut(key, "/")
		number, err := strconv.Atoi(rest)
		if rows[name] == 0 || err != nil || number < 0 || number > 255 {
			continue
		}
		all = append(all, channel{rows[name], uint8(number), uint16(math.Round((min(max(float64(db), -200), 100) + 200) * 100))})
	}
	slices.SortFunc(all, func(a, b channel) int {
		return cmp.Or(cmp.Compare(a.row, b.row), cmp.Compare(a.number, b.number))
	})
	img := image.NewNRGBA(image.Rect(0, 0, max(2*len(all), 1), 1))
	img.SetNRGBA(0, 0, color.NRGBA{A: 255})
	for i, c := range all {
		img.SetNRGBA(2*i, 0, color.NRGBA{c.row, c.number, 0, 255})
		img.SetNRGBA(2*i+1, 0, color.NRGBA{uint8(c.level >> 8), uint8(c.level), 0, 255})
	}
	return img
}

// APILevels is the picture the effect reads.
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
	// Without this header the effect could show the picture but not read it.
	w.Header().Set("Access-Control-Allow-Origin", "*")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "image/png")
	_ = png.Encode(w, levelsPicture(readMeters()))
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
