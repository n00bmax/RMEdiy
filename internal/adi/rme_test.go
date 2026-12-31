package adi

import (
	"errors"
)

func (p *deadOutPort) Open() error             { return nil }
func (p *deadOutPort) Close() error            { p.closes++; return nil }
func (p *deadOutPort) IsOpen() bool            { return true }
func (p *deadOutPort) Number() int             { return 6 }
func (p *deadOutPort) String() string          { return "No Such Midi Port 6" }
func (p *deadOutPort) Underlying() interface{} { return nil }
func (p *deadOutPort) Send(data []byte) error  { p.sends++; return errStaleHandle }

var errStaleHandle = errors.New("MidiOutWinMM::sendMessage: error preparing sysex header")
