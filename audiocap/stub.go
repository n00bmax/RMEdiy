//go:build !windows || !audiocapture

package audiocap

import "errors"

// Built says whether this program can capture audio at all.
const Built = false

var errNotBuilt = errors.New("this build cannot measure audio: it needs Windows and a build with -tags audiocapture")

func Endpoints() ([]Endpoint, error) { return nil, errNotBuilt }

type Stream struct {
	Channels, Rate int
}

func Open(Endpoint) (*Stream, error)                    { return nil, errNotBuilt }
func (s *Stream) Read(func([]float32, int, bool)) error { return errNotBuilt }
func (s *Stream) Close()                                {}
func Attach() (detach func(), err error)                { return func() {}, errNotBuilt }
