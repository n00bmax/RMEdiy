package main

import "testing"

// The model byte is the whole of a probe's address. A wrong one is not an
// error anywhere: the request goes out, no unit recognises it, and the scan
// reports an empty line - which is exactly what a missing cable looks like.
// The ADI-8 QS sat on a working MADI ring answering nothing because this
// table had it at 65h, guessed from the Premium Line block, when its manual
// gives 41h in chapter 19.1.
func TestTheModelIDsAreTheOnesRMEDocument(t *testing.T) {
	documented := map[byte]string{
		0x41: "ADI-8 QS", // ADI-8 QS manual 19.1: F0 00 20 0D 41 ...
		0x62: "ADI-642",
		0x63: "ADI-6432", // confirmed against the live unit
		0x64: "ADI-648",
		0x66: "Micstasy",
		0x67: "MADI Bridge",
	}
	for id, name := range documented {
		if got := madiModels[id]; got != name {
			t.Errorf("model %#02x should be %q, the table says %q", id, name, got)
		}
	}
	for id, name := range madiModels {
		if _, ok := documented[id]; !ok {
			t.Errorf("model %#02x is listed as %q and is not documented here", id, name)
		}
	}
	// 65h was the guess. Nothing may claim it again without a source.
	if name, ok := madiModels[0x65]; ok {
		t.Errorf("65h is back in the table as %q; it was never an RME model id", name)
	}
}

// Every named model has to be reachable by the startup pass, which sweeps
// 60h-6Fh. A model outside that block is only found if the broadcast loop
// covers the table as well as the block.
func TestEveryNamedModelIsInsideTheBlockOrSweptSeparately(t *testing.T) {
	outside := 0
	for id := range madiModels {
		if id < 0x60 || id > 0x6F {
			outside++
		}
	}
	if outside == 0 {
		t.Skip("every model is inside the block, so the extra pass is not needed")
	}
	// madiModelName must still name it, or a reply from one is reported as
	// "RME model 0x41" and nobody connects that to the unit in the rack.
	if madiModelName(0x41) != "ADI-8 QS" {
		t.Errorf("a reply from 41h is reported as %q", madiModelName(0x41))
	}
}
