#ifndef RMEDIY_ASIO_H
#define RMEDIY_ASIO_H

#include <stdint.h>

enum { RMS_OK, RMS_NOT_THERE, RMS_REFUSED, RMS_NO_CHANNEL, RMS_FORMAT, RMS_NO_MEMORY, RMS_BUSY, RMS_CHANGED, RMS_SLOW };

typedef struct rms_stream rms_stream;

// names holds count strings of 32 bytes each: the inputs to open, in the order wanted.
int rms_open(const char *driver, const char *names, int count, rms_stream **out, int *rate, char *said, int room);
int rms_next(rms_stream *s, float **data, uint32_t *frames, int *gap);
void rms_done(rms_stream *s, uint32_t frames, int gap);
void rms_close(rms_stream *s);

#endif
