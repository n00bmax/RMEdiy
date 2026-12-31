package cables

import (
	"github.com/n00bmax/RMEdiy/internal/testkit"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/n00bmax/RMEdiy/internal/config"
)

func TestCablesAreKeptAndChecked(t *testing.T) {
	defer testkit.WithAuth(t, config.AuthConfig{Mode: config.AuthModeAPIKey}, "a-key")()
	defer testkit.WithStateFile(t)()
	put := func(body, key string, want int) {
		t.Helper()
		r := httptest.NewRequest("PUT", "/api/cables", strings.NewReader(body))
		if key != "" {
			r.Header.Set("X-RMEdiy-Key", key)
		}
		w := httptest.NewRecorder()
		APICablesSave(w, r, nil)
		if w.Code != want {
			t.Errorf("%s gave %d, want %d: %s", body, w.Code, want, w.Body)
		}
	}
	good := `{"cables":[{"from":{"unit":"ufx","socket":"aes-out"},"to":{"unit":"adi2","socket":"aes3"}},` +
		`{"from":{"unit":"adi2","socket":"out-xlr-l"},"to":{"name":" Left speaker "}}]}`
	put(good, "", 401)
	put(good, "a-key", 200)
	put(`{}`, "a-key", 400)
	put(`{"cables":[{"from":{"unit":"ufx"},"to":{"name":"x"}}]}`, "a-key", 400)
	put(`{"cables":[{"from":{"unit":"../ufx","socket":"usb"},"to":{"name":"x"}}]}`, "a-key", 400)
	w := httptest.NewRecorder()
	APICables(w, httptest.NewRequest("GET", "/api/cables", nil), nil)
	if got := w.Body.String(); !strings.Contains(got, `"name":"Left speaker"`) || !strings.Contains(got, `"socket":"aes3"`) {
		t.Errorf("came back as %s", got)
	}
	put(`{"cables":[]}`, "a-key", 200)
}
