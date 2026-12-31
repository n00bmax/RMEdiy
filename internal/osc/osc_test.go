package osc

import (
	"encoding/json"
	"testing"
)

func TestMarshalParseOSC(t *testing.T) {
	packet, err := Marshal("/input/0/fader", float32(-12.5))
	if err != nil {
		t.Fatalf("marshalOSC returned error: %v", err)
	}
	address, args, err := Parse(packet)
	if err != nil {
		t.Fatalf("parseOSC returned error: %v", err)
	}
	if address != "/input/0/fader" {
		t.Fatalf("address = %q, want /input/0/fader", address)
	}
	if got := args[0].(float32); got != -12.5 {
		t.Fatalf("arg = %v, want -12.5", got)
	}
}

func TestJSONArgsSupportsTypedIntegers(t *testing.T) {
	args, err := JSONArgs(json.RawMessage(`[{"type":"int","value":1}, -3.5]`))
	if err != nil {
		t.Fatalf("JSONArgs returned error: %v", err)
	}
	if _, ok := args[0].(int32); !ok {
		t.Fatalf("first arg = %T, want int32", args[0])
	}
	if _, ok := args[1].(float32); !ok {
		t.Fatalf("second arg = %T, want float32", args[1])
	}
}
