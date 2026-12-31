package adibackup

import (
	"encoding/json"
	"fmt"
	"net/http"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/julienschmidt/httprouter"
	"github.com/n00bmax/RMEdiy/internal/auth"
	"github.com/n00bmax/RMEdiy/internal/httpjson"
	"github.com/n00bmax/RMEdiy/internal/store"
)

// Named backups of the ADI-2's settings. The console makes and compares them;
// here they are only kept, so every browser sees the same ones. A backup is the
// same document the console saves to a file.

const (
	maxADIBackups    = 50
	maxADIBackupSize = 256 << 10
	adiBackupFormat  = "rmediy-adi2-settings"
)

type ADIBackup struct {
	ID     string          `json:"id"`
	Name   string          `json:"name"`
	Device string          `json:"device"`
	Saved  time.Time       `json:"saved"`
	Data   json.RawMessage `json:"data,omitempty"`
}

var adiBackupMu sync.Mutex

func adiBackupPath() string {
	return filepath.Join(filepath.Dir(store.StatePath), "rmediy-adi-backups.json")
}

// newADIBackup checks what was sent before it is kept.
func newADIBackup(name string, data json.RawMessage, now time.Time) (ADIBackup, error) {
	name = strings.TrimSpace(name)
	if name == "" || len(name) > 60 {
		return ADIBackup{}, fmt.Errorf("a backup needs a name of up to 60 characters")
	}
	var content struct {
		Format   string            `json:"format"`
		Device   string            `json:"device"`
		Settings []json.RawMessage `json:"settings"`
	}
	if json.Unmarshal(data, &content) != nil || content.Format != adiBackupFormat || len(content.Settings) == 0 {
		return ADIBackup{}, fmt.Errorf("this is not an ADI-2 backup")
	}
	return ADIBackup{ID: fmt.Sprintf("b%d", now.UnixNano()), Name: name, Device: content.Device, Saved: now, Data: data}, nil
}

// changeADIBackups reads the list, lets change edit it and saves the result.
func changeADIBackups(change func([]ADIBackup) ([]ADIBackup, error)) error {
	adiBackupMu.Lock()
	defer adiBackupMu.Unlock()
	list, err := store.ReadList[ADIBackup](adiBackupPath())
	if err != nil {
		return err
	}
	if list, err = change(list); err != nil {
		return err
	}
	return store.WriteList(adiBackupPath(), list)
}

func adiBackups() ([]ADIBackup, error) {
	adiBackupMu.Lock()
	defer adiBackupMu.Unlock()
	return store.ReadList[ADIBackup](adiBackupPath())
}

// APIADIBackups lists the backups, newest first, without their contents.
func APIADIBackups(w http.ResponseWriter, _ *http.Request, _ httprouter.Params) {
	list, err := adiBackups()
	if err != nil {
		httpjson.Error(w, http.StatusInternalServerError, err.Error())
		return
	}
	out := []ADIBackup{}
	for _, b := range slices.Backward(list) {
		b.Data = nil
		out = append(out, b)
	}
	httpjson.Write(w, http.StatusOK, map[string]interface{}{"backups": out})
}

// APIADIBackup returns one backup's contents.
func APIADIBackup(w http.ResponseWriter, _ *http.Request, p httprouter.Params) {
	list, err := adiBackups()
	if err != nil {
		httpjson.Error(w, http.StatusInternalServerError, err.Error())
		return
	}
	at := slices.IndexFunc(list, func(b ADIBackup) bool { return b.ID == p.ByName("id") })
	if at < 0 {
		httpjson.Error(w, http.StatusNotFound, "no such backup")
		return
	}
	httpjson.Write(w, http.StatusOK, list[at])
}

// APIADIBackupSave keeps a new backup: {"name": "...", "data": {...}}.
func APIADIBackupSave(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	if !auth.RequireAPIKey(w, r) {
		return
	}
	var req struct {
		Name string          `json:"name"`
		Data json.RawMessage `json:"data"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxADIBackupSize)).Decode(&req); err != nil {
		httpjson.Error(w, http.StatusBadRequest, "invalid JSON request")
		return
	}
	b, err := newADIBackup(req.Name, req.Data, time.Now())
	if err != nil {
		httpjson.Error(w, http.StatusBadRequest, err.Error())
		return
	}
	full := false
	err = changeADIBackups(func(list []ADIBackup) ([]ADIBackup, error) {
		if full = len(list) >= maxADIBackups; full {
			return nil, fmt.Errorf("there are already %d backups; delete one first", maxADIBackups)
		}
		return append(list, b), nil
	})
	if err != nil {
		status := http.StatusInternalServerError
		if full {
			status = http.StatusConflict
		}
		httpjson.Error(w, status, err.Error())
		return
	}
	b.Data = nil
	httpjson.Write(w, http.StatusOK, b)
}

// APIADIBackupDelete forgets one backup. The ADI-2 is not touched.
func APIADIBackupDelete(w http.ResponseWriter, r *http.Request, p httprouter.Params) {
	if !auth.RequireAPIKey(w, r) {
		return
	}
	found := false
	err := changeADIBackups(func(list []ADIBackup) ([]ADIBackup, error) {
		kept := slices.DeleteFunc(slices.Clone(list), func(b ADIBackup) bool { return b.ID == p.ByName("id") })
		found = len(kept) < len(list)
		return kept, nil
	})
	if err != nil {
		httpjson.Error(w, http.StatusInternalServerError, err.Error())
		return
	}
	if !found {
		httpjson.Error(w, http.StatusNotFound, "no such backup")
		return
	}
	httpjson.Write(w, http.StatusOK, map[string]interface{}{"ok": true})
}
