package main

import (
	"net/http/httptest"
	"strings"
	"testing"
)

func TestConsoleAssets(t *testing.T) {
	page := httptest.NewRecorder()
	WebIndex(page, httptest.NewRequest("GET", "/", nil), nil)
	var names []string
	for name := range assetHashes {
		if strings.HasSuffix(name, ".js") || strings.HasSuffix(name, ".css") {
			names = append(names, name)
		}
	}
	if len(names) < 30 {
		t.Fatalf("only %d scripts and styles are embedded", len(names))
	}
	for _, name := range names {
		attr, mime := "href", "text/css"
		if strings.HasSuffix(name, ".js") {
			attr, mime = "src", "application/javascript"
		}
		url := "/" + name + "?v=" + assetHashes[name]
		if assetHashes[name] == "" || !strings.Contains(page.Body.String(), attr+`="`+url+`"`) {
			t.Fatalf("missing versioned asset %s", url)
		}
		res := httptest.NewRecorder()
		serve := WebAsset
		if strings.HasPrefix(name, "js/") {
			serve = WebScript
		} else if strings.HasPrefix(name, "css/") {
			serve = WebStyle
		}
		serve(res, httptest.NewRequest("GET", url, nil), nil)
		if res.Code != 200 || res.Body.Len() == 0 || !strings.HasPrefix(res.Header().Get("Content-Type"), mime) {
			t.Fatalf("failed to serve asset %s", url)
		}
	}
}
