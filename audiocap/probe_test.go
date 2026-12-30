//go:build audiocapture && (windows || (darwin && cgo))

package audiocap

import "testing"

// Listing opens nothing, so it is safe on any machine.
func TestEndpointsCanBeListed(t *testing.T) {
	detach, err := Attach()
	if err != nil {
		t.Skip(err)
	}
	defer detach()
	list, err := Endpoints()
	if err != nil {
		t.Skip(err)
	}
	for _, e := range list {
		if e.ID == "" {
			t.Errorf("an endpoint without an id: %+v", e)
		}
	}
}
