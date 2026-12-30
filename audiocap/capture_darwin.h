// What capture_darwin.go uses of Core Audio.

#include <stdint.h>

typedef struct {
	char uid[256], name[256];
	int render;              // what it plays, as opposed to records
	int stream;              // which of the device's output streams
	int first, count, total; // its channels, and all the device has in that direction
} rma_endpoint;

typedef struct rma_stream rma_stream;

#define RMA_TOO_OLD (-1)  // macOS before 14.2
#define RMA_FORMAT (-2)   // not 32 bit float, or not the channels it said
#define RMA_CHANGED (-3)  // the device has gone or changed its sample rate
#define RMA_NO_MEMORY (-4)

int rma_list(rma_endpoint *out, int max, int *count);
int rma_open(const char *uid, int render, int stream, int count, rma_stream **out, int *rate);
int rma_next(rma_stream *s, float **data, uint32_t *frames, int *gap);
void rma_done(rma_stream *s, uint32_t frames, int gap);
int rma_check(rma_stream *s);
void rma_close(rma_stream *s);
