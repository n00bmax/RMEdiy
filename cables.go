package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"path/filepath"
	"regexp"
	"strings"
	"sync"

	"github.com/julienschmidt/httprouter"
)

// Cables the user has noted on the Hardware page. No device reports what is
// plugged into it, so these are kept apart from everything that is detected,
// and the console always says that they are the user's.

const maxCables = 200

// CableEnd is a socket on a pictured unit, or anything else by name.
type CableEnd struct {
	Unit   string `json:"unit,omitempty"`   // the picture's name, such as ufx
	Socket string `json:"socket,omitempty"` // the socket's id on the picture
	Name   string `json:"name,omitempty"`   // gear RMEdiy does not know
}

type Cable struct {
	From CableEnd `json:"from"`
	To   CableEnd `json:"to"`
}

var (
	cableMu sync.Mutex
	cableID = regexp.MustCompile(`^[a-z0-9-]{1,40}$`)
)

func cablePath() string { return filepath.Join(filepath.Dir(statePath), "rmediy-cables.json") }

func (e CableEnd) check() error {
	if e.Name != "" {
		if e.Unit != "" || e.Socket != "" || len(e.Name) > 60 {
			return fmt.Errorf("an end is a socket, or a name of up to 60 characters")
		}
		return nil
	}
	if !cableID.MatchString(e.Unit) || !cableID.MatchString(e.Socket) {
		return fmt.Errorf("an end needs a unit and a socket, or a name")
	}
	return nil
}

func APICables(w http.ResponseWriter, _ *http.Request, _ httprouter.Params) {
	cableMu.Lock()
	defer cableMu.Unlock()
	cables, err := readJSONList[Cable](cablePath())
	if err != nil {
		writeAPIError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if cables == nil {
		cables = []Cable{}
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{"cables": cables})
}

// APICablesSave replaces the list: {"cables": [{"from": {...}, "to": {...}}]}.
func APICablesSave(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	if !requireAPIKey(w, r) {
		return
	}
	var req struct {
		Cables []Cable `json:"cables"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&req); err != nil || req.Cables == nil {
		writeAPIError(w, http.StatusBadRequest, "send the whole list as cables")
		return
	}
	if len(req.Cables) > maxCables {
		writeAPIError(w, http.StatusBadRequest, fmt.Sprintf("up to %d cables", maxCables))
		return
	}
	for i := range req.Cables {
		c := &req.Cables[i]
		c.From.Name, c.To.Name = strings.TrimSpace(c.From.Name), strings.TrimSpace(c.To.Name)
		for _, end := range []CableEnd{c.From, c.To} {
			if err := end.check(); err != nil {
				writeAPIError(w, http.StatusBadRequest, err.Error())
				return
			}
		}
	}
	cableMu.Lock()
	defer cableMu.Unlock()
	// A file that cannot be read is somebody's work, not an empty list.
	if _, err := readJSONList[Cable](cablePath()); err != nil {
		writeAPIError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if err := writeJSONList(cablePath(), req.Cables); err != nil {
		writeAPIError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{"cables": req.Cables})
}
