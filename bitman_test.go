package main

import "testing"

func TestSetCurrentStatusMapInitializesNewAddress(t *testing.T) {
	CurrentDeviceStatusMap = map[int]map[int]int{}

	SetCurrentStatusMap(map[int]map[int]int{0: {2: 1}})

	if CurrentDeviceStatusMap[0][2] != 1 {
		t.Fatalf("expected status map to be initialized, got %#v", CurrentDeviceStatusMap)
	}
}
