# TotalMix Network Remote coverage

Observed on a Fireface UFX+ with TotalMix FX 2.1 on Windows, 29 December 2026. This is an unofficial map of one configuration. Record counts, channel counts and slot assignments may change with the device, sample rate, layout or host version.

## What RMEdiy uses

[The local client](../internal/tmremote/meters.go) matches the OSC device against the Remote device list, requests the initial mixer state and reads the session ID from its first record. It then requests RMS and held peaks over UDP. From the same state it [decodes](../internal/tmremote/state.go) the names of the snapshots, layouts and presets, channel names, output volumes and open sends. [The service](../totalmix_hidden.go) lists the open sends of channels that OSC leaves out, in Setup. Renamed slots and moved faders follow live. While a page is open the state is read again every five minutes for a [comparison](../totalmix_remote_check.go) of all open levels with OSC. A level that differs in two readings two seconds apart makes RMEdiy send `/sendall`, at most every half hour. Nothing from it is applied to the mixer. Controls, write permissions and liveness still come through OSC. See the [meter measurements](ufx-metering.md#network-remote).

## What the initial state adds

I compared the local `?t=all` response with RMEdiy's `GET /api/totalmix/controls` while the same desk was online. No mixer controls were sent. These are two independent reads, so a moving fader could differ during a comparison.

| Finding | Evidence on this desk | Use in RMEdiy |
| --- | --- | --- |
| More routes than OSC shows | Remote supplied 5,994 source/destination pairs. All 4,320 OSC faders and their pans matched within 0.0001. | Explain gaps in the matrix and flag sources worth checking in TotalMix. |
| Visibility and colour | Field 48 was negative on all 134 strips with OSC colours. Its magnitude matched the colour index. It was positive on the other 31 source strips. | A promising visibility hint. Test separate Mixer and OSC hide settings before assigning a meaning to the sign. |
| Channel names | All 13 nonempty user labels matched OSC. Many other strips had empty name fields despite having OSC display names. | Preserve the OSC name as a fallback. |
| Named slots | Eight Mix labels, six layouts and 16 each for EQ, dynamics, reverb, echo and Room EQ. The observed labels were defaults. | Replace numbered snapshot buttons with host labels and show preset names. Verify renaming and refresh behaviour first. |
| Control room and processing | Main A/B and four phones assignments matched. Stereo, output volume, balance, group masks, FX return, low cut, EQ and some Room EQ fields also matched. | Check for stale or partial OSC state after reconnects. Avoid writing differences back automatically. |

### Why the extra routes matter

The additional 1,674 pairs came from 16 input strips and 15 playback strips across 54 output strips. Stereo pairs count as one strip here. **Ten playback sends were at unity gain.** Two of them went to outputs that were open as well.

RME explains that [hidden channels retain their routing](https://rme-audio.de/downloads/fface_ufxplus_e.pdf#page=70). An absent OSC control alone cannot establish why a channel is missing. RMEdiy only lists them. Keep these channels out of normal control, shared scenes and public telemetry by default.

## Decoding the initial response

The response body was 242,456 bytes, comprising 30,307 unique eight-byte records. Each has a little-endian 32-bit key and four payload bytes. Numeric examples used float32. Strings span multiple payloads. All keys had odd bit parity. Mask bit 31 before matching addresses. The first raw key was `0xd0000000`.

| Bits 30–28 | Records | Observed structure after masking |
| --- | ---: | --- |
| 0, 1, 2 | 3,087 / 1,570 / 6,084 | Input, playback, output. Bits 27–20 give the channel, bits 19–8 the subindex, and bits 7–0 the field. Field 0 matched stereo. Field 1 carried names in four chunks. |
| 3 | 62 | Global mixer values. Fields 17–22 matched Main A, Main B and Phones 1–4. The values at 45–65 line up with reverb and echo settings. |
| 4 | 18,477 | Matrix, output masters and a separate summary per source. See below. |
| 5 | 1,027 | Session, metadata and text banks. See below. |

### Matrix

Treat the four bytes of the masked key, most significant first, as `kind, source, destination, field`.

- Kinds `0x40` and `0x41` describe inputs and playback. For destination bytes of at least 2, **subtract two** to get the OSC output index. Use the source byte unchanged. Fields 0 and 1 matched fader dB and balance/pan. Field 2 and the corresponding OSC group masks were all zero, so nonzero send masks and solo still need verification.
- For destination byte 0, field 0 equalled the highest send gain with a floor of −65 dB on all 111 sources. Treat this separately. Counting it as another hardware output would invent routes. No destination byte 1 was observed.
- Kind `0x42` uses the source byte for the output index. Fields 0, 1 and 2 matched volume, balance and group flags on all 54 output strips, including 14 nonzero group masks.
- OSC also had 46 extra balance entries for playback index 15 without matching OSC faders. Compare by fader address, never by counting all pan messages.

### Text banks

For masked keys of the form `0x5000CCSS`, group the four-byte payloads by slot `SS` and concatenate in chunk `CC` order up to the first NUL. The numbers below are decimal. The text encoding for non-ASCII labels needs testing.

| Slot | Chunks | Observed contents |
| --- | --- | --- |
| 20–27 | 0–7 | Eight Mix labels, likely the snapshot names |
| 20–25 | 32–39 | Six layout labels |
| 128–143, 144–159 | 0–7 | EQ and dynamics presets |
| 160–175, 176–191 | 0–7 | Reverb and echo presets |
| 192–221 | 0–7 | Thirty identical empty markers, possibly Quick Workspaces |
| 224–239 | 0–7 | Room EQ presets |

## Reading it again

Each `?t=all` opens a session with the next number. Five in a row beside the running meter session cost one gap of 0.2 s in the RMS feed and nothing else. Loading a preset or a layout goes over OSC (`loadpreset`, `/layout/load/N`), from RME's table, and has not been tried on the desk.

## Live changes

Recorded on 30 December 2026 with a session that sent only the heartbeat and acknowledgements. The host reports a change made in its own window within a frame, as a packet of the same eight-byte records: `0b 5a <session> <number> <length>`. RME's Remote app answers `0e 5a <session> <number> 08 00`, and so does RMEdiy.

- Renaming a channel sent the four pieces of its name, renaming a layout all eight of its slot.
- With **Trim** on, moving one fader sent every open send of that source, each moved by the same number of dB. Trim itself is not reported, and pressing it in the Remote app sent nothing. It is a way of moving faders in that window.
- A fader moved in the Remote app goes the other way as type `05` with one record for each step. The host then repeats the last value as `0b` a second later.
- **Trim in the app** writes the summary, `0x41 <source> 00 00`, as type `05` with one record. The host answers `09` and, within a frame, `0b` with every open send moved by the difference between the new summary and the old one. RMEdiy's Trim sends the same.
- The app's RMS button sent nothing. It only changes what the app draws.

## Still open

1. **Which changes are reported live.** Names, layout presets and faders were seen. Mutes, hiding a channel and renamed snapshots were not recorded yet.
2. **Quick Workspaces, layouts and permissions.** [RME documents](https://rme-audio.de/downloads/fface_ufxplus_e.pdf#page=94) host workspace recall, layout sync, multiple hosts and access limited to viewing or a particular submix. RMEdiy has no Remote implementation for these. The bank held `<Empty>` thirty times, and needs verification on a host with a populated slot. RME also distinguishes local GUI settings from the shared mixer state.
3. **DURec.** Global field 36 in family 5 contained a `.wav` suffix, with two numeric fields nearby. These might include [recorder metadata](https://rme-audio.de/downloads/fface_ufxplus_e.pdf#page=104). No file, duration or storage interpretation has been verified. Keep raw dumps and filenames private.
4. **Meter position and flags.** In 142 frames the low byte was zero across all 40,896 meter words. Each row had 96 slots for 94 physical channel indices. The last two slots never varied. Their function and any overload indicators are unresolved. No sample stream was found in the observed responses.

## The peak beside the RMS

The Remote feed sends an RMS and a held peak. With a short Peak Hold Time RMEdiy takes both from it, see [metering](ufx-metering.md). Otherwise the moving dot is OSC's live peak. On channels without low cut, EQ or dynamics the two feeds agree within 0.1 dB. On channels with low cut or EQ on, the held peaks were apart by 1 to 2 dB either way, because the filter changes the shape of the wave.

**A matching output as a reference was considered and left out.** On this desk some digital outputs carry the same mix as the analogue ones, without EQ. After allowing for the volumes, their OSC peak agreed with the Remote peak of the analogue output with a median error of 0.04 dB, against 1.39 dB for the output's own. But it only works for outputs that somebody mirrors, it has to be checked again after every change, and the dot would no longer show the signal that leaves the output. The dot is what warns of overloads, so it has to be the output's own.

**TotalMix's own [Post FX](https://rme-audio.de/downloads/fface_ufxplus_e.pdf#page=68) button does not move the feed, the session's own setting does.** RMEdiy sets it since 30 December 2026, see [Post FX](ufx-metering.md).

The Remote feed arrives about 20 ms after OSC. Beside an average over 200 ms that cannot be seen.
