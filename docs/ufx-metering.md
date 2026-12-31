# Fireface UFX+ hardware metering on Windows

TotalMix FX runs a server for RME's TotalMix Remote app. It sends an RMS and a held peak for every input, playback channel and hardware output. RMEdiy can read these on the same PC. It opens no audio stream for this and changes nothing in TotalMix. See [setup](../SETUP.md#totalmixs-own-rms).

## Network Remote

The [client](../internal/tmremote/meters.go) implements the read side of an unofficial protocol. Tested with the Windows UFX+ and TotalMix FX 2.1. This is separate from Global OSC and its controller slots. No separate TotalMix Remote application needs to run.

- The host listens on TCP and UDP at the same port, normally 7009. It sends UDP replies back to that port on the client's IP, from an ephemeral source port. RMEdiy uses 127.0.0.2 for its local TCP and UDP sockets and talks to 127.0.0.1. These addresses carry level data inside the PC. No audio returns to a recording input.
- The client asks for the device list, requires an exact match to the online OSC device, then requests the initial snapshot. The first record supplies a session number. From the rest it takes snapshot names, channel names, open sends and output volumes, only to show them. While the session lasts the host reports what changes, see [live changes](totalmix-remote.md#live-changes). See the [inventory](totalmix-remote.md). No mixer state from it is applied, except the sends it reports after a Trim.
- A short heartbeat at 50 ms intervals requests meter updates. The client checks the sender IP, message type, session, lengths and row counts. Each meter packs two 12-bit fields at 0.1 dB resolution. The first is RMS and the second follows TotalMix's peak hold. RMEdiy passes the readings through without an offset.
- Each of the three rows contained 96 slots on this setup. Only discovered OSC channels with matching indices are published. The `rms` WebSocket topic carries a map such as `{"out/0":[-41.1,-34]}`, RMS first, and goes only to pages that show it. The `meters` and `holds` topics are independent of it. A one-second timeout clears the new readings. The service retries after five seconds.

**Checked against the audio.** The audio of ten channels was captured through Windows for 19 seconds beside this feed: two of playback and eight outputs with Loopback on. The peaks were equal to 0.1 dB. The RMS was 3.0 dB above the plain root mean square on all ten, which means a full scale sine reads 0 dBFS. It is an average of power with a time constant of 200 ms, which fits the audio to 0.11 dB.

**Post FX is a setting of each session.** A new session gets the levels before low cut, EQ and dynamics. RMEdiy sends the setting that RME's Remote app sends for its Post FX button, `05 5a <session> <number> 10 00` with key `0xb000001e` and the value 1.0, and TotalMix answers `09 5a <session> <number> 08 00`. From then on the levels are taken after them, as OSC's are. Seen on 30 December 2026 by passing the app's traffic through a relay. While the app was switched back and forth, a second session kept its levels before the effects, and the button in TotalMix's own window changed neither.

**Without it the feed is not taken at the same point as OSC's levels.** On the ADAT and MADI outputs and on playback the two agree. On the eight analogue outputs of the desk used here the peaks of this feed are 2 to 3 dB below OSC's. Those outputs have low cut or EQ on. The feed is taken before both: six of them were compared for 12 seconds with outputs that carry the same mix without low cut and EQ, and after allowing for the volumes RMS and held peak were equal within 0.1 dB. OSC's level is taken after them. TotalMix's own Post FX switch was on for this comparison and does not move the feed.

**The peak is the highest one of the last Peak Hold Time**, a TotalMix preference (F2, Level Meters) from 0.1 to 9.9 seconds. At the usual 2 seconds it stands still: in 8 seconds of music it moved 11 times where OSC's live peak moved 118 times. At 0.1 seconds it is a live level. Compared with the highest OSC level of the last 0.15 seconds, for 25 seconds on six channels, it was apart by 0.0 to 0.3 dB in the median.

**With a short hold time the levels come from here, otherwise from OSC.** This feed has a frame every 50 ms and a peak in it covers all the time since the last one. OSC's gaps on the same desk had a median of 40 ms and went beyond 80 to 160 ms one time in twenty. RMEdiy tells from the levels whether they are held: a held peak cannot fall right after it rose. It goes back to OSC when the hold time is made longer, when the feed stops, or when Post FX could not be set. The preference also shortens the held peaks TotalMix sends over OSC, so RMEdiy holds them itself then.

These are levels. They hold no waveform, so no spectrum, phase or true peak.

The offline tests include a fake host and malformed packet checks. To repeat the optional read-only hardware test in PowerShell on the TotalMix PC, use the exact device name from OSC. Only run one local Remote meter client on the same port at a time.

```powershell
$env:RMEDIY_TEST_REMOTE_DEVICE = 'Fireface UFX+ (1)'
go test -count=1 -v -run '^TestLocalRemote$' ./internal/tmremote
Remove-Item Env:RMEDIY_TEST_REMOTE_DEVICE
```

## Other ways that were tried

- Global OSC has no RMS. RME's table lists peak levels only, and two slots, one asked for RMS, sent the same values.
- The RME ASIO driver lists inputs and playback channels, not the outputs, and answers its metering calls with an error. RMEdiy does not use ASIO.
- Windows has the audio of playback and inputs, and of outputs with Loopback on. The [audio measurement](../SETUP.md#audio-measurement) uses that.
