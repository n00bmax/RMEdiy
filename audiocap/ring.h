// A ring for one writer, the thread that macOS runs for the audio, and one
// reader. Nothing in it waits or allocates, because that thread must not.

#ifndef RMEDIY_RING_H
#define RMEDIY_RING_H

#include <stdatomic.h>
#include <stdint.h>
#include <string.h>

typedef struct {
	float *data;
	uint32_t channels, frames;     // frames is the size
	_Atomic uint64_t wrote, taken; // frames since the start
	_Atomic uint64_t gap_at;       // 1 + where audio is missing, 0 for nowhere
	int owes_gap;                  // the writer's: something was dropped before what comes next
} rm_ring;

// Makes room for a packet and says where it starts. A full ring drops the packet
// and remembers the loss. So does a loss while the one before is still unread.
static inline int rm_ring_begin(rm_ring *r, uint32_t n, int gap, uint64_t *at) {
	uint64_t wrote = atomic_load_explicit(&r->wrote, memory_order_relaxed);
	uint64_t taken = atomic_load_explicit(&r->taken, memory_order_acquire);
	if (gap) r->owes_gap = 1;
	if (n > r->frames - (wrote - taken) ||
	    (r->owes_gap && atomic_load_explicit(&r->gap_at, memory_order_acquire))) {
		r->owes_gap = 1;
		return 0;
	}
	*at = wrote;
	return 1;
}

// Writes some neighbouring channels of the packet: count of them, from first on.
static inline void rm_ring_put(rm_ring *r, uint64_t at, const float *from, uint32_t n, uint32_t first, uint32_t count) {
	for (uint32_t i = 0; i < n; i++)
		memcpy(r->data + ((at + i) % r->frames) * r->channels + first, from + (uint64_t)i * count, count * sizeof(float));
}

static inline void rm_ring_end(rm_ring *r, uint64_t at, uint32_t n) {
	if (r->owes_gap) {
		atomic_store_explicit(&r->gap_at, at + 1, memory_order_release);
		r->owes_gap = 0;
	}
	atomic_store_explicit(&r->wrote, at + n, memory_order_release);
}

// The next stretch that lies in one piece. It ends where audio is missing, so that
// a gap is always before the first frame of a stretch.
static inline uint32_t rm_ring_next(rm_ring *r, float **data, int *gap) {
	uint64_t taken = atomic_load_explicit(&r->taken, memory_order_relaxed);
	uint64_t wrote = atomic_load_explicit(&r->wrote, memory_order_acquire);
	uint64_t gap_at = atomic_load_explicit(&r->gap_at, memory_order_acquire);
	uint64_t n = wrote - taken, to_end = r->frames - taken % r->frames;
	*gap = 0;
	if (!n) return 0;
	if (gap_at) {
		if (gap_at - 1 == taken) *gap = 1;
		else if (gap_at - 1 - taken < n) n = gap_at - 1 - taken;
	}
	*data = r->data + (taken % r->frames) * r->channels;
	return (uint32_t)(n < to_end ? n : to_end);
}

static inline void rm_ring_done(rm_ring *r, uint32_t n, int gap) {
	atomic_fetch_add_explicit(&r->taken, n, memory_order_release);
	if (gap) atomic_store_explicit(&r->gap_at, 0, memory_order_release);
}

#endif
