//go:build windows && audiocapture

package audiocap

/*
#cgo LDFLAGS: -lole32 -luuid
#define COBJMACROS
#define INITGUID
#include <windows.h>
#include <initguid.h>
#include <mmdeviceapi.h>
#include <audioclient.h>
#include <stdlib.h>

static const CLSID rm_enumerator = {0xBCDE0395,0xE52F,0x467C,{0x8E,0x3D,0xC4,0x57,0x92,0x91,0x69,0x2E}};
static const IID rm_ienumerator = {0xA95664D2,0x9614,0x4F35,{0xA7,0x46,0xDE,0x8D,0xB6,0x36,0x17,0xE6}};
static const IID rm_iclient = {0x1CB9AD4C,0xDBFA,0x4C32,{0xB1,0x78,0xC2,0xF5,0x68,0xA7,0x03,0xB2}};
static const IID rm_icapture = {0xC8ADBD64,0xE71E,0x48A0,{0xA4,0xDE,0x18,0x5C,0x39,0x5C,0xD3,0x17}};
static const PROPERTYKEY rm_name = {{0xa45c254e,0xdf1c,0x4efd,{0x80,0x20,0x67,0xd1,0x46,0xa8,0x50,0xe0}},2};
static const PROPERTYKEY rm_device = {{0xb3f8fa53,0x0004,0x438e,{0x90,0x03,0x51,0xa4,0x6e,0x13,0x9b,0xfc}},6};
static const PROPERTYKEY rm_path = {{0x233164c8,0x1b2c,0x4c7d,{0xbc,0x68,0xb6,0x71,0x68,0x7a,0x25,0x67}},1};
static const GUID rm_float = {0x00000003,0x0000,0x0010,{0x80,0x00,0x00,0xaa,0x00,0x38,0x9b,0x71}};

typedef struct { WCHAR id[256], name[256], device[256], path[512]; int render, active; } rm_endpoint;

static void rm_text(IPropertyStore *p, const PROPERTYKEY *key, WCHAR *out, int n) {
	PROPVARIANT v;
	PropVariantInit(&v);
	out[0] = 0;
	if (SUCCEEDED(IPropertyStore_GetValue(p, key, &v)) && v.vt == VT_LPWSTR && v.pwszVal) lstrcpynW(out, v.pwszVal, n);
	PropVariantClear(&v);
}

static HRESULT rm_list(rm_endpoint *out, int max, int *count) {
	IMMDeviceEnumerator *all = NULL;
	HRESULT hr = CoCreateInstance(&rm_enumerator, NULL, CLSCTX_ALL, &rm_ienumerator, (void **)&all);
	*count = 0;
	if (FAILED(hr)) return hr;
	for (int flow = 0; flow < 2; flow++) {
		IMMDeviceCollection *some = NULL;
		UINT n = 0;
		// The ones that are switched off still carry the names of their channels.
		if (FAILED(IMMDeviceEnumerator_EnumAudioEndpoints(all, flow ? eCapture : eRender, DEVICE_STATEMASK_ALL, &some))) continue;
		IMMDeviceCollection_GetCount(some, &n);
		for (UINT i = 0; i < n && *count < max; i++) {
			IMMDevice *d = NULL;
			IPropertyStore *p = NULL;
			LPWSTR id = NULL;
			DWORD st = 0;
			if (FAILED(IMMDeviceCollection_Item(some, i, &d))) continue;
			if (SUCCEEDED(IMMDevice_GetId(d, &id)) && SUCCEEDED(IMMDevice_OpenPropertyStore(d, STGM_READ, &p))) {
				rm_endpoint *e = &out[(*count)++];
				lstrcpynW(e->id, id, 256);
				rm_text(p, &rm_name, e->name, 256);
				rm_text(p, &rm_device, e->device, 256);
				rm_text(p, &rm_path, e->path, 512);
				IMMDevice_GetState(d, &st);
				e->render = !flow;
				e->active = st == DEVICE_STATE_ACTIVE;
				IPropertyStore_Release(p);
			}
			if (id) CoTaskMemFree(id);
			IMMDevice_Release(d);
		}
		IMMDeviceCollection_Release(some);
	}
	IMMDeviceEnumerator_Release(all);
	return S_OK;
}

typedef struct { IAudioClient *client; IAudioCaptureClient *capture; int channels, rate; } rm_stream;

static void rm_close(rm_stream *s) {
	if (s->client) IAudioClient_Stop(s->client);
	if (s->capture) IAudioCaptureClient_Release(s->capture);
	if (s->client) IAudioClient_Release(s->client);
	s->client = NULL;
	s->capture = NULL;
}

static HRESULT rm_open(const WCHAR *id, int render, rm_stream *s) {
	IMMDeviceEnumerator *all = NULL;
	IMMDevice *d = NULL;
	WAVEFORMATEX *f = NULL;
	HRESULT hr = CoCreateInstance(&rm_enumerator, NULL, CLSCTX_ALL, &rm_ienumerator, (void **)&all);
	if (FAILED(hr)) return hr;
	hr = IMMDeviceEnumerator_GetDevice(all, id, &d);
	IMMDeviceEnumerator_Release(all);
	if (FAILED(hr)) return hr;
	hr = IMMDevice_Activate(d, &rm_iclient, CLSCTX_ALL, NULL, (void **)&s->client);
	IMMDevice_Release(d);
	if (FAILED(hr)) return hr;
	hr = IAudioClient_GetMixFormat(s->client, &f);
	if (SUCCEEDED(hr)) {
		// Windows mixes in 32 bit float. Anything else is refused, not misread.
		int ok = f->wBitsPerSample == 32 && (f->wFormatTag == WAVE_FORMAT_IEEE_FLOAT ||
			(f->wFormatTag == WAVE_FORMAT_EXTENSIBLE && IsEqualGUID(&((WAVEFORMATEXTENSIBLE *)f)->SubFormat, &rm_float)));
		s->channels = f->nChannels;
		s->rate = f->nSamplesPerSec;
		hr = ok ? IAudioClient_Initialize(s->client, AUDCLNT_SHAREMODE_SHARED,
			render ? AUDCLNT_STREAMFLAGS_LOOPBACK : 0, 5000000, 0, f, NULL) : AUDCLNT_E_UNSUPPORTED_FORMAT;
		CoTaskMemFree(f);
	}
	if (SUCCEEDED(hr)) hr = IAudioClient_GetService(s->client, &rm_icapture, (void **)&s->capture);
	if (SUCCEEDED(hr)) hr = IAudioClient_Start(s->client);
	if (FAILED(hr)) rm_close(s);
	return hr;
}

// The next packet, if there is one. Silent packets come without data.
static HRESULT rm_next(rm_stream *s, float **data, UINT32 *n, int *gap) {
	DWORD flags = 0;
	*data = NULL;
	*n = 0;
	*gap = 0;
	HRESULT hr = IAudioCaptureClient_GetNextPacketSize(s->capture, n);
	if (FAILED(hr) || !*n) return hr;
	hr = IAudioCaptureClient_GetBuffer(s->capture, (BYTE **)data, n, &flags, NULL, NULL);
	if (flags & AUDCLNT_BUFFERFLAGS_SILENT) *data = NULL;
	*gap = (flags & AUDCLNT_BUFFERFLAGS_DATA_DISCONTINUITY) != 0;
	return hr;
}
static HRESULT rm_done(rm_stream *s, UINT32 n) { return IAudioCaptureClient_ReleaseBuffer(s->capture, n); }
*/
import "C"

import (
	"fmt"
	"runtime"
	"syscall"
	"unsafe"
)

// Built says whether this program can capture audio at all.
const Built = true

// System is whose audio it is.
const System = "Windows"

// Through is the way sound is read here, but for ASIO inputs.
const Through = "wasapi"

const maxEndpoints = 256

func failed(what string, hr C.HRESULT) error {
	if hr >= 0 {
		return nil
	}
	if uint32(hr) == 0x88890004 {
		return fmt.Errorf("%s: the audio device has gone or changed", what)
	}
	return fmt.Errorf("%s: Windows answered 0x%08X", what, uint32(hr))
}

// Attach ties the calling goroutine to its thread and prepares that thread for
// COM. Everything else here must be called between Attach and detach.
func Attach() (detach func(), err error) {
	runtime.LockOSThread()
	if hr := C.CoInitializeEx(nil, C.COINIT_MULTITHREADED); hr < 0 {
		runtime.UnlockOSThread()
		return func() {}, failed("COM", hr)
	}
	return func() { C.CoUninitialize(); runtime.UnlockOSThread() }, nil
}

func text(p *C.WCHAR, n int) string {
	return syscall.UTF16ToString(unsafe.Slice((*uint16)(unsafe.Pointer(p)), n))
}

// Endpoints lists every audio device Windows knows, the unplugged ones too.
func Endpoints() ([]Endpoint, error) {
	list := make([]C.rm_endpoint, maxEndpoints)
	var n C.int
	if err := failed("list audio devices", C.rm_list(&list[0], maxEndpoints, &n)); err != nil {
		return nil, err
	}
	out := make([]Endpoint, 0, int(n))
	for i := range list[:int(n)] {
		e := &list[i]
		out = append(out, Endpoint{
			ID: text(&e.id[0], 256), Name: text(&e.name[0], 256), Device: text(&e.device[0], 256),
			Path: text(&e.path[0], 512), Render: e.render != 0, Active: e.active != 0,
		})
	}
	return out, nil
}

// Stream is an open device.
type Stream struct {
	Channels, Rate int
	c              C.rm_stream
	asio           *asioStream
}

// Open listens to what a device plays, or to what it records.
func Open(e Endpoint) (*Stream, error) {
	if len(e.ASIO) > 0 {
		a, rate, err := openASIO(e)
		if err != nil {
			return nil, err
		}
		return &Stream{Channels: len(e.ASIO), Rate: rate, asio: a}, nil
	}
	id, err := syscall.UTF16PtrFromString(e.ID)
	if err != nil {
		return nil, err
	}
	s := &Stream{}
	render := C.int(0)
	if e.Render {
		render = 1
	}
	if err := failed(e.Name, C.rm_open((*C.WCHAR)(unsafe.Pointer(id)), render, &s.c)); err != nil {
		return nil, err
	}
	s.Channels, s.Rate = int(s.c.channels), int(s.c.rate)
	return s, nil
}

// Read hands over every packet that has arrived, one sample per channel in
// turn. The slice is only valid during the call, and nil for silence. A device
// that plays nothing gives no packets at all. gap says that audio is missing
// between the packet before and this one.
func (s *Stream) Read(use func(samples []float32, frames int, gap bool)) error {
	if s.asio != nil {
		return s.asio.read(use)
	}
	for {
		var data *C.float
		var n C.UINT32
		var gap C.int
		if err := failed("read audio", C.rm_next(&s.c, &data, &n, &gap)); err != nil || n == 0 {
			return err
		}
		var samples []float32
		if data != nil {
			samples = unsafe.Slice((*float32)(unsafe.Pointer(data)), int(n)*s.Channels)
		}
		use(samples, int(n), gap != 0)
		if err := failed("read audio", C.rm_done(&s.c, n)); err != nil {
			return err
		}
	}
}

// Close stops listening.
func (s *Stream) Close() {
	if s.asio != nil {
		s.asio.close()
		return
	}
	C.rm_close(&s.c)
}
