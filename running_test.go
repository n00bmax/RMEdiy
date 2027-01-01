package main

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestAnotherRMEdiyIsRecognised(t *testing.T) {
	for answer, want := range map[string]bool{
		`{"mode":"oidc","identity":{"authenticated":false},"login_url":"/auth/login"}`: true,
		`{"mode":"x"}`:    false, // some other program on the port
		`<html>hi</html>`: false,
	} {
		s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte(answer)) }))
		if got := rmediyAt(s.URL); got != want {
			t.Errorf("%s: %v", answer, got)
		}
		s.Close()
		if rmediyAt(s.URL) {
			t.Error("nobody is there any more")
		}
	}
}
