package integrations

import (
	"archive/tar"
	"compress/gzip"
	"io"
	"net/http/httptest"
	"testing"
	"testing/fstest"
)

func TestTheHomeAssistantArchiveUnpacksIntoItsFolder(t *testing.T) {
	HomeAssistant = fstest.MapFS{
		"home_assistant_rmediy/__init__.py":          {Data: []byte("a")},
		"home_assistant_rmediy/translations/en.json": {Data: []byte("{}")},
	}
	w := httptest.NewRecorder()
	APIHomeAssistant(w, nil, nil)
	zip, err := gzip.NewReader(w.Body)
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for in := tar.NewReader(zip); ; {
		h, err := in.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			t.Fatal(err)
		}
		names = append(names, h.Name)
	}
	if len(names) != 2 || names[0] != "rmediy/__init__.py" || names[1] != "rmediy/translations/en.json" {
		t.Fatalf("the archive has %v", names)
	}
}
