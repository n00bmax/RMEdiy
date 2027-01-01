//go:build darwin && cgo && audiocapture

package audiocap

/*
#cgo CFLAGS: -mmacosx-version-min=12.0
#cgo LDFLAGS: -mmacosx-version-min=12.0 -framework CoreAudio -framework Foundation
#cgo LDFLAGS: -Wl,-sectcreate,__TEXT,__info_plist,${SRCDIR}/Info_darwin.plist
#include <stdlib.h>
#include "capture_darwin.h"
*/
import "C"

import (
	"errors"
	"fmt"
	"time"
	"unsafe"
)

// Built says whether this program can capture audio at all.
const Built = true

// System is whose audio it is.
const System = "macOS"

// Through is the way sound is read here.
const Through = "coreaudio"

const maxEndpoints = 256

func failed(what string, code C.int) error {
	switch code {
	case 0:
		return nil
	case C.RMA_TOO_OLD:
		return errors.New("measuring what the Mac plays needs macOS 14.2 or later")
	case C.RMA_FORMAT:
		return fmt.Errorf("%s: its audio has a form that is not known here", what)
	case C.RMA_CHANGED:
		return fmt.Errorf("%s: the audio device has gone or changed", what)
	case C.RMA_NO_MEMORY:
		return fmt.Errorf("%s: not enough memory", what)
	}
	return fmt.Errorf("%s: macOS answered %s", what, fourLetters(uint32(code)))
}

// fourLetters writes a Core Audio error the way Apple's documentation does.
func fourLetters(code uint32) string {
	b := []byte{byte(code >> 24), byte(code >> 16), byte(code >> 8), byte(code)}
	for _, c := range b {
		if c < ' ' || c > '~' {
			return fmt.Sprint(int32(code))
		}
	}
	return "'" + string(b) + "'"
}

// Attach has nothing to do here: Core Audio works from any thread.
func Attach() (detach func(), err error) { return func() {}, nil }

// Endpoints lists what every audio device records and plays.
func Endpoints() ([]Endpoint, error) {
	list := make([]C.rma_endpoint, maxEndpoints)
	var n C.int
	if err := failed("list audio devices", C.rma_list(&list[0], maxEndpoints, &n)); err != nil {
		return nil, err
	}
	out := make([]Endpoint, 0, int(n))
	for i := range list[:int(n)] {
		e := &list[i]
		uid, name, way := C.GoString(&e.uid[0]), C.GoString(&e.name[0]), "inputs"
		if e.render != 0 {
			way = "playback"
		}
		out = append(out, Endpoint{
			ID: fmt.Sprintf("%s/%s/%d", uid, way, int(e.stream)), Name: name + " " + way, Device: name, Path: uid,
			Render: e.render != 0, Active: true,
			Stream: int(e.stream), First: int(e.first), Count: int(e.count), Total: int(e.total),
		})
	}
	return out, nil
}

// Stream is an open device.
type Stream struct {
	Channels, Rate int
	c              *C.rma_stream
	name           string
	checked        time.Time
}

// Open listens to what a device plays, or to what it records. macOS asks the user
// first. Until they agree there is only silence, and no error says so.
func Open(e Endpoint) (*Stream, error) {
	uid := C.CString(e.Path)
	defer C.free(unsafe.Pointer(uid))
	s := &Stream{Channels: e.Count, name: e.Name, checked: time.Now()}
	render, rate := C.int(0), C.int(0)
	if e.Render {
		render = 1
	}
	if err := failed(e.Name, C.rma_open(uid, render, C.int(e.Stream), C.int(e.Count), &s.c, &rate)); err != nil {
		return nil, err
	}
	s.Rate = int(rate)
	return s, nil
}

// Read hands over everything that has arrived, one sample per channel in turn. The
// slice is only valid during the call. gap says that audio is missing between the
// packet before and this one.
func (s *Stream) Read(use func(samples []float32, frames int, gap bool)) error {
	if now := time.Now(); now.Sub(s.checked) > time.Second {
		s.checked = now
		if err := failed(s.name, C.rma_check(s.c)); err != nil {
			return err
		}
	}
	for {
		var data *C.float
		var n C.uint32_t
		var gap C.int
		if err := failed(s.name, C.rma_next(s.c, &data, &n, &gap)); err != nil || n == 0 {
			return err
		}
		use(unsafe.Slice((*float32)(unsafe.Pointer(data)), int(n)*s.Channels), int(n), gap != 0)
		C.rma_done(s.c, n, gap)
	}
}

// Close stops listening.
func (s *Stream) Close() {
	C.rma_close(s.c)
	s.c = nil
}
