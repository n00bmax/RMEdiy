package console

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// A page that says it is closing leaves the list at once. Its last report used
// to linger for the whole TTL and read as a page running an old build.
func TestAClosingPageIsNotStale(t *testing.T) {
	post := func(body string) {
		t.Helper()
		w := httptest.NewRecorder()
		APIConsoleStatsReport(w, httptest.NewRequest(http.MethodPost, "/api/console/stats", strings.NewReader(body)), nil)
		if w.Code != http.StatusNoContent {
			t.Fatalf("report returned %d: %s", w.Code, w.Body)
		}
	}
	listed := func() bool {
		consoleStats.RLock()
		defer consoleStats.RUnlock()
		_, ok := consoleStats.byClient["closing-test"]
		return ok
	}
	post(`{"client":"closing-test","asset_version":"old"}`)
	if !listed() {
		t.Fatal("the report was not recorded")
	}
	post(`{"client":"closing-test","closing":true}`)
	if listed() {
		t.Fatal("a closed page is still listed")
	}
}
