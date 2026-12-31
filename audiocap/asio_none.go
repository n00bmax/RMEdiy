//go:build !(windows && amd64 && cgo && audiocapture)

package audiocap

import "errors"

// HasASIO says whether this program can read an ASIO driver's inputs.
const HasASIO = false

type asioStream struct{}

func openASIO(Endpoint) (*asioStream, int, error) {
	return nil, 0, errors.New("this build has no ASIO")
}
func (*asioStream) read(func([]float32, int, bool)) error { return nil }
func (*asioStream) close()                                {}
