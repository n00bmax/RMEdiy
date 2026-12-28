package main

import (
	"net/http/httptest"
	"strings"
	"testing"
)

func TestConsoleStylesheets(t *testing.T) {
	page := httptest.NewRecorder()
	WebIndex(page, httptest.NewRequest("GET", "/", nil), nil)
	for _, name := range []string{"theme.css", "styles.css"} {
		url := "/" + name + "?v=" + assetHashes[name]
		if assetHashes[name] == "" || !strings.Contains(page.Body.String(), `href="`+url+`"`) {
			t.Fatalf("missing versioned stylesheet %s", url)
		}
		css := httptest.NewRecorder()
		WebAsset(css, httptest.NewRequest("GET", url, nil), nil)
		if css.Code != 200 || css.Body.Len() == 0 || !strings.HasPrefix(css.Header().Get("Content-Type"), "text/css") {
			t.Fatalf("failed to serve stylesheet %s", url)
		}
	}
}
