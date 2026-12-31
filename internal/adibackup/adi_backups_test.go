package adibackup

import (
	"encoding/json"
	"github.com/n00bmax/RMEdiy/internal/testkit"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/julienschmidt/httprouter"
	"github.com/n00bmax/RMEdiy/internal/config"
)

func TestADIBackupsAreKeptAndGivenBackUnchanged(t *testing.T) {
	defer testkit.WithAuth(t, config.AuthConfig{Mode: config.AuthModeAPIKey}, "a-key")()
	defer testkit.WithStateFile(t)()
	call := func(h httprouter.Handle, method, id, body, key string, want int) string {
		t.Helper()
		r := httptest.NewRequest(method, "/api/adi/backups", strings.NewReader(body))
		if key != "" {
			r.Header.Set("X-RMEdiy-Key", key)
		}
		w := httptest.NewRecorder()
		h(w, r, httprouter.Params{{Key: "id", Value: id}})
		if w.Code != want {
			t.Fatalf("%s %s gave %d, want %d: %s", method, body, w.Code, want, w.Body)
		}
		return w.Body.String()
	}
	data := `{"format":"rmediy-adi2-settings","version":1,"device":"ADI-2 Pro","settings":[{"name":"Volume","value":-14.5}]}`
	body := `{"name":" Before the move ","data":` + data + `}`
	call(APIADIBackupSave, "POST", "", body, "", 401)
	call(APIADIBackupSave, "POST", "", `{"name":"x","data":{"format":"other","settings":[1]}}`, "a-key", 400)
	call(APIADIBackupSave, "POST", "", `{"name":"  ","data":`+data+`}`, "a-key", 400)
	var saved ADIBackup
	if err := json.Unmarshal([]byte(call(APIADIBackupSave, "POST", "", body, "a-key", 200)), &saved); err != nil {
		t.Fatal(err)
	}
	if saved.Name != "Before the move" || saved.Device != "ADI-2 Pro" {
		t.Errorf("saved as %+v", saved)
	}
	if list := call(APIADIBackups, "GET", "", "", "", 200); !strings.Contains(list, saved.ID) || strings.Contains(list, "settings\"") {
		t.Errorf("the list should name the backup and leave out its contents: %s", list)
	}
	var got ADIBackup
	_ = json.Unmarshal([]byte(call(APIADIBackup, "GET", saved.ID, "", "", 200)), &got)
	if string(got.Data) != data {
		t.Errorf("came back as %s", got.Data)
	}
	call(APIADIBackup, "GET", "b0", "", "", 404)
	call(APIADIBackupDelete, "DELETE", saved.ID, "", "", 401)
	call(APIADIBackupDelete, "DELETE", saved.ID, "", "a-key", 200)
	call(APIADIBackupDelete, "DELETE", saved.ID, "", "a-key", 404)

	// A file that cannot be read is reported and never replaced.
	if err := os.WriteFile(adiBackupPath(), []byte("not json"), 0o644); err != nil {
		t.Fatal(err)
	}
	call(APIADIBackupSave, "POST", "", body, "a-key", http.StatusInternalServerError)
	if left, _ := os.ReadFile(adiBackupPath()); string(left) != "not json" {
		t.Errorf("the unreadable file was replaced with %s", left)
	}
}
