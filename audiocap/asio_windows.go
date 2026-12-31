//go:build windows && amd64 && cgo && audiocapture

package audiocap

/*
#cgo LDFLAGS: -ladvapi32 -lole32 -luser32
#include <stdlib.h>
#include "asio_windows.h"
*/
import "C"

import (
	"errors"
	"fmt"
	"unsafe"
)

// HasASIO says whether this program can read an ASIO driver's inputs.
const HasASIO = true

func asioFailed(name string, code C.int, said string) error {
	switch code {
	case C.RMS_OK:
		return nil
	case C.RMS_NOT_THERE:
		return fmt.Errorf("%s is not installed", name)
	case C.RMS_NO_CHANNEL:
		return fmt.Errorf("%s has no input %q", name, said)
	case C.RMS_FORMAT:
		return fmt.Errorf("%s: its audio has a form that is not known here", name)
	case C.RMS_NO_MEMORY:
		return fmt.Errorf("%s: not enough memory", name)
	case C.RMS_BUSY:
		return fmt.Errorf("%s is still closing", name)
	case C.RMS_CHANGED:
		return fmt.Errorf("%s: its settings have changed", name)
	case C.RMS_SLOW:
		return fmt.Errorf("%s did not answer in 10 seconds", name)
	}
	if said != "" {
		return fmt.Errorf("%s: %s", name, said)
	}
	return fmt.Errorf("%s refused to start", name)
}

func openASIO(e Endpoint) (*asioStream, int, error) {
	names := make([]byte, 32*len(e.ASIO))
	for i, name := range e.ASIO {
		if len(name) > 31 {
			return nil, 0, errors.New("an ASIO channel name is at most 31 bytes long")
		}
		copy(names[i*32:], name)
	}
	driver := C.CString(e.Name)
	defer C.free(unsafe.Pointer(driver))
	s := &asioStream{name: e.Name, channels: len(e.ASIO)}
	var rate C.int
	var said [128]C.char
	code := C.rms_open(driver, (*C.char)(unsafe.Pointer(&names[0])), C.int(len(e.ASIO)), &s.c, &rate, &said[0], 128)
	if err := asioFailed(e.Name, code, C.GoString(&said[0])); err != nil {
		return nil, 0, err
	}
	return s, int(rate), nil
}

type asioStream struct {
	name     string
	channels int
	c        *C.rms_stream
}

func (s *asioStream) read(use func(samples []float32, frames int, gap bool)) error {
	for {
		var data *C.float
		var n C.uint32_t
		var gap C.int
		if err := asioFailed(s.name, C.rms_next(s.c, &data, &n, &gap), ""); err != nil || n == 0 {
			return err
		}
		use(unsafe.Slice((*float32)(unsafe.Pointer(data)), int(n)*s.channels), int(n), gap != 0)
		C.rms_done(s.c, n, gap)
	}
}

func (s *asioStream) close() {
	C.rms_close(s.c)
	s.c = nil
}
