// Package audiocap measures the audio that the computer plays or records: through
// WASAPI on Windows, through Core Audio on macOS. It only listens: nothing is
// played, recorded to a file or changed.
//
// It is built in with -tags audiocapture. Without the tag, and on other
// systems, Built is false and nothing can be opened.
package audiocap

// Endpoint is one of Windows' audio devices, or what a Mac's device records or plays.
type Endpoint struct {
	ID     string
	Name   string // "MADI (33-40)", or whatever the user called it
	Device string // "RME UFX+ USB 3.0"
	Path   string // the driver's own path, ending in mfacewave005_48
	Render bool   // plays, as opposed to records
	Active bool

	// On macOS an interface is one device with all its channels. Total is how many
	// it has in this direction, and First and Count say which of them are here.
	// Windows leaves them 0.
	Stream, First, Count, Total int

	// ASIO names the inputs to open of the ASIO driver Name, in the order wanted. Only on
	// Windows, and nil for one of its own devices.
	ASIO []string
}
