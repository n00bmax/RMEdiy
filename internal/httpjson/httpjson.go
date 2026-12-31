package httpjson

import (
	"encoding/json"
	"net/http"

	"k8s.io/klog/v2"
)

// writeJSON answers a request with a value as JSON.
func Write(w http.ResponseWriter, status int, payload interface{}) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(payload); err != nil {
		klog.ErrorS(err, "failed to write JSON response")
	}
}

// writeAPIError answers with {"error": message}, the shape every client reads.
func Error(w http.ResponseWriter, status int, message string) {
	Write(w, status, map[string]string{"error": message})
}
