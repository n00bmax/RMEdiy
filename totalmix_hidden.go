package main

import (
	"context"
	"fmt"
	"github.com/n00bmax/RMEdiy/internal/hub"
	"net/http"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/julienschmidt/httprouter"

	"github.com/n00bmax/RMEdiy/internal/httpjson"
	"github.com/n00bmax/RMEdiy/internal/tmremote"
)

// TotalMix leaves channels out of OSC, such as those hidden in its Channel
// Layout, and a hidden channel keeps its routing. Network Remote sends the whole
// matrix at the start of a session. This lists what is open in it and not in
// OSC. It is only shown: a channel somebody hid is not controlled from here.

// How old a reading may be before the list asks for another.
const remoteStateAge = 10 * time.Second

func (s *TotalMixService) keepRemoteState(device string, st tmremote.State) {
	s.mu.Lock()
	s.rms.state, s.rms.stateOf, s.rms.stateAt = st, device, time.Now()
	s.mu.Unlock()
	hub.Invalidate(hub.Status)
}

// TotalMix's own names for slots nobody named.
var plainSlot = regexp.MustCompile(`^((Mix|Layout|(EQ|Dynamics|Reverb|Echo|Room EQ) Preset) \d+|<Empty>)$`)

// slotNames is what the user called the snapshots, layouts and presets, "" for one
// without a name of its own. A kind with no such name is left out.
func (s *TotalMixService) slotNames() map[string][]string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := map[string][]string{}
	if s.device == "" || s.rms.stateOf != s.device {
		return out
	}
	for kind, names := range s.rms.state.Slots {
		own, any := make([]string, len(names)), false
		for i, name := range names {
			if !plainSlot.MatchString(name) {
				own[i], any = name, any || name != ""
			}
		}
		if any {
			out[kind] = own
		}
	}
	return out
}

// slotList says the names in one line, for a description: "2 Movie, 5 Night".
func (s *TotalMixService) slotList(kind string) string {
	var out []string
	for i, name := range s.slotNames()[kind] {
		if name != "" {
			out = append(out, fmt.Sprintf("%d %s", i+1, name))
		}
	}
	return strings.Join(out, ", ")
}

// slotNamed is a slot with its name, "2 (Movie)", or only the number.
func (s *TotalMixService) slotNamed(kind string, n int) string {
	if names := s.slotNames()[kind]; n >= 1 && n <= len(names) && names[n-1] != "" {
		return fmt.Sprintf("%d (%s)", n, names[n-1])
	}
	return fmt.Sprint(n)
}

type hiddenSend struct {
	Bus         string   `json:"bus"`
	Source      int      `json:"source"`
	Name        string   `json:"name"`
	Destination int      `json:"destination"`
	Output      string   `json:"output"`
	DB          float32  `json:"db"`
	Pan         float32  `json:"pan"`
	Volume      *float32 `json:"volume"` // of the output, null when that is closed
}

// hiddenSends compares the last reading with OSC. A source counts as hidden when
// OSC has no send of it at all.
func (s *TotalMixService) hiddenSends() ([]hiddenSend, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	if s.device == "" || s.rms.stateOf != s.device {
		return nil, fmt.Errorf("TotalMix has not sent its mixer state")
	}
	seen := map[[2]int]bool{}
	for _, send := range s.sends {
		seen[[2]int{map[string]int{"in": 0, "pb": 1}[send.Bus], send.Source}] = true
	}
	if len(seen) == 0 {
		return nil, fmt.Errorf("TotalMix has not sent its routing over OSC, so there is nothing to compare with")
	}
	st, buses, words := s.rms.state, [2]string{"in", "pb"}, [3]string{"Input", "Playback", "Output"}
	name := func(row, n int) string {
		if ch := s.channelNamed([3]string{"in", "pb", "out"}[row], n); ch != "" {
			return ch
		}
		if own := st.Names[row][n]; own != "" {
			return own
		}
		return fmt.Sprintf("%s %d", words[row], n+1)
	}
	out := []hiddenSend{}
	for _, send := range st.Sends {
		if seen[[2]int{send.Row, send.Source}] {
			continue
		}
		h := hiddenSend{Bus: buses[send.Row], Source: send.Source, Name: name(send.Row, send.Source),
			Destination: send.Destination, Output: name(2, send.Destination), DB: send.DB, Pan: send.Pan}
		if v, open := st.Volumes[send.Destination]; open {
			h.Volume = &v
		}
		out = append(out, h)
	}
	sort.Slice(out, func(i, j int) bool {
		a, b := out[i], out[j]
		if a.Bus != b.Bus {
			return a.Bus < b.Bus
		}
		if a.Source != b.Source {
			return a.Source < b.Source
		}
		return a.Destination < b.Destination
	})
	return out, nil
}

// channelNamed is a channel's name in the console. The caller holds the lock.
func (s *TotalMixService) channelNamed(bus string, index int) string {
	for _, ch := range s.channels {
		if ch.Key == fmt.Sprintf("%s/%d", bus, index) {
			return ch.Name
		}
	}
	return ""
}

// APITotalMixHidden lists the open sends that OSC does not show.
func APITotalMixHidden(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	s := totalMix
	if s == nil || s.rmsStatus()["port"] == 0 {
		httpjson.Error(w, http.StatusConflict, "needs the Network Remote port in Setup")
		return
	}
	s.mu.RLock()
	device, old := s.device, time.Since(s.rms.stateAt) > remoteStateAge
	s.mu.RUnlock()
	if s.rmsStatus()["live"] != true {
		httpjson.Error(w, http.StatusConflict, "TotalMix's Network Remote is not answering")
		return
	}
	if old {
		ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
		defer cancel()
		st, err := tmremote.ReadState(ctx, s.cfg.RMSPort, device)
		if err != nil {
			httpjson.Error(w, http.StatusBadGateway, err.Error())
			return
		}
		s.keepRemoteState(device, st)
	}
	list, err := s.hiddenSends()
	if err != nil {
		httpjson.Error(w, http.StatusConflict, err.Error())
		return
	}
	httpjson.Write(w, http.StatusOK, map[string]interface{}{"sends": list, "at": time.Now()})
}
