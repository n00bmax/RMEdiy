// Package converters says in words what the settings of RME's MADI converters mean. Decode
// takes the numbers from a unit's SysEx status reply (command 30h), as its manual's MIDI
// chapter lists them, and gives facts, lamps, sockets and tables.
//
// Only the ADI-6432 and the ADI-8 QS have been tested on hardware. The others follow their
// manuals.
package converters
