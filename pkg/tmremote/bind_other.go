//go:build !windows

package tmremote

import "net"

func listenConfig() net.ListenConfig { return net.ListenConfig{} }
