//go:build race

package audio

// The race detector makes calculations many times slower.
const withRaceDetector = true
