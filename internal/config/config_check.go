package config

import (
	"fmt"
	"math"
	"net"
	"net/url"
	"strconv"
	"strings"
)

// checkConfig refuses settings that RMEdiy could not start with, or that would
// leave a part of it silent. It names the setting the way config.yaml does. It
// runs before anything is saved, because a bad port is otherwise found out at
// the next start, when there is no page left to correct it on.
func Check(next Config) error {
	server := next.Rmediator
	if port, err := strconv.Atoi(server.Port); err != nil || port < 1 || port > 65535 {
		return fmt.Errorf("device.server.port: %q is not a port from 1 to 65535", server.Port)
	}
	if strings.ContainsAny(server.IP, " /") || (strings.Contains(server.IP, ":") && net.ParseIP(strings.Trim(server.IP, "[]")) == nil) {
		return fmt.Errorf("device.server.ip: %q is not an address", server.IP)
	}
	switch next.Auth.Mode {
	case "", AuthModeOpen, AuthModeAPIKey, AuthModeForward, AuthModeOIDC:
	default:
		return fmt.Errorf("auth.mode: %q is not open, apikey, forward or oidc", next.Auth.Mode)
	}

	seen := map[string]bool{}
	for _, unit := range next.Network.Units {
		host, err := DeviceAddress(unit)
		if err != nil {
			return fmt.Errorf("network.units: %w", err)
		}
		if seen[host] {
			return fmt.Errorf("network.units: %q is there twice", unit)
		}
		seen[host] = true
	}

	ids, listeners := map[string]bool{}, map[int]string{}
	for i, host := range next.TotalMix {
		at := "totalmix"
		if len(next.TotalMix) > 1 {
			at = fmt.Sprintf("totalmix[%d]", i)
		}
		if host.ID != "" && ids[host.ID] {
			return fmt.Errorf("%s.id: %q is used twice", at, host.ID)
		}
		ids[host.ID] = true
		switch host.Mode {
		case "", TotalMixModeGlobal, TotalMixModeClassic:
		default:
			return fmt.Errorf("%s.mode: %q is not global or classic", at, host.Mode)
		}
		for _, n := range []struct {
			name  string
			value int
			most  int
		}{
			{"port", host.Port, 65535},
			{"listen_port", host.ListenPort, 65535},
			{"hold_listen_port", host.HoldListenPort, 65535},
			{"rms_port", host.RMSPort, 65535},
			{"meter_interval", host.MeterInterval, 60000},
			{"offline_after", host.OfflineAfter, 86400},
			{"max_channels", host.MaxChannels, 4096},
			{"max_controls", host.MaxControls, 10000000},
		} {
			if n.value < 0 || n.value > n.most {
				return fmt.Errorf("%s.%s: %d is not from 0 to %d", at, n.name, n.value, n.most)
			}
		}
		if !host.Enabled {
			continue
		}
		// host is a copy, so the defaults are only for this comparison.
		host.ApplyDefaults()
		for _, l := range []struct {
			name string
			port int
		}{{"listen_port", host.ListenPort}, {"hold_listen_port", host.HoldListenPort}} {
			if l.port == 0 {
				continue
			}
			name := at + "." + l.name
			if other, taken := listeners[l.port]; taken {
				return fmt.Errorf("%s: %d is already %s", name, l.port, other)
			}
			listeners[l.port] = name
		}
	}

	if next.Limits.Enabled {
		for _, l := range []struct {
			name    string
			db      float64
			lowest  float64
			highest float64
		}{
			{"limits.outputs_db", next.Limits.OutputsDB, -65, 6},
			{"limits.adi_db", next.Limits.ADIDB, -114.5, 6},
		} {
			if math.IsNaN(l.db) || l.db < l.lowest || l.db > l.highest {
				return fmt.Errorf("%s: %g is not from %g to %g dB", l.name, l.db, l.lowest, l.highest)
			}
		}
	}
	return nil
}

// DeviceAddress checks what the user typed and gives the address to call. Only a host, with a
// port if needed, is taken.
func DeviceAddress(text string) (string, error) {
	host := strings.TrimSuffix(strings.TrimPrefix(strings.TrimSpace(text), "http://"), "/")
	u, err := url.Parse("http://" + host)
	if err != nil || u.Host == "" || u.Host != host || u.Hostname() == "" {
		return "", fmt.Errorf("%q is not an address such as avbtool.local or 172.20.0.1", text)
	}
	if ip := net.ParseIP(u.Hostname()); ip != nil && (ip.IsUnspecified() || ip.IsMulticast()) {
		return "", fmt.Errorf("%q is not the address of one device", text)
	}
	return host, nil
}
