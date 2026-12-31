package rmenet

import (
	"encoding/json"
	"net/http"

	"github.com/julienschmidt/httprouter"
	"github.com/n00bmax/RMEdiy/internal/auth"
	"github.com/n00bmax/RMEdiy/internal/httpjson"
)

// APIUnits lists the converters on the network.
func APIUnits(w http.ResponseWriter, _ *http.Request, _ httprouter.Params) {
	httpjson.Write(w, http.StatusOK, map[string]interface{}{"units": List()})
}

// APISet changes one setting of one of them.
func APISet(w http.ResponseWriter, r *http.Request, p httprouter.Params) {
	if !auth.RequireWrite(w, r) {
		return
	}
	var body struct {
		Path  string      `json:"path"`
		Value interface{} `json:"value"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, httpjson.MaxBody)).Decode(&body); err != nil {
		httpjson.Error(w, http.StatusBadRequest, "the body must be {\"path\", \"value\"}")
		return
	}
	u := find(p.ByName("id"))
	if u == nil {
		httpjson.Error(w, http.StatusNotFound, "no such unit")
		return
	}
	if err := u.Set(r.Context(), body.Path, body.Value); err != nil {
		httpjson.Error(w, http.StatusBadGateway, err.Error())
		return
	}
	httpjson.Write(w, http.StatusOK, map[string]bool{"ok": true})
}
