package main

import (
	"encoding/json"
	"os"
	"regexp"
	"testing"
)

func TestEveryRouteIsDocumented(t *testing.T) {
	source, err := os.ReadFile("rmediator.go")
	if err != nil {
		t.Fatal(err)
	}
	served := map[string]bool{}
	for _, m := range regexp.MustCompile(`router\.(GET|POST|PUT|DELETE|PATCH)\("([^"]+)"`).FindAllStringSubmatch(string(source), -1) {
		served[m[1]+" "+m[2]] = true
		if apiNotListed[m[2]] == "" && !documented(m[1], m[2]) {
			t.Errorf("%s %s is missing from apiRoutes", m[1], m[2])
		}
	}
	if len(served) < 60 {
		t.Fatalf("found only %d routes: the scan is broken", len(served))
	}
	for _, r := range apiRoutes {
		if !served[r.Method+" "+r.Path] {
			t.Errorf("%s %s is documented and not served", r.Method, r.Path)
		}
		if r.Does == "" || (r.Body != "" && !json.Valid([]byte(r.Body))) {
			t.Errorf("%s %s needs a description and a body that is JSON", r.Method, r.Path)
		}
		if r.Method == "GET" && r.Changes {
			t.Errorf("GET %s must not change anything: the console runs it on a click", r.Path)
		}
	}
}

func documented(method, path string) bool {
	for _, r := range apiRoutes {
		if r.Method == method && r.Path == path {
			return true
		}
	}
	return false
}
