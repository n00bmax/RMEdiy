package osc_test

import (
	"fmt"

	"github.com/n00bmax/RMEdiy/pkg/osc"
)

func Example() {
	packet, _ := osc.Marshal("/output/6/volume", float32(-20))
	messages, _ := osc.ParsePacket(packet)
	for _, m := range messages {
		fmt.Println(m.Address, m.Args[0])
	}
	// Output: /output/6/volume -20
}
