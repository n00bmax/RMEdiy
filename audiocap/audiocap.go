// Package audiocap measures the audio that Windows plays or records, through
// WASAPI. It only listens: nothing is played, recorded to a file or changed.
//
// It is built in with -tags audiocapture. Without the tag, and on other
// systems, Built is false and nothing can be opened.
package audiocap

// Endpoint is one of Windows' audio devices.
type Endpoint struct {
	ID     string
	Name   string // "MADI (33-40)", or whatever the user called it
	Device string // "RME UFX+ USB 3.0"
	Path   string // the driver's own path, ending in mfacewave005_48
	Render bool   // plays, as opposed to records
	Active bool
}
