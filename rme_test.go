package main

import (
	"errors"
	"testing"
	"time"
)

/* Windows invalidates a MIDI handle across sleep and rtmidi only notices on
 * the next write, so the port has to be reopened - and reopened by name,
 * because the index gomidi appends to every name moves when Windows rebuilds
 * the device list, which is exactly what a wake does.
 *
 * Reproduced on the live rig: after a sleep/wake cycle every send failed with
 * "MidiOutWinMM::sendMessage: error preparing sysex header" and kept failing,
 * so the console served the shadow state captured before the machine slept
 * and every write silently went nowhere.
 */
func TestReopeningFindsThePortAtItsNewIndex(t *testing.T) {
	// The same device, four slots earlier, which is what a rebuilt Windows
	// device list looks like.
	names := []string{
		"Microsoft GS Wavetable Synth 0",
		"UFX+ Midi Port 1 1",
		"ADI-2 Pro Midi Port 1 2",
	}
	if at := matchOutPortName("ADI-2 Pro Midi Port 1 6", names); at != 2 {
		t.Fatalf("matchOutPortName = %d, want 2 (the ADI-2 at its new index)", at)
	}
}

func TestReopeningRefusesAnUnrelatedPort(t *testing.T) {
	// The ADI-2 is gone. There must be no positional fallback: a wavetable
	// synth accepts SysEx and discards it, so pairing with one looks exactly
	// like a working port while every write goes nowhere.
	names := []string{"Microsoft GS Wavetable Synth 0", "UFX+ Midi Port 1 1"}
	if at := matchOutPortName("ADI-2 Pro Midi Port 1 6", names); at != -1 {
		t.Fatalf("matchOutPortName = %d, want -1; it picked %q", at, names[at])
	}
	if at := matchOutPortName("", names); at != -1 {
		t.Fatalf("an empty name matched index %d", at)
	}
}

/* A port whose handle has gone stale: every send fails, which is what
 * "error preparing sysex header" is. Its name matches no real device, so the
 * reopen that follows cannot find anything either - exactly the state the
 * process is in after a wake with the ADI-2 unplugged. */
type deadOutPort struct {
	closes int
	sends  int
}

func (p *deadOutPort) Open() error             { return nil }
func (p *deadOutPort) Close() error            { p.closes++; return nil }
func (p *deadOutPort) IsOpen() bool            { return true }
func (p *deadOutPort) Number() int             { return 6 }
func (p *deadOutPort) String() string          { return "No Such Midi Port 6" }
func (p *deadOutPort) Underlying() interface{} { return nil }
func (p *deadOutPort) Send(data []byte) error  { p.sends++; return errStaleHandle }

var errStaleHandle = errors.New("MidiOutWinMM::sendMessage: error preparing sysex header")

func TestTheReopenBackoffStopsAFailingPortHammering(t *testing.T) {
	/* A device that is genuinely unplugged fails the send, fails the reopen,
	 * and without a backoff does both again on every poll - two rtmidi errors
	 * on stderr every five seconds for the life of the process, which buries
	 * the one line saying what happened. */
	savedNow, savedAt, savedOut := adiNow, adiReopenAt, out
	t.Cleanup(func() { adiNow, adiReopenAt, out = savedNow, savedAt, savedOut })

	base := time.Date(2026, 12, 23, 10, 0, 0, 0, time.UTC)
	clock := base
	adiNow = func() time.Time { return clock }

	dead := &deadOutPort{}
	out = dead
	adiReopenAt = time.Time{}

	// First failure: allowed to try a reopen, which closes the dead port.
	if err := adiSend([]byte{0xF0, 0xF7}); err == nil {
		t.Fatal("a send on a stale handle should fail")
	}
	if dead.closes != 1 {
		t.Fatalf("the first failure made %d reopen attempts, want 1", dead.closes)
	}

	// Four more polls inside the window: refused before the port is touched.
	for i := 0; i < 4; i++ {
		clock = clock.Add(time.Second)
		out = dead
		if err := adiSend([]byte{0xF0, 0xF7}); err == nil {
			t.Fatal("a send inside the backoff window should still fail")
		}
	}
	if dead.closes != 1 {
		t.Fatalf("the backoff let %d reopens through in its window, want 1 - "+
			"an unplugged device would log two rtmidi errors every poll", dead.closes)
	}

	// Past the window: tried again, so a device that comes back is found.
	clock = clock.Add(adiReopenGap)
	out = dead
	if err := adiSend([]byte{0xF0, 0xF7}); err == nil {
		t.Fatal("a send after the window should still fail with no device")
	}
	if dead.closes != 2 {
		t.Fatalf("after the window the reopen count is %d, want 2 - the backoff "+
			"never expires, so a device that comes back is never retried", dead.closes)
	}
}
func TestReopeningNeedsAPortToReadTheNameFrom(t *testing.T) {
	// The name is read off the live port before it is closed, so there is
	// nothing to re-resolve when no port was ever open. Returning an error
	// here is what keeps the caller from opening index 0 as a fallback.
	saved := out
	t.Cleanup(func() { out = saved })
	out = nil
	if _, err := reopenADIOut(); err == nil {
		t.Fatal("reopening with no port open should fail rather than guess")
	}
}

func TestADeafListenerIsNoticedButNotAtStartup(t *testing.T) {
	/* A dead input handle is silent: unlike a failed send it logs nothing, so
	 * the only evidence is that requests go out and nothing comes back. The
	 * trap is the startup case - nothing has ever arrived then either, and
	 * treating that as deaf restarts the listener on every poll forever,
	 * which is how the first version behaved. */
	savedLast := adiLastUpdate()
	t.Cleanup(func() {
		statusMu.Lock()
		lastUpdate = savedLast
		statusMu.Unlock()
	})

	now := time.Date(2026, 12, 23, 10, 0, 0, 0, time.UTC)
	window := 30 * time.Second

	statusMu.Lock()
	lastUpdate = time.Time{}
	statusMu.Unlock()
	if adiListenerLooksDeaf(now, window) {
		t.Fatal("a listener that has never had a reply is starting up, not deaf")
	}

	statusMu.Lock()
	lastUpdate = now.Add(-window / 2)
	statusMu.Unlock()
	if adiListenerLooksDeaf(now, window) {
		t.Fatal("a reply inside the window must not count as deaf; one dropped " +
			"poll would otherwise restart the listener")
	}

	statusMu.Lock()
	lastUpdate = now.Add(-window - time.Second)
	statusMu.Unlock()
	if !adiListenerLooksDeaf(now, window) {
		t.Fatal("no reply for longer than the window is exactly the wake case " +
			"and must be noticed")
	}
}
