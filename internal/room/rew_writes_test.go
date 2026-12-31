package room

import (
	"github.com/n00bmax/RMEdiy/internal/testkit"

	"net/http"
	"net/http/httptest"

	"strings"
	"testing"

	"github.com/n00bmax/RMEdiy/internal/config"
	"github.com/n00bmax/RMEdiy/internal/totalmix"
)

func TestARoomMeasurementBelongsToItsPage(t *testing.T) {
	defer testkit.WithAuth(t, config.AuthConfig{Mode: config.AuthModeOpen}, "")()
	mixer := rewDesk(t)
	mixer.TestLevels() // it sends levels, and none for this pair
	// What other sources can be sent to, this one has to be known for too.
	call := func(method, query, body string) int {
		t.Helper()
		r := httptest.NewRequest(method, "/api/rew/session"+query, strings.NewReader(body))
		w := httptest.NewRecorder()
		switch method {
		case http.MethodPost:
			APIREWSessionStart(w, r, nil)
		case http.MethodPut:
			APIREWSessionKeep(w, r, nil)
		default:
			APIREWSessionEnd(w, r, nil)
		}
		return w.Code
	}
	const good = `"enable":"/output/1/roomeq/enable","playback":10,"send":-8`
	open := func() bool { return mixer.Numbers(everySend)["/mix/pb/10/1/fader"] == -8 }

	if code := call("POST", "", `{"id":"mine",`+good+`}`); code != 200 || !open() {
		t.Fatalf("prepare gave %d", code)
	}
	if code := call("DELETE", "?id=other", ""); code != 409 || !open() {
		t.Errorf("another page ended it: %d", code)
	}
	if code := call("POST", "", `{"id":"other",`+good+`}`); code != 409 || rewSessionNow.ID != "mine" {
		t.Errorf("another page took it without asking: %d", code)
	}
	if code := call("POST", "", `{"id":"x","replaces":"mine","enable":"nonsense","playback":10}`); code == 200 || rewSessionNow == nil || !open() {
		t.Errorf("a request that cannot be carried out ended it: %d", code)
	}
	call("PUT", "", `{"id":"other","corrected":true}`)
	if rewSessionNow.Corrected {
		t.Error("another page changed it")
	}
	mixer.TestFeed("/level/pb/9", []interface{}{float32(-6)})
	mixer.TestFeed("/mix/pb/8/10/fader", []interface{}{float32(-300)})
	mixer.TestFeed("/mix/pb/8/15/fader", []interface{}{float32(-300)})
	if n := mixer.MissingSends(8); n != 0 {
		t.Fatalf("%d sends of the busy pair are missing, so this tests something else", n)
	}
	mixer.TestFeed("/output/40/volume", []interface{}{float32(-10)})
	if n := mixer.MissingSends(8); n != 1 {
		t.Errorf("an output no source reports a send to: %d missing, want 1", n)
	}
	mixer.TestFeed("/mix/pb/8/40/fader", []interface{}{float32(-300)})
	mixer.TestFeed("/mix/pb/10/40/fader", []interface{}{float32(-300)})
	if code := call("POST", "", `{"id":"next","replaces":"mine","enable":"/output/1/roomeq/enable","playback":8,"send":-8}`); code != 409 || rewSessionNow.ID != "mine" {
		t.Errorf("a page that measures already may take a pair that plays: %d", code)
	}
	if code := call("POST", "", `{"id":"next","replaces":"mine",`+good+`}`); code != 200 || rewSessionNow.ID != "next" {
		t.Errorf("its own page cannot prepare again: %d", code)
	}
	if code := call("POST", "", `{"id":"other","take":true,`+good+`}`); code != 200 || rewSessionNow.ID != "other" {
		t.Errorf("taken on purpose: %d", code)
	}
	if code := call("DELETE", "?id=other", ""); code != 200 || rewSessionNow != nil || open() {
		t.Errorf("ending gave %d", code)
	}

	mixer.TestFeed("/level/pb/11", []interface{}{float32(-6)})
	if code := call("POST", "", `{"id":"mine",`+good+`}`); code != 409 || open() {
		t.Errorf("the right side plays, and it gave %d", code)
	}
	mixer.TestFeed("/level/pb/11", []interface{}{float32(-120)})
	totalmix.TestForgetLevels()
	mixer.TestForget("/mix/pb/10/10/fader")
	mixer.TestFeed("/mix/pb/8/10/fader", []interface{}{float32(-300)})
	if code := call("POST", "", `{"id":"mine",`+good+`}`); code != 409 || open() {
		t.Errorf("a send is not known, and it gave %d", code)
	}
}
