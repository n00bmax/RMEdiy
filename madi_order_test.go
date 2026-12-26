package main

import "testing"

func TestConvertersKeepTheirOrderBetweenScans(t *testing.T) {
	a := MADIDevice{ModelID: 0x41, DeviceID: 4, PortName: "Port 3"}
	b := MADIDevice{ModelID: 0x63, PortName: "Port 3"}
	for _, found := range [][]MADIDevice{{a, b}, {b, a}} {
		got, _ := mergeMADIScan(MADIScan{}, MADIScan{Devices: found})
		if got.Devices[0].ModelID != 0x41 {
			t.Errorf("found as %v, listed as %v", found, got.Devices)
		}
	}
}
