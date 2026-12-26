# third_party

## gomidi-midi-v2

A copy of `gitlab.com/gomidi/midi/v2` v2.3.24 (MIT, see its LICENSE), used
through a `replace` in `go.mod`. It is unmodified except for one patch, in
`drivers/reader.go`, marked `RMEdiy patch`:

The SysEx reader copies incoming bytes into a fixed buffer and never checks
the length. A message longer than `SysExBufferSize`, or one whose closing
`F7` never arrives, writes past the end and panics on the MIDI callback
thread - where nothing can recover - and the server exits with
`index out of range [N] with length N`. The patch drops such a message and
counts it in `Reader.SysExOverflows`.

The `examples/` directory of the upstream module is left out.

When upgrading gomidi, check whether upstream has fixed this; if it has,
delete this copy and the `replace`. If not, copy the new release here and
re-apply the patch. `TestAnOversizedSysExDoesNotKillTheReader` fails
against an unpatched reader.
