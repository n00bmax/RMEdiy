package console

import (
	"encoding/json"
	"net/http"
	"sync"
	"time"

	"github.com/julienschmidt/httprouter"
	"k8s.io/klog/v2"
)

/* What the browser threw.
 *
 * An exception in app.js is invisible from here. The server stays healthy,
 * every endpoint answers, the meters keep moving, and the only symptom is a
 * user saying a button does nothing - which is indistinguishable from a
 * button that was never wired, a page running stale code, or a CSS fault.
 * Several hours have gone into telling those apart by inference.
 *
 * So the console now reports its own uncaught errors and the server keeps the
 * last few. `GET /api/console/errors` turns "the settings dialog won't open"
 * into a stack trace with a line number.
 *
 * Reads are open like the rest of the diagnostics; the POST is unauthenticated
 * because a page that is failing to boot may not have an API key yet, and the
 * worst a caller can do is fill a 50-entry ring. */

// ConsoleError is one uncaught exception from a console page.
type ConsoleError struct {
	Client   string    `json:"client"`
	Message  string    `json:"message"`
	Source   string    `json:"source,omitempty"`
	Line     int       `json:"line,omitempty"`
	Column   int       `json:"column,omitempty"`
	Stack    string    `json:"stack,omitempty"`
	Kind     string    `json:"kind,omitempty"`
	Version  string    `json:"asset_version,omitempty"`
	Agent    string    `json:"agent,omitempty"`
	At       time.Time `json:"at"`
	Repeated int       `json:"repeated,omitempty"`
}

const consoleErrorRing = 50

var consoleErrors struct {
	sync.Mutex
	entries []ConsoleError
}

// APIConsoleErrorReport records an uncaught exception from a console page.
func APIConsoleErrorReport(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	var in ConsoleError
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16384)).Decode(&in); err != nil {
		http.Error(w, "invalid error body: "+err.Error(), http.StatusBadRequest)
		return
	}
	if in.Message == "" {
		http.Error(w, "error body needs a message", http.StatusBadRequest)
		return
	}
	in.At = time.Now()
	if in.Agent == "" {
		in.Agent = r.UserAgent()
	}

	consoleErrors.Lock()
	// A throw inside requestAnimationFrame repeats sixty times a second, which
	// would flush the ring in under a second and hide everything before it.
	// Collapse an identical consecutive error into a count instead.
	if n := len(consoleErrors.entries); n > 0 {
		last := &consoleErrors.entries[n-1]
		if last.Message == in.Message && last.Line == in.Line && last.Client == in.Client {
			last.Repeated++
			last.At = in.At
			consoleErrors.Unlock()
			w.WriteHeader(http.StatusNoContent)
			return
		}
	}
	consoleErrors.entries = append(consoleErrors.entries, in)
	if len(consoleErrors.entries) > consoleErrorRing {
		consoleErrors.entries = consoleErrors.entries[len(consoleErrors.entries)-consoleErrorRing:]
	}
	consoleErrors.Unlock()

	klog.V(2).Infof("console error from %s: %s (%s:%d)", in.Client, in.Message, in.Source, in.Line)
	w.WriteHeader(http.StatusNoContent)
}

// APIConsoleErrors serves what the console pages have thrown.
func APIConsoleErrors(w http.ResponseWriter, r *http.Request, _ httprouter.Params) {
	consoleErrors.Lock()
	out := make([]ConsoleError, len(consoleErrors.entries))
	copy(out, consoleErrors.entries)
	consoleErrors.Unlock()

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"errors": out,
		"count":  len(out),
		"note": "uncaught exceptions reported by open console pages. Empty " +
			"means the page is not throwing - look at CSS or at whether the " +
			"handler is bound, not at JavaScript errors.",
	})
}
