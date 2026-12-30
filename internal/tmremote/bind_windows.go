package tmremote

import (
	"net"
	"syscall"
)

// TotalMix owns the wildcard socket. Reuse only on our specific local
// address. Never bind the wildcard or TotalMix's 127.0.0.1 address.
func listenConfig() net.ListenConfig {
	return net.ListenConfig{Control: func(_, _ string, raw syscall.RawConn) error {
		var optErr error
		if err := raw.Control(func(fd uintptr) {
			optErr = syscall.SetsockoptInt(syscall.Handle(fd), syscall.SOL_SOCKET, syscall.SO_REUSEADDR, 1)
		}); err != nil {
			return err
		}
		return optErr
	}}
}
