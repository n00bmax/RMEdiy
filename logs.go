package main

import (
	"bytes"
	"log"
	"slices"
	"sync"

	"k8s.io/klog/v2"
)

// logs keeps the last messages for the terminal view, which has the screen to itself.
var logs logRing

type logRing struct {
	mu   sync.Mutex
	kept []string
	rest []byte
}

const logKeep = 500

func (l *logRing) start() {
	klog.SetOutput(l)
	log.SetOutput(l)
}

func (l *logRing) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.rest = append(l.rest, p...)
	for {
		at := bytes.IndexByte(l.rest, '\n')
		if at < 0 {
			break
		}
		l.kept = append(l.kept, string(bytes.TrimRight(l.rest[:at], "\r")))
		l.rest = l.rest[at+1:]
	}
	if over := len(l.kept) - logKeep; over > 0 {
		l.kept = slices.Delete(l.kept, 0, over)
	}
	return len(p), nil
}

func (l *logRing) lines() []string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return slices.Clone(l.kept)
}
