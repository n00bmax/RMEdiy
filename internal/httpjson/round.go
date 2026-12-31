package httpjson

import (
	"math"
)

// round1 keeps a rate readable: these are measurements, not identities, and
// a figure like 20.766666666666666 invites a precision that is not there.
func Round1(v float64) float64 {
	return math.Round(v*10) / 10
}
