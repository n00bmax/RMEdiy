// Package osc encodes and decodes the part of OSC 1.0 that RME's TotalMix FX uses: int32,
// float32 and string arguments, alone or in bundles.
//
// An address without a value is a write to TotalMix and not a question, so never send one.
package osc
