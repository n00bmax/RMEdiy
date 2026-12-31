package main

import (
	"net/http"
	"sync"
	"time"

	"github.com/julienschmidt/httprouter"
	"github.com/n00bmax/RMEdiy/internal/httpjson"
)

// When each device started and stopped answering, since RMEdiy started. It
// reads the device list, so a new kind of device needs nothing here.

const (
	connectionEvery = 2 * time.Second
	connectionsKept = 200
	// A step of the clock this long between two looks means nothing ran in
	// between: the computer slept.
	connectionSleep = 30 * time.Second
)

type ConnectionEvent struct {
	At   time.Time `json:"at"`
	Name string    `json:"name"`
	// Up is whether it answers from here on.
	Up bool `json:"up"`
	// Seconds is how long the state before this one lasted, 0 when unknown.
	Seconds int `json:"seconds,omitempty"`
	// Slept marks the computer itself waking; Seconds is then the sleep.
	Slept bool `json:"slept,omitempty"`
}

type connectionLog struct {
	mu     sync.Mutex
	events []ConnectionEvent
	since  map[string]connectionState
	looked time.Time
}

type connectionState struct {
	name string
	up   bool
	at   time.Time
}

var connections connectionLog

func (l *connectionLog) add(e ConnectionEvent) {
	l.events = append(l.events, e)
	if extra := len(l.events) - connectionsKept; extra > 0 {
		l.events = append([]ConnectionEvent(nil), l.events[extra:]...)
	}
}

// look compares the devices with the last time. now is wall time: the
// monotonic clock may stand still while the computer sleeps.
func (l *connectionLog) look(devices []DeviceEntry, now time.Time) {
	now = now.Round(0)
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.since == nil {
		l.since = map[string]connectionState{}
	}
	if gap := now.Sub(l.looked); !l.looked.IsZero() && gap > connectionSleep {
		l.add(ConnectionEvent{At: now, Name: "This computer", Up: true, Slept: true, Seconds: int(gap.Seconds())})
	}
	l.looked = now
	listed := map[string]bool{}
	for _, d := range devices {
		listed[d.ID] = true
		l.set(d.ID, d.Name, d.Online, now)
	}
	for id, was := range l.since {
		if !listed[id] {
			l.set(id, was.name, false, now)
		}
	}
}

func (l *connectionLog) set(id, name string, up bool, now time.Time) {
	was, known := l.since[id]
	if known && was.up == up || !known && !up {
		return // unchanged, or never heard from
	}
	e := ConnectionEvent{At: now, Name: name, Up: up}
	if known {
		e.Seconds = int(now.Sub(was.at).Seconds())
	}
	if !up {
		e.Name = was.name // a device that is gone may have lost its name
	}
	l.since[id] = connectionState{name: e.Name, up: up, at: now}
	l.add(e)
}

// list is the events, newest first.
func (l *connectionLog) list() []ConnectionEvent {
	l.mu.Lock()
	defer l.mu.Unlock()
	out := make([]ConnectionEvent, 0, len(l.events))
	for i := len(l.events) - 1; i >= 0; i-- {
		out = append(out, l.events[i])
	}
	return out
}

// StartConnectionLog watches the devices for the life of the process.
func StartConnectionLog() {
	go func() {
		for {
			connections.look(Devices(), time.Now())
			time.Sleep(connectionEvery)
		}
	}()
}

// APIConnections lists when each device started and stopped answering.
func APIConnections(w http.ResponseWriter, _ *http.Request, _ httprouter.Params) {
	httpjson.Write(w, http.StatusOK, map[string]interface{}{"events": connections.list()})
}
