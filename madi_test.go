package main

import "testing"

// A MADI chain can loop the stream back, so our own status request returns
// byte-identical to a device answering - except for the command byte. Without
// rejecting the echo, every id in the sweep "finds" a device, which is what a
// live UFX+ actually produced.
func TestMADIEchoOfOurOwnQueryIsNotADevice(t *testing.T) {
	echo := []byte{0xF0, 0x00, 0x20, 0x0D, 0x63, 0x19, rmeStatusRequest, 0xF7}
	if device, ok := parseMADIReply(echo); ok {
		t.Errorf("an echoed query was read as %q", device.Model)
	}
}

func TestMADIValueResponseIsADevice(t *testing.T) {
	reply := []byte{0xF0, 0x00, 0x20, 0x0D, 0x63, 0x19, rmeValueResponse, 0x01, 0x02, 0xF7}
	device, ok := parseMADIReply(reply)
	if !ok {
		t.Fatal("a value response should be recognised")
	}
	if device.Model != "ADI-6432" {
		t.Errorf("model = %q, want ADI-6432", device.Model)
	}
	if device.DeviceID != 0x19 {
		t.Errorf("device id = %d, want %d", device.DeviceID, 0x19)
	}
}

// Anything that is neither a request echo nor a value response is noise.
func TestMADIOtherCommandsAreIgnored(t *testing.T) {
	for _, command := range []byte{0x00, 0x20, 0x40, 0x7F} {
		msg := []byte{0xF0, 0x00, 0x20, 0x0D, 0x63, 0x19, command, 0xF7}
		if _, ok := parseMADIReply(msg); ok {
			t.Errorf("command %#02x was read as a device", command)
		}
	}
}

// A value response carries index/value pairs after the command byte.
func TestMADIParametersAreDecoded(t *testing.T) {
	reply := []byte{
		0xF0, 0x00, 0x20, 0x0D, 0x63, 0x00, rmeValueResponse,
		0x00, 0x50, 0x01, 0x34, 0x04, 0x12, 0xF7,
	}
	device, ok := parseMADIReply(reply)
	if !ok {
		t.Fatal("expected a device")
	}
	want := map[int]int{0x00: 0x50, 0x01: 0x34, 0x04: 0x12}
	for index, value := range want {
		if device.Parameters[index] != value {
			t.Errorf("parameter %#02x = %d, want %d", index, device.Parameters[index], value)
		}
	}
	if len(device.Parameters) != len(want) {
		t.Errorf("decoded %d parameters, want %d: %#v", len(device.Parameters), len(want), device.Parameters)
	}
}
