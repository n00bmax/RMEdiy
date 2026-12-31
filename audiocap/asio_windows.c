//go:build windows && amd64 && cgo && audiocapture

// Reads an ASIO driver's inputs. It takes the sample rate and the buffer size that are set
// and never changes them, and it opens no outputs. The declarations below are written from
// the published interface: a COM object with the methods in this order.

#define COBJMACROS
#include <windows.h>
#include <stdio.h>
#include <stdlib.h>
#include "asio_windows.h"
#include "ring.h"

typedef struct { long input, channel; void *half[2]; } rms_buffer;
typedef struct { long channel, input, active, group, type; char name[32]; } rms_info;
typedef struct { unsigned long hi, lo; } rms_64;
typedef struct {
	void (*swap)(long half, long direct);
	void (*rate)(double rate);
	long (*message)(long what, long value, void *data, double *more);
	void *(*swap_timed)(void *time, long half, long direct);
} rms_calls;

typedef struct rms_driver rms_driver;
typedef struct {
	HRESULT (*query)(rms_driver *, const IID *, void **);
	ULONG (*addref)(rms_driver *);
	ULONG (*release)(rms_driver *);
	long (*init)(rms_driver *, void *window);
	void (*name)(rms_driver *, char *);
	long (*version)(rms_driver *);
	void (*trouble)(rms_driver *, char *);
	long (*start)(rms_driver *);
	long (*stop)(rms_driver *);
	long (*channels)(rms_driver *, long *in, long *out);
	long (*latencies)(rms_driver *, long *in, long *out);
	long (*size)(rms_driver *, long *min, long *max, long *preferred, long *step);
	long (*can_rate)(rms_driver *, double);
	long (*get_rate)(rms_driver *, double *);
	long (*set_rate)(rms_driver *, double);
	long (*clocks)(rms_driver *, void *, long *);
	long (*set_clock)(rms_driver *, long);
	long (*position)(rms_driver *, rms_64 *samples, rms_64 *time);
	long (*info)(rms_driver *, rms_info *);
	long (*create)(rms_driver *, rms_buffer *, long count, long size, rms_calls *);
	long (*dispose)(rms_driver *);
	long (*panel)(rms_driver *);
	long (*future)(rms_driver *, long, void *);
	long (*ready)(rms_driver *);
} rms_methods;
struct rms_driver { rms_methods *is; };

enum { AS_INT32 = 18, AS_FLOAT32 = 19 };

struct rms_stream {
	char driver[128], said[128];
	char *names;
	int count, rate, result;
	rms_driver *is;
	rms_buffer *buffers;
	int type;
	long size;
	uint64_t at;
	int placed;
	rm_ring ring;
	atomic_int changed, lost;
	HANDLE thread, opened, stop;
	ULONGLONG heard; // when the reader last got something
};

// The driver's calls carry nothing that says whose they are, so there is one stream at a time.
static _Atomic(rms_stream *) now_open;
// Set from before the driver is loaded until after it is released.
static atomic_int taken;

static void on_swap(long half, long direct) {
	rms_stream *s = atomic_load(&now_open);
	rms_64 at, time;
	uint64_t to;
	int gap = 0;
	(void)direct;
	if (!s || half < 0 || half > 1) return;
	gap = atomic_exchange(&s->lost, 0);
	if (s->is->is->position(s->is, &at, &time) == 0) {
		uint64_t is = ((uint64_t)at.hi << 32) | at.lo;
		if (s->placed && is != s->at + (uint64_t)s->size) gap = 1;
		s->at = is;
		s->placed = 1;
	}
	if (!rm_ring_begin(&s->ring, (uint32_t)s->size, gap, &to)) return;
	for (int c = 0; c < s->count; c++) {
		const void *from = s->buffers[c].half[half];
		for (long i = 0; i < s->size; i++) {
			float *out = s->ring.data + ((to + (uint64_t)i) % s->ring.frames) * s->ring.channels + c;
			*out = s->type == AS_INT32 ? (float)(((const int32_t *)from)[i] / 2147483648.0) : ((const float *)from)[i];
		}
	}
	rm_ring_end(&s->ring, to, (uint32_t)s->size);
}

static void *on_swap_timed(void *time, long half, long direct) {
	on_swap(half, direct);
	return time;
}

static void on_rate(double rate) {
	rms_stream *s = atomic_load(&now_open);
	if (s && (int)rate != s->rate) atomic_store(&s->changed, 1);
}

static long on_message(long what, long value, void *data, double *more) {
	rms_stream *s = atomic_load(&now_open);
	(void)data;
	(void)more;
	switch (what) {
	case 1: // is this one understood?
		return value == 2 || value == 3 || value == 5 || value == 6 || value == 15;
	case 2: // the version of ASIO
		return 2;
	case 3: // everything has to be opened anew, for another buffer size for example
		if (s) atomic_store(&s->changed, 1);
		return 1;
	case 5: // out of step
	case 15: // overload
		if (s) atomic_store(&s->lost, 1);
		return 1;
	case 6: // other latencies, which play no part here
		return 1;
	}
	return 0;
}

static rms_calls calls = {on_swap, on_rate, on_message, on_swap_timed};

static int class_of(const char *driver, CLSID *id) {
	char path[200];
	WCHAR text[64];
	DWORD room = sizeof(text);
	if (snprintf(path, sizeof(path), "SOFTWARE\\ASIO\\%s", driver) >= (int)sizeof(path)) return 0;
	WCHAR wide[200];
	if (!MultiByteToWideChar(CP_UTF8, 0, path, -1, wide, 200)) return 0;
	if (RegGetValueW(HKEY_LOCAL_MACHINE, wide, L"CLSID", RRF_RT_REG_SZ, NULL, text, &room)) return 0;
	return SUCCEEDED(CLSIDFromString(text, id));
}

static int begin(rms_stream *s) {
	CLSID id;
	long in = 0, out = 0, min, max, step;
	double rate = 0;
	if (!class_of(s->driver, &id)) return RMS_NOT_THERE;
	if (FAILED(CoCreateInstance(&id, NULL, CLSCTX_INPROC_SERVER, &id, (void **)&s->is)) || !s->is) return RMS_NOT_THERE;
	if (!s->is->is->init(s->is, NULL)) {
		char text[256] = "";
		s->is->is->trouble(s->is, text);
		text[255] = 0;
		lstrcpynA(s->said, text, sizeof(s->said));
		return RMS_REFUSED;
	}
	if (s->is->is->channels(s->is, &in, &out) || s->is->is->size(s->is, &min, &max, &s->size, &step) ||
	    s->is->is->get_rate(s->is, &rate))
		return RMS_REFUSED;
	if (s->size <= 0 || s->size > 1 << 16 || rate < 1) return RMS_FORMAT;
	s->rate = (int)rate;
	if (!(s->buffers = calloc(s->count, sizeof(rms_buffer)))) return RMS_NO_MEMORY;
	for (int c = 0; c < s->count; c++) s->buffers[c].channel = -1;
	for (long n = 0; n < in; n++) {
		rms_info i = {.channel = n, .input = 1};
		if (s->is->is->info(s->is, &i)) return RMS_REFUSED;
		i.name[31] = 0;
		for (int c = 0; c < s->count; c++) {
			if (strcmp(i.name, s->names + c * 32)) continue;
			if ((i.type != AS_INT32 && i.type != AS_FLOAT32) || (s->type && s->type != i.type)) return RMS_FORMAT;
			s->type = i.type;
			s->buffers[c].input = 1;
			s->buffers[c].channel = n;
		}
	}
	for (int c = 0; c < s->count; c++)
		if (s->buffers[c].channel < 0) {
			lstrcpynA(s->said, s->names + c * 32, 32);
			return RMS_NO_CHANNEL;
		}
	s->ring.channels = s->count;
	s->ring.frames = s->rate / 2 > s->size * 4 ? s->rate / 2 : s->size * 4;
	if (!(s->ring.data = calloc((size_t)s->ring.frames * s->count, sizeof(float)))) return RMS_NO_MEMORY;
	atomic_store(&now_open, s);
	if (s->is->is->create(s->is, s->buffers, s->count, s->size, &calls)) {
		free(s->buffers);
		s->buffers = NULL; // nothing to dispose of
		return RMS_REFUSED;
	}
	return s->is->is->start(s->is) ? RMS_REFUSED : RMS_OK;
}

// The driver is made, used and released on one thread with a message loop, as it was
// written for.
static DWORD WINAPI host(void *with) {
	rms_stream *s = with;
	HRESULT com = CoInitializeEx(NULL, COINIT_APARTMENTTHREADED);
	s->result = begin(s);
	int fine = s->result == RMS_OK;
	SetEvent(s->opened);
	while (fine && MsgWaitForMultipleObjects(1, &s->stop, FALSE, INFINITE, QS_ALLINPUT) == WAIT_OBJECT_0 + 1) {
		MSG m;
		while (PeekMessageW(&m, NULL, 0, 0, PM_REMOVE)) {
			TranslateMessage(&m);
			DispatchMessageW(&m);
		}
	}
	if (s->is) {
		if (fine) s->is->is->stop(s->is);
		if (s->buffers && s->ring.data) s->is->is->dispose(s->is);
		s->is->is->release(s->is);
	}
	atomic_store(&now_open, NULL);
	if (SUCCEEDED(com)) CoUninitialize();
	atomic_store(&taken, 0);
	return 0;
}

static void drop(rms_stream *s) {
	if (s->thread) CloseHandle(s->thread);
	if (s->opened) CloseHandle(s->opened);
	if (s->stop) CloseHandle(s->stop);
	free(s->ring.data);
	free(s->buffers);
	free(s->names);
	free(s);
}

int rms_open(const char *driver, const char *names, int count, rms_stream **out, int *rate, char *said, int room) {
	int nobody = 0;
	*out = NULL;
	if (!atomic_compare_exchange_strong(&taken, &nobody, 1)) return RMS_BUSY;
	rms_stream *s = calloc(1, sizeof(*s));
	if (!s) {
		atomic_store(&taken, 0);
		return RMS_NO_MEMORY;
	}
	lstrcpynA(s->driver, driver, sizeof(s->driver));
	s->count = count;
	s->names = malloc((size_t)count * 32);
	s->opened = CreateEventW(NULL, TRUE, FALSE, NULL);
	s->stop = CreateEventW(NULL, TRUE, FALSE, NULL);
	if (s->names && s->opened && s->stop) {
		memcpy(s->names, names, (size_t)count * 32);
		s->thread = CreateThread(NULL, 0, host, s, 0, NULL);
	}
	if (!s->thread) {
		drop(s);
		atomic_store(&taken, 0);
		return RMS_NO_MEMORY;
	}
	// A driver that hangs keeps its thread and its memory. Freeing them would be worse.
	if (WaitForSingleObject(s->opened, 10000) != WAIT_OBJECT_0) {
		SetEvent(s->stop);
		return RMS_SLOW;
	}
	int result = s->result;
	if (result != RMS_OK) {
		lstrcpynA(said, s->said, room);
		if (WaitForSingleObject(s->thread, 10000) == WAIT_OBJECT_0) drop(s);
		return result;
	}
	s->heard = GetTickCount64();
	*rate = s->rate;
	*out = s;
	return RMS_OK;
}

int rms_next(rms_stream *s, float **data, uint32_t *frames, int *gap) {
	if (atomic_load(&s->changed)) return RMS_CHANGED;
	*frames = rm_ring_next(&s->ring, data, gap);
	ULONGLONG now = GetTickCount64();
	if (*frames) s->heard = now;
	else if (now - s->heard > 3000) return RMS_CHANGED; // the driver has stopped calling
	return RMS_OK;
}

void rms_done(rms_stream *s, uint32_t frames, int gap) { rm_ring_done(&s->ring, frames, gap); }

void rms_close(rms_stream *s) {
	if (!s) return;
	SetEvent(s->stop);
	if (WaitForSingleObject(s->thread, 10000) == WAIT_OBJECT_0) drop(s);
}
