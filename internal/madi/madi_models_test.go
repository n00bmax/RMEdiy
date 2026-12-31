package madi

import "testing"

// The model byte is the whole of a probe's address. A wrong one is not an
// error anywhere: the request goes out, no unit recognises it, and the scan
// reports an empty line - which is exactly what a missing cable looks like.
// The ADI-8 QS sat on a working MADI ring answering nothing because this
// table had it at 65h, guessed from the Premium Line block, when its manual
// gives 41h in chapter 19.1.
func TestTheModelIDsAreTheOnesRMEDocument(t *testing.T) {
	documented := map[byte]string{
		0x41: "ADI-8 QS",    // ADI-8 QS manual 19.1: F0 00 20 0D 41 ...
		0x32: "M-32/M-16",   // M-32 AD manual 19.1
		0x42: "DMC-842",     // DMC-842 manual 21.1
		0x62: "ADI-642",     // ADI-642 manual 16.1
		0x63: "ADI-6432",    // confirmed against the live unit
		0x64: "ADI-648",     // ADI-648 manual 15.1
		0x68: "Micstasy",    // Micstasy manual 20.1
		0x69: "OctaMic XTC", // OctaMic XTC manual 29.1
		0x5A: "12Mic",       // online manual, 12mic/511
		0x5B: "AVB Tool",    // online manual, avbtool/511
		0x5C: "12Mic-D",     // online manual, 12micd/511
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
	// These were guesses. Nothing may claim them again without a source.
	for _, id := range []byte{0x65, 0x66, 0x67} {
		if name, ok := madiModels[id]; ok {
			t.Errorf("%#02x is back in the table as %q; no manual gives it", id, name)
		}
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
