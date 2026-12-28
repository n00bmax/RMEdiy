package main

import (
	"net/http/httptest"
	"strings"
	"testing"
)

func TestConsoleAssets(t *testing.T) {
	page := httptest.NewRecorder()
	WebIndex(page, httptest.NewRequest("GET", "/", nil), nil)
	for _, name := range []string{"theme.css", "styles.css", "monitor.js", "app.js"} {
		attr, mime := "href", "text/css"
		if strings.HasSuffix(name, ".js") {
			attr, mime = "src", "application/javascript"
		}
		url := "/" + name + "?v=" + assetHashes[name]
		if assetHashes[name] == "" || !strings.Contains(page.Body.String(), attr+`="`+url+`"`) {
			t.Fatalf("missing versioned asset %s", url)
		}
		res := httptest.NewRecorder()
		WebAsset(res, httptest.NewRequest("GET", url, nil), nil)
		if res.Code != 200 || res.Body.Len() == 0 || !strings.HasPrefix(res.Header().Get("Content-Type"), mime) {
			t.Fatalf("failed to serve asset %s", url)
		}
	}
}
