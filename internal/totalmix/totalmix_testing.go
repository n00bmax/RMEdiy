package totalmix

import (
	"net"

	"github.com/n00bmax/RMEdiy/internal/config"
	"github.com/n00bmax/RMEdiy/internal/tmremote"
)

// What the tests of other packages need to play a TotalMix. Nothing else calls these.

func (s *Service) TestConfig() *config.TotalMixConfig { return &s.cfg }

// TestFeed is a message from TotalMix.
func (s *Service) TestFeed(address string, args []interface{}) { s.recordOSC(address, args) }

func (s *Service) TestOnline(on bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.online = on
}

func (s *Service) TestForget(address string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.controls, address)
}

func (s *Service) TestDevice(name string) { s.device = name }
func (s *Service) TestAnswered(yes bool)  { s.refreshAnswered.Store(yes) }
func (s *Service) TestUncertain(yes bool) { s.snapshotLoaded.Store(yes) }
func (s *Service) TestLevels()            { s.levelMessages.Add(1) }

// TestConn sets where writes go, and gives what it was.
func (s *Service) TestConn(conn *net.UDPConn) (was *net.UDPConn) {
	was, s.conn = s.conn, conn
	return was
}

// TestState is what the Network Remote would have told.
func (s *Service) TestState(device string, st tmremote.State) { s.keepRemoteState(device, st) }

// NewTest is a mixer with four channels in each row.
func NewTest(mode string) *Service {
	return New(config.TotalMixConfig{Enabled: true, Mode: mode, InputCount: 4, PlaybackCount: 4, OutputCount: 4})
}

// TestDesks makes these the running mixers, and gives a function that puts back the others.
func TestDesks(desks ...*Service) func() {
	set := func(main *Service, all []*Service) (*Service, []*Service) {
		totalMixesMu.Lock()
		defer totalMixesMu.Unlock()
		wasMain, wasAll := Main, totalMixes
		Main, totalMixes = main, all
		return wasMain, wasAll
	}
	main, all := set(desks[0], desks)
	return func() { set(main, all) }
}

// TestForgetLevels empties the history of levels.
func TestForgetLevels() {
	levelPast.mu.Lock()
	defer levelPast.mu.Unlock()
	levelPast.rows = nil
}
