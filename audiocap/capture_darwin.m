//go:build darwin && cgo && audiocapture

// Core Audio for RMEdiy. A device's inputs are read as any recording program does.
// What it plays is read with a process tap, which macOS has since 14.2: a tap gives
// a copy of one output stream with all its channels, and an aggregate device that
// holds nothing but the tap makes it readable. Both are private to this program and
// end with it.

#import <CoreAudio/AudioHardwareTapping.h>
#import <CoreAudio/CATapDescription.h>
#import <CoreAudio/CoreAudio.h>
#import <Foundation/Foundation.h>
#include <math.h>
#include <stdlib.h>

#include "capture_darwin.h"
#include "ring.h"

struct rma_stream {
	AudioObjectID source;  // the interface
	AudioObjectID reads;   // what the audio comes from: the interface, or the aggregate
	AudioObjectID tap, aggregate;
	AudioDeviceIOProcID proc;
	double rate, expected; // the sample time the next packet should have
	int begun;
	_Atomic int wrong;     // the packets do not look as they should
	rm_ring ring;
};

static AudioObjectPropertyAddress at(AudioObjectPropertySelector what, AudioObjectPropertyScope scope) {
	AudioObjectPropertyAddress a = {what, scope, kAudioObjectPropertyElementMain};
	return a;
}

static OSStatus get(AudioObjectID of, AudioObjectPropertySelector what, AudioObjectPropertyScope scope, void *into, UInt32 size) {
	AudioObjectPropertyAddress a = at(what, scope);
	return AudioObjectGetPropertyData(of, &a, 0, NULL, &size, into);
}

// A list of objects. The caller frees it.
static AudioObjectID *objects(AudioObjectID of, AudioObjectPropertySelector what, AudioObjectPropertyScope scope, UInt32 *n) {
	AudioObjectPropertyAddress a = at(what, scope);
	UInt32 size = 0;
	*n = 0;
	if (AudioObjectGetPropertyDataSize(of, &a, 0, NULL, &size) || !size) return NULL;
	AudioObjectID *list = malloc(size);
	if (!list) return NULL;
	if (AudioObjectGetPropertyData(of, &a, 0, NULL, &size, list)) {
		free(list);
		return NULL;
	}
	*n = size / sizeof(AudioObjectID);
	return list;
}

static void text(AudioObjectID of, AudioObjectPropertySelector what, char *out, size_t n) {
	CFStringRef s = NULL;
	out[0] = 0;
	if (get(of, what, kAudioObjectPropertyScopeGlobal, &s, sizeof s) || !s) return;
	if (!CFStringGetCString(s, out, (CFIndex)n, kCFStringEncodingUTF8)) out[0] = 0;
	CFRelease(s);
}

static int is_float(const AudioStreamBasicDescription *f) {
	return f->mFormatID == kAudioFormatLinearPCM && (f->mFormatFlags & kAudioFormatFlagIsFloat) && f->mBitsPerChannel == 32;
}

int rma_list(rma_endpoint *out, int max, int *count) {
	UInt32 n = 0;
	*count = 0;
	AudioObjectID *all = objects(kAudioObjectSystemObject, kAudioHardwarePropertyDevices, kAudioObjectPropertyScopeGlobal, &n);
	if (!all) return 0;
	for (UInt32 i = 0; i < n; i++) {
		UInt32 alive = 0, kind = 0;
		rma_endpoint base = {0};
		get(all[i], kAudioDevicePropertyDeviceIsAlive, kAudioObjectPropertyScopeGlobal, &alive, sizeof alive);
		get(all[i], kAudioDevicePropertyTransportType, kAudioObjectPropertyScopeGlobal, &kind, sizeof kind);
		// An aggregate can have the name of the interface in it, and other channels.
		if (!alive || kind == kAudioDeviceTransportTypeAggregate || kind == kAudioDeviceTransportTypeAutoAggregate) continue;
		text(all[i], kAudioDevicePropertyDeviceUID, base.uid, sizeof base.uid);
		text(all[i], kAudioObjectPropertyName, base.name, sizeof base.name);
		if (!base.uid[0]) continue;
		for (int render = 0; render < 2; render++) {
			AudioObjectPropertyScope scope = render ? kAudioObjectPropertyScopeOutput : kAudioObjectPropertyScopeInput;
			UInt32 streams = 0;
			int from = *count, total = 0;
			AudioObjectID *list = objects(all[i], kAudioDevicePropertyStreams, scope, &streams);
			for (UInt32 k = 0; k < streams; k++) {
				AudioStreamBasicDescription f = {0};
				if (get(list[k], kAudioStreamPropertyVirtualFormat, kAudioObjectPropertyScopeGlobal, &f, sizeof f)) {
					total = 0;
					*count = from;
					break; // a stream of unknown size: where the next one starts is not known
				}
				// A tap has one stream. Inputs are read together.
				if (*count < max && (render || !k)) {
					rma_endpoint *e = &out[(*count)++];
					*e = base;
					e->render = render;
					e->stream = (int)k;
					e->first = total;
					e->count = (int)f.mChannelsPerFrame;
				}
				total += (int)f.mChannelsPerFrame;
			}
			free(list);
			for (int k = from; k < *count; k++) {
				out[k].total = total;
				if (!render) out[k].count = total;
			}
		}
	}
	free(all);
	return 0;
}

// Runs on the audio thread: it copies, and nothing else.
static OSStatus heard(AudioObjectID device, const AudioTimeStamp *now, const AudioBufferList *in, const AudioTimeStamp *when,
                      AudioBufferList *out, const AudioTimeStamp *due, void *mine) {
	rma_stream *s = mine;
	(void)device; (void)now; (void)due;
	// Nothing is played. The interface's own outputs are switched off for this
	// program as well (see rma_open).
	for (UInt32 i = 0; out && i < out->mNumberBuffers; i++)
		if (out->mBuffers[i].mData) memset(out->mBuffers[i].mData, 0, out->mBuffers[i].mDataByteSize);
	if (!in || !in->mNumberBuffers) return noErr;
	UInt32 channels = 0, n = UINT32_MAX;
	for (UInt32 i = 0; i < in->mNumberBuffers; i++) {
		const AudioBuffer *b = &in->mBuffers[i];
		if (!b->mNumberChannels || !b->mData) { atomic_store(&s->wrong, 1); return noErr; }
		UInt32 frames = b->mDataByteSize / (b->mNumberChannels * (UInt32)sizeof(float));
		channels += b->mNumberChannels;
		if (frames < n) n = frames;
	}
	if (channels != s->ring.channels) { atomic_store(&s->wrong, 1); return noErr; }
	if (!n) return noErr;
	int gap = 0;
	if (when && (when->mFlags & kAudioTimeStampSampleTimeValid)) {
		gap = s->begun && fabs(when->mSampleTime - s->expected) > 0.5;
		s->expected = when->mSampleTime + n;
		s->begun = 1;
	}
	uint64_t to = 0;
	if (!rm_ring_begin(&s->ring, n, gap, &to)) return noErr;
	UInt32 first = 0;
	for (UInt32 i = 0; i < in->mNumberBuffers; i++) {
		const AudioBuffer *b = &in->mBuffers[i];
		rm_ring_put(&s->ring, to, b->mData, n, first, b->mNumberChannels);
		first += b->mNumberChannels;
	}
	rm_ring_end(&s->ring, to, n);
	return noErr;
}

static AudioObjectID find(const char *uid) {
	UInt32 n = 0;
	AudioObjectID found = kAudioObjectUnknown;
	AudioObjectID *all = objects(kAudioObjectSystemObject, kAudioHardwarePropertyDevices, kAudioObjectPropertyScopeGlobal, &n);
	for (UInt32 i = 0; i < n && !found; i++) {
		char has[256];
		text(all[i], kAudioDevicePropertyDeviceUID, has, sizeof has);
		if (!strcmp(has, uid)) found = all[i];
	}
	free(all);
	return found;
}

static int tap(rma_stream *s, const char *uid, int stream, AudioStreamBasicDescription *f) {
	if (@available(macOS 14.2, *)) {
		// Every program but none: the list holds the ones to leave out.
		CATapDescription *d = [[CATapDescription alloc] initExcludingProcesses:@[]
		                                                          andDeviceUID:[NSString stringWithUTF8String:uid]
		                                                            withStream:stream];
		d.name = @"RMEdiy";
		d.privateTap = YES;
		d.muteBehavior = CATapUnmuted; // it goes on playing
		OSStatus err = AudioHardwareCreateProcessTap(d, &s->tap);
		if (!err) err = get(s->tap, kAudioTapPropertyFormat, kAudioObjectPropertyScopeGlobal, f, sizeof *f);
		NSDictionary *holder = @{
			@kAudioAggregateDeviceNameKey : @"RMEdiy",
			@kAudioAggregateDeviceUIDKey : [@"io.rmediy.tap." stringByAppendingString:NSUUID.UUID.UUIDString],
			@kAudioAggregateDeviceIsPrivateKey : @YES,
			@kAudioAggregateDeviceIsStackedKey : @NO,
			@kAudioAggregateDeviceTapListKey : @[ @{@kAudioSubTapUIDKey : d.UUID.UUIDString} ],
		};
		if (!err) err = AudioHardwareCreateAggregateDevice((CFDictionaryRef)holder, &s->aggregate);
		[d release];
		return err;
	}
	return RMA_TOO_OLD;
}

// Leaves the interface's outputs out of what this program is given. It is a
// courtesy: they would get silence.
static void listen_only(rma_stream *s) {
	AudioObjectPropertyAddress a = at(kAudioDevicePropertyIOProcStreamUsage, kAudioObjectPropertyScopeOutput);
	UInt32 size = 0;
	if (AudioObjectGetPropertyDataSize(s->reads, &a, 0, NULL, &size) || size < sizeof(AudioHardwareIOProcStreamUsage)) return;
	AudioHardwareIOProcStreamUsage *use = calloc(1, size);
	if (!use) return;
	use->mIOProc = (void *)s->proc;
	if (!AudioObjectGetPropertyData(s->reads, &a, 0, NULL, &size, use)) {
		for (UInt32 i = 0; i < use->mNumberStreams; i++) use->mStreamIsOn[i] = 0;
		AudioObjectSetPropertyData(s->reads, &a, 0, NULL, size, use);
	}
	free(use);
}

int rma_open(const char *uid, int render, int stream, int count, rma_stream **out, int *rate) {
	*out = NULL;
	rma_stream *s = calloc(1, sizeof *s);
	if (!s) return RMA_NO_MEMORY;
	s->source = find(uid);
	if (!s->source || count < 1) {
		rma_close(s);
		return RMA_CHANGED;
	}
	AudioStreamBasicDescription f = {0};
	int err = 0;
	if (render) {
		@autoreleasepool { err = tap(s, uid, stream, &f); }
		s->reads = s->aggregate;
		if (!err && (!is_float(&f) || (int)f.mChannelsPerFrame != count)) err = RMA_FORMAT;
	} else {
		UInt32 n = 0;
		AudioObjectID *list = objects(s->source, kAudioDevicePropertyStreams, kAudioObjectPropertyScopeInput, &n);
		if (!n) err = RMA_CHANGED;
		for (UInt32 i = 0; i < n && !err; i++) {
			err = get(list[i], kAudioStreamPropertyVirtualFormat, kAudioObjectPropertyScopeGlobal, &f, sizeof f);
			if (!err && !is_float(&f)) err = RMA_FORMAT;
		}
		free(list);
		s->reads = s->source;
	}
	if (!err) err = get(s->source, kAudioDevicePropertyNominalSampleRate, kAudioObjectPropertyScopeGlobal, &s->rate, sizeof s->rate);
	// A tap that runs at another rate than its device would be read wrongly.
	if (!err && render && fabs(f.mSampleRate - s->rate) > 1) err = RMA_FORMAT;
	if (!err) {
		s->ring.channels = (uint32_t)count;
		s->ring.frames = (uint32_t)(s->rate / 2);
		s->ring.data = calloc((size_t)s->ring.frames * s->ring.channels, sizeof(float));
		if (!s->ring.data) err = RMA_NO_MEMORY;
	}
	if (!err) err = AudioDeviceCreateIOProcID(s->reads, heard, s, &s->proc);
	if (!err && !render) listen_only(s);
	if (!err) err = AudioDeviceStart(s->reads, s->proc);
	if (err) {
		rma_close(s);
		return err;
	}
	*rate = (int)lround(s->rate);
	*out = s;
	return 0;
}

int rma_next(rma_stream *s, float **data, uint32_t *frames, int *gap) {
	*frames = 0;
	if (atomic_load(&s->wrong)) return RMA_FORMAT;
	*frames = rm_ring_next(&s->ring, data, gap);
	return 0;
}

void rma_done(rma_stream *s, uint32_t frames, int gap) { rm_ring_done(&s->ring, frames, gap); }

// Whether the interface is still there and runs at the rate it was opened with.
int rma_check(rma_stream *s) {
	UInt32 alive = 0;
	double rate = 0;
	if (get(s->source, kAudioDevicePropertyDeviceIsAlive, kAudioObjectPropertyScopeGlobal, &alive, sizeof alive) || !alive ||
	    get(s->source, kAudioDevicePropertyNominalSampleRate, kAudioObjectPropertyScopeGlobal, &rate, sizeof rate) || fabs(rate - s->rate) > 1)
		return RMA_CHANGED;
	return 0;
}

void rma_close(rma_stream *s) {
	if (!s) return;
	if (s->proc) {
		AudioDeviceStop(s->reads, s->proc);
		AudioDeviceDestroyIOProcID(s->reads, s->proc);
	}
	if (s->aggregate) AudioHardwareDestroyAggregateDevice(s->aggregate);
	if (s->tap) {
		if (@available(macOS 14.2, *)) AudioHardwareDestroyProcessTap(s->tap);
	}
	free(s->ring.data);
	free(s);
}
