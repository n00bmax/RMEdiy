package console

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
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

// A home screen shortcut needs the manifest and every icon it names.
func TestTheManifestAndItsIconsAreServed(t *testing.T) {
	recorder := httptest.NewRecorder()
	WebAsset(recorder, httptest.NewRequest(http.MethodGet, "/manifest.webmanifest", nil), nil)
	if got := recorder.Header().Get("Content-Type"); recorder.Code != http.StatusOK || got != "application/manifest+json" {
		t.Fatalf("manifest: status %d, type %q", recorder.Code, got)
	}
	var manifest struct {
		Icons []struct{ Src, Type string }
	}
	if err := json.Unmarshal(recorder.Body.Bytes(), &manifest); err != nil || len(manifest.Icons) == 0 {
		t.Fatalf("manifest icons: %v, %v", manifest.Icons, err)
	}
	for _, icon := range manifest.Icons {
		recorder := httptest.NewRecorder()
		WebImage(recorder, httptest.NewRequest(http.MethodGet, icon.Src, nil), nil)
		if got := recorder.Header().Get("Content-Type"); recorder.Code != http.StatusOK || got != icon.Type {
			t.Errorf("%s: status %d, type %q, want %q", icon.Src, recorder.Code, got, icon.Type)
		}
	}
}

// The page is embedded by the main package. The tests read it from the folder.
func TestMain(m *testing.M) {
	Files = os.DirFS("../..")
	os.Exit(m.Run())
}
