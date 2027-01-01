# RMEdiy — design notes, protocol research and development workflow

This is the working reference for RMEdiy: why it is built the way it is, what is
known about the protocols, how to develop and test it, and what is still open.
Read this before changing the OSC, discovery or meter code.

---

## 1. What RMEdiy is

One Go binary that fronts two different RME control protocols and publishes them
on one network interface.

```
            MIDI SysEx                         OSC over UDP
   ADI-2 ◄──────────────┐              ┌──────────────────────► TotalMix FX
   (DAC / Pro / 2-4 SE) │              │                        (any RME device)
                        ▼              ▼
                 ┌────────────────────────────┐
                 │          RMEdiy            │
                 │  internal/adi              │  ADI-2 backend
                 │  internal/totalmix         │  TotalMix backend
                 │  internal/devices          │  the list of hardware
                 │  internal/hub              │  coalesces + fans out state
                 │  routes.go, internal/api   │  REST + routing
                 │  internal/console          │  embedded console
                 │  internal/term             │  terminal UI
                 └────────────────────────────┘
                   │          │            │
              terminal     REST API    websocket /ws
                              │            │
                              └──► Home Assistant, MCP clients, SignalRGB
```

Design rule throughout: **state flows out over the websocket, control flows in
over REST.** A dropped socket costs live updates, never control. The console and
the Home Assistant integration both follow that split.

---

## 2. Hardware and constraints this was built against

| | |
| --- | --- |
| ADI-2 | ADI-2 Pro FS R Black Edition, device id `0x72`, MIDI ports "ADI-2 Pro Midi Port 1" |
| Interface | Fireface UFX+, MIDI ports "UFX+ Midi Port 1…4" |
| MADI | ADI-6432, model `0x63`, device id 0, answering on UFX+ MIDI Port 3 |
| Host | Windows PC running the RME driver and TotalMix FX |
| Also present | an RTP-MIDI endpoint ("Udits-Desktop-RTP-midi"), so network MIDI is already available |

**Every ADI-2 Pro revision is one device to this protocol.** Pro, FS, FS R and
FS R Black Edition all answer on device id `0x72`, share the MIDI
implementation in `static/MIDITable_ADI-2_261030.ods`, and are named
"ADI-2 Pro Midi Port 1" by RME's driver - there is no variant anywhere in the
port name or in the SysEx reply, so nothing can distinguish them and nothing
needs to. The signature table matches on `adi-2 pro` for that reason. Only the
DAC (`0x71`) and the 2/4 Pro SE (`0x73`) are genuinely different devices, and
`adi-2/4` has to be tested before `adi-2 pro` because the SE's name contains
both.

The Windows host sleeps. That shaped several decisions:

- **Offline detection is a first-class feature.** TotalMix going quiet is normal,
  not an error, and both the console and Home Assistant have to say so rather
  than showing stale faders. See `offline_after` and `TotalMixService.watchdog`.
- **Headless operation matters.** `-headless` exists so RMEdiy can live on a
  Linux box or Pi that stays awake, rather than on the machine that sleeps.
- **A missing ADI-2 is not fatal.** The mixer, API and console run without it.

### The sleeping-host problem, and the options

Discussed before implementation; recorded here so it is not re-litigated.

1. **Make the Linux box the USB host** and use [oscmix](https://github.com/michaelforney/oscmix)
   (reverse-engineered, class-compliant mode). Full state at all times, but the
   Windows PC loses the RME driver and TotalMix for that unit.
2. **Keep Windows as host, manage it from Linux** — what RMEdiy does now. Global
   OSC while the PC is awake; offline state while it sleeps; Wake-on-LAN from
   Home Assistant when control is needed.
3. **Option 2 plus a DIN MIDI cable** from the Linux box to the interface's MIDI
   In/Out. In TotalMix's MIDI settings, selecting the interface's own port as
   both MIDI input and output lets a controller drive TotalMix over DIN, with
   Mackie Control feedback coming back out. RME have said Main Out volume also
   responds to CC7 on channel 1 while the unit is offline, so volume may survive
   the host sleeping — this needs testing on the actual unit, since whether a
   sleeping host counts as "offline" is unverified.

**Option 3 is the agreed direction and is not implemented yet.** Notes for
whoever builds it are in §8.

---

## 3. Protocol research

**RME publish a Global OSC table, and it is the first thing to read.** It is an
.ods inside [globalosc_protocol_b2.zip](https://www.rme-audio.de/downloads/globalosc_protocol_b2.zip),
linked from [forum thread 43485](https://forum.rme-audio.de/viewtopic.php?id=43485).
Much of this section was written before it was found, from the forum, third-party
code and the wire, and the table has since corrected several entries. What it adds:

- `/sendall 1` makes TotalMix send every parameter. RMEdiy sends it at start-up,
  after a reconnect and after anything that changes the desk without feedback,
  such as a snapshot. `/sendsettings`, `/sendchan/{bus}/{n}`, `/sendsubmix/{n}`
  and `/sendstate` are smaller versions. No query exists for a single value.
- An index counts entries in TotalMix's own list box from 0, and the list
  depends on the socket and the device. Reference levels were wrong for this
  reason: the same number is Lo Gain on one socket and +4 dBu on another.
- Channels count from 0; snapshots, presets and groups from 1.
- `/snapshot/load/N` reads back 0 off, 2 active, 3 changed since. `/snapshot/save`,
  `/layout/load/N`, `/undo`, `/redo` and `/controlroom/recall` are commands.
- `phase`, `gain`, `delay` and the Room EQ bands have separate left and right
  values. The right one is at the channel number plus one.
- An output's `gain` is Room EQ's Volume Cal. `color` is send only.
- The fader curve is a sheet of its own, and `faderPos`/`faderDb` implement it.

It does not say everything. It marks `/mutegroup/N` as receive only, and a live
desk sends it. Check the wire too.

### TotalMix FX OSC: two dialects

| | Global OSC | Classic |
| --- | --- | --- |
| TotalMix FX | 2.1 and later | 1.96 – 2.0 |
| Addressing | absolute (`/input/3/mute`) | navigate bus + bank, then fader slot (`/1/volume3`) |
| Default ports | 7002 in / 9002 out | 7001 in / 9001 out |
| Meters | every channel | only the bank in view |
| Submix | own address per send | `/setSubmix` first |

**Verified against a Fireface UFX+ running TotalMix FX Global OSC.** What the
device actually sends differs from the third-party documentation in ways that
matter:

| | Documented guess | Observed on the wire |
| --- | --- | --- |
| Fader | `/input/{n}/fader` | `/mix/{in or pb}/{src}/{dst}/fader` — a matrix send, never a channel strip |
| Fader range | −65…+6 dB | −300 (off) … +6 dB |
| Pan | `/…/pan`, ±100 | `/…/balpan`, **−1…+1** |
| Meters | `/level/{in,pb,out}/{n}` | confirmed, real dB, observed down to −99 |
| Ports | 7002/9002 for Global OSC | belong to the remote-controller *slot*, not the mode |
| Also present | — | `/mix/…/solo`, `/mix/…/groupflags`, `/snapshot/load/{1..8}`, `/status/device`, `/status/dsp`, `/status/connection` |

The conceptual correction: **a fader is not a property of a channel.** It is the
send from a source into a submix, which is why `/input/{n}/fader` never appears.
TotalMix's own GUI shows the send for the submix in view. RMEdiy tracks the
whole matrix and mirrors one destination — `main_destination`, defaulting to the
lowest the device reports — onto the flat channel list.

TotalMix also pings the remote roughly every two seconds with a bundle holding
the bare address `/` and a float `0.0`. It carries no state, but it proves the
link is alive and is what drives the online watchdog before any real data
arrives.

Two settings change the wire format:

- **Send faders in linear scale** (OSC Details) makes faders arrive as
  `faderlin`, normalised 0…1, instead of `fader` in dB. Leave it off so no taper
  has to be guessed.
- **Send all data on start (on enable)** is the only full dump, and it fires
  when the remote controller is enabled. A late-starting RMEdiy therefore sees
  nothing until something changes; toggling *In Use* re-triggers it.

Channel indices are zero based; `channel_base` exists because some reports show
one-based numbering.

RMEdiy does not hard code a subset. Every inbound address is mirrored into a control map, served by
`/api/totalmix/controls` and writable through `/api/totalmix/control`, and the
diagnostics ring at `/api/totalmix/osc/log` tags each message with what RMEdiy
made of it. Anything tagged `unmatched` is an address this build ignores.

Classic confirmed shapes: `/1/volume1` with feedback `/1/volume1Val` carrying a
display string like `"-12.1 dB"`, `/1/busOutput`, `/setBankStart`,
`/1/level{n}Left` / `/1/level{n}Right` for meters, and "Number of faders per
bank" configurable from 8 up to 48.

### Two traps worth knowing

1. **A bare address is a write, not a query.** Sending an address with no
   arguments sets that parameter to `1.0`. "Polling" that way would unmute
   channels and slam faders to maximum. `TotalMixService.Send` refuses to send
   an empty argument list, and there is a test for it
   (`TestSendRefusesAnEmptyArgumentList`). State comes from the feedback stream
   instead.
2. **A mute change is not echoed back to the client that made it.** So the
   coordinator and the console both apply writes optimistically rather than
   waiting for confirmation that never comes.

### Sources

- [TotalMix FX OSC discussion](https://www.forum.rme-audio.de/viewtopic.php?id=18177) — classic address syntax, `/setBankStart`, the navigation model
- [RME forum: TotalMix OSC levels](https://forum.rme-audio.de/viewtopic.php?id=30695) — `/1/level{n}Left|Right`, faders per bank
- [bitfocus/companion-module-rme-totalmix](https://github.com/bitfocus/companion-module-rme-totalmix) — Global OSC vs classic, ports, `/mix/in/0/2/faderlin`
- [shells-dw/streamdeck-totalmix setup guide](https://shells-dw.github.io/streamdeck-totalmix/setup.html) — the exact OSC tab checkboxes for both modes
- [Gig Performer: TotalMix FX 2.10 Global OSC](https://community.gigperformer.com/t/rme-totalmix-fx-2-10-global-osc-and-widget-question/28507) — fader range, and that RME have not released an updated table
- [Fireface UCX II manual](https://rme-audio.de/downloads/fface_ucx2_e.pdf) / [UFX+ product page](https://rme-audio.de/fireface-ucx-ii.html) — channel counts
- [oscmix](https://github.com/michaelforney/oscmix) — the class-compliant alternative

### ADI-2 SysEx value encoding

Three bytes per parameter: address, index, and an 11 or 12 bit value. The trap
is **byte 2 bit 4**, which RME's table describes as

> Factor 10 on value (frequencies only) or highest bit for Parameter value.
> For frequencies 11 Bit and factor-10-flag 10...20.470

A frequency is therefore an 11 bit value plus a ×10 flag, reaching 20470 Hz,
while every other parameter uses that bit as the value's top bit. An earlier
decoder kept only four bits of the value byte and tested the wrong flag, so a
1 kHz band frequency read as 13 — which is what made the EQ page nonsense.
Fixed in `parseEQBytes` / `generateEQCommand`, and confirmed against the
device: the bands now report RME's documented defaults (1000, 5000, 10000 Hz;
bass 85; treble 6500).

Display scaling is separate from the wire value, and was missing entirely —
the reason the console could only show raw integers:

| Parameter | Wire | Display |
| --- | --- | --- |
| Volume | −1145…60 | ÷10 dB, 0.5 steps |
| EQ band gain, B/T gain | −24…24 | ÷2 dB |
| EQ band Q | 5…99 | ÷10 |
| EQ band freq | Hz, ×10 flag above 2047 | Hz |
| Width, Balance | −100…100 | ÷100 |
| Loudness, Low Vol Ref, trims | varies | ÷2 dB |

**A value is a count of its increment.** The table's own example is "-1.5dB Gain
EQ gives send value -3", so every 0.5 dB parameter has a scale of 2. Volume is
the exception and is sent in tenths. The 0.5 dB parameters were treated as tenths
for a long time: they read at a fifth of the real figure, and a write of +2 dB sent
+10 dB. Nothing looked broken, because a small wrong number is still a plausible
one. `TestRMEsExampleDumpReadsInRange` now decodes the example dump from RME's
table and checks every value against its documented range.

**The models do not share one parameter list.** Reference levels, filters, remote
keys and digital outputs differ between the DAC, the Pro and the 2/4 Pro SE.
`resolveParam` picks the right list for the connected unit and drops what it lacks.

**An EQ's switch, Bass/Treble and presets are on the left address only** and work on
both sides. `eqParams` adds them to a right side in the console. A Pro sends no
Bass/Treble for its input, so it is offered only when reported.

`adi_params.go` holds this table, along with the parameter set for address 0
(Input) which had no definitions at all before.

### ADI-2 SysEx

`static/MIDITable_ADI-2_261030.ods` is authoritative. The sheets in
`static/ods_sheets/` were parsed from the 2023 table, which stays for its example
dump. Messages are `F0 00 20 0D <device-id> <command> … F7`.
The driver hands the payload over **without the F0/F7 framing**, so in received
data byte 0 starts the `00 20 0D` manufacturer header, the device id is byte 3
and the command is byte 4 — which is why `SysExListener` switches on `msg[4]`.
`deviceIDFromSysEx` in `discovery.go` relies on the same layout.

---

## 4. Key design decisions

**Channels are discovered, not tabulated.** Hard-coding one model's channel count
was the first implementation and it was wrong: RMEdiy should drive any RME
interface. `input_count` and friends now default to 0, meaning "create channels
as TotalMix mentions them", bounded by `max_channels`. Pinning counts is still
supported, and is useful in classic mode where a silent channel never announces
itself.

**The ADI-2 is detected, not configured.** Port names first (they carry the
model, so no wire traffic is needed), then a SysEx probe addressed to each known
device id. There is deliberately **no positional fallback** when pairing input to
output ports: on Windows the output list starts with "Microsoft GS Wavetable
Synth", and an earlier version happily paired the ADI-2's input with it. Live
hardware caught that; `TestMatchingOutPortRefusesAnUnrelatedPort` keeps it
caught. gomidi also appends the port index to every name
(`"ADI-2 Pro Midi Port 1 4"` in, `"… 1 5"` out), which has to be stripped before
the two sides compare equal — `TestNormalizePortNameDropsTheTrailingIndex`.

**Meters are coalesced, not forwarded.** OSC meter messages arrive far faster
than any client needs. `hub.go` marks a topic dirty and flushes the current
snapshot on a ticker (`meter_interval`, default 50 ms), so a thousand changes
between ticks cost one message. Slow clients drop frames rather than stalling the
mixer. In the browser, frames only mark state dirty; one
`requestAnimationFrame` loop paints whichever view is visible.

**A MIDI handle does not survive the host sleeping, and the two sides fail
differently.** After a sleep/wake cycle on the live rig every ADI-2 write
failed with

    MidiOutWinMM::sendMessage: error preparing sysex header

and kept failing for the life of the process. Windows invalidates the handle
and rtmidi only finds out when it tries to use it, so nothing reopens
anything: the console went on serving the shadow state it had captured before
the machine slept, which means every value looked right and every write went
nowhere.

A send that fails now reopens the port once and retries. **Reopening has to
re-resolve by name, not by `config.ADI.OutPort`,** which is an index - and the
index is the one thing known to have moved, because gomidi numbers ports by
their position in a list Windows rebuilds on wake and appends that number to
the name. On this machine `Microsoft GS Wavetable Synth` holds output slot 0,
and a synth accepts SysEx and silently discards it, so reopening by index can
hand back a port that looks like it works. `matchOutPortName` compares
normalised names and returns -1 rather than guessing; there is deliberately no
positional fallback, the same rule the discovery pairing follows after the
same trap bit it there.

It also backs off. An unplugged device fails the send, fails the reopen, and
without a window would do both on every poll - two rtmidi errors on stderr
every five seconds, burying the one line that says what happened. A successful
reopen clears the backoff, so a device that comes and goes is still found
promptly.

**The input side is worse, because it is silent.** A failed send at least
logs. A listener whose handle has died delivers nothing and says nothing: no
error, no reconnect, and a console whose every ADI-2 value is frozen at
whatever it was before the machine slept - indistinguishable from a device
nobody has touched. `SysExListener` opened the port once and that was the only
listen for the process's life.

The listener is now restartable, and the status poll is its watchdog: the
ADI-2 answers every request, so a request that goes out and produces no reply
for three intervals means the handle is dead. The trap is the startup case -
nothing has arrived then either, and treating that as deaf restarts the
listener on every poll forever, so `adiListenerLooksDeaf` reads a zero
`lastUpdate` as starting up rather than deaf. All of it is tested against a
fake port whose sends fail, and verified by deliberate regression: zeroing the
backoff window lets five reopens through where one is wanted, restoring a
positional fallback pairs the ADI-2 with the wavetable synth, and dropping the
zero-time guard calls a fresh start deaf.

**Device polling belongs to a service, not to a view.** `GetRMEStatus()` used
to be called from a ticker in the first terminal view, so a `-headless` run asked
the ADI-2 for its state once at startup and never again. Every value the
console, the API and Home Assistant served was a shadow captured at boot: a
colour written from the console reached the hardware and then read back as the
old one, indistinguishable from a write that had failed. `StartADIStatusPolling`
now runs in both modes. The ADI-2 also does
not echo a parameter it was told to change, so `SendCommand` updates the shadow
optimistically - the same trap as a TotalMix mute.

**Colour matching is on hue, not brightness.** Three versions of
`rgbToClosestColorIndex` got this wrong before it was right. The first needed
all three channels below 20 to call something monochrome, so a near-black
like 9,15,27 escaped on one channel and was then matched by Euclidean RGB
distance against six saturated colours - all far away, winner arbitrary, and
it came out Green. The second tested the mean instead, below 50 or above 200,
which swung too far the other way: a dark saturated red means 46 and a pale
cyan means 230, so both were swallowed by monochrome. Brightness was never
the right question. Monochrome is for colours with *no hue* - white, black,
grey - so the test is HSV saturation below 0.22, plus a value floor of 40 for
things too dark to carry a usable hue. Everything else matches on hue angle,
because RGB distance is itself brightness-sensitive: a dark red sits closer
to black than to red.

**The meter colour has one owner at a time.** `sync.rgb.source` is `screen`
(RMEdiy samples a display region), `signalrgb` (SignalRGB's device plugin
pushes a canvas colour to `POST /api/adi/metercolor/push`) or `manual` (nothing
automatic). A push is refused with 409 in any other mode: with the sampler and
SignalRGB both writing, the meters flicker between whatever each picked and
neither side looks broken enough to diagnose.

SignalRGB's local API has no endpoint for *setting* a colour - query params are
ignored, PATCH no-ops, `/parameters` 404s - so integration is SignalRGB pushing
to RMEdiy, never the reverse. `signalrgb/RMEdiy ADI-2.js` is that device
plugin; RMEdiy does the colour mapping so the six-colour table is not
duplicated in JavaScript, and rate-limits the writes because `Render` runs at
the canvas frame rate.

**SignalRGB sends on change *and* on a 5 s heartbeat, which is the only
reason "connected" can be shown at all.** `Render` runs at the canvas frame
rate; `push()` drops a frame whose colour matches the last one unless 5000 ms
have passed, and rate-limits a *changed* colour to `minInterval` (250 ms
default). So an idle canvas is not silent - it re-sends every five seconds,
originally so a restarted RMEdiy would catch up.

That is what makes liveness inferable. SignalRGB holds no connection open, it
POSTs and leaves, so there is nothing to inspect; `RGBSyncState.SourceLive`
is `time.Since(LastPush) < 15s`, three missed heartbeats. Measured on the live
rig: pushes increment exactly once per 5 s with a static colour and
`silent_for_s` never exceeds 4. Before this the console showed a count and a
timestamp - "263 pushed" - and left the reader to work out whether that meant
live or meant it stopped an hour ago. The console now distinguishes three
states, because they need different actions: never pushed (is the device
enabled in SignalRGB?), live, and silent for N (the last colour is still on
the DAC).

**The plugin sent its API key as `X-API-Key`, which RMEdiy does not read.**
`presentedKey` accepts `X-RMEdiy-Key` or `Authorization: Bearer` and nothing
else. The bug was invisible for as long as SignalRGB ran on the same machine
as RMEdiy, because loopback is admin through `auth.trusted_networks` and the
key was therefore never examined; point the plugin at another host, or drop
loopback from the trusted list, and every push 401s. `tools/signalrgb-smoke.mjs`
had a `setRequestHeader()` stub with an empty body, so no test could ever have
caught it - the stub now records headers and the run asserts the key goes out
under a name RMEdiy reads. Verified against the regression. The same mistake
is easy to make from the other side: `X-API-Key` is a plausible-looking header
that silently does nothing.

**The console installs the plugin itself, by reading SignalRGB's log.**
Because the plugin directory is a setting and a plugin in the wrong folder is
ignored in silence, telling a user "copy this file somewhere" is the worst
possible instruction. `signalrgbinstall.go` embeds the plugin and finds the
folder the one reliable way - parsing `Custom Plugin File Loaded for Path:`
out of the four newest logs under `%LOCALAPPDATA%\WhirlwindFX\SignalRgb\Logs`,
newest first because the setting may have moved - with `Documents\WhirlwindFX`
and its OneDrive form only as fallbacks. Verified on this rig: it found
`C:\SRGB\WhirlwindFX\Plugins` first, ahead of both conventional paths, and
reported the installed copy as out of date because it still carried the
`X-API-Key` bug. Installing from the console replaced it and the endpoint then
agreed it was current.

The console offers it only when SignalRGB has never pushed, because that is
the one state where it helps - and that state has two indistinguishable causes
(not installed, or installed and the device switched off), which
`GET /api/signalrgb/plugin` tells apart. Offering an install to someone whose
lighting already works is noise.

**The plugin ships from this repo and is published from it, not maintained
twice.** `tools/export-signalrgb.sh` generates the standalone repo
(`Plugins/`, README, LICENSE). It lives here because RMEdiy embeds it and
because `tools/signalrgb-smoke.mjs` tests it against the server it talks to;
it is published separately because someone installing lighting support should
not have to clone a Go audio server. Re-run the export after changing the
plugin.

**SignalRGB's user directory is configurable, so never assume where it is.**
The docs say `Documents\WhirlwindFX`; a OneDrive-redirected Documents moves
that; and the setting can point anywhere - on this rig it is
`C:\SRGB\WhirlwindFX`. A plugin in the wrong folder is ignored in silence:
no error, the device simply never appears. The only reliable answer is
SignalRGB's own log, under
`%LOCALAPPDATA%\WhirlwindFX\SignalRgb\Logs`, which prints

    Custom Plugin File Loaded for Path: C:/SRGB/WhirlwindFX/Plugins/....js

That line is gone from the newest logs after a few days, and the installer then offered
the wrong folder. `UserDirectory` under `HKCU\Software\WhirlwindFX\SignalRgb` is read
first now. The effect belongs in `Effects`, not in `Plugins`.

**SignalRGB has two local interfaces** (`signalrgb/app.go`). The documented one, port 16038,
has effect, brightness and layouts. Only its MCP server on 127.0.0.1:16037, which its
documentation does not mention, has the places of the devices: `read_devices`,
`device_position` and `device_writeposition`. Its canvas is 320 by 200, and a device takes its
size in lights times its scale. Only whole devices are reported, so our plugin has its
lights on the device and not on a subdevice. Fans, strips and other parts come from the registry
(`parts.go`): their places from `layouts\<layout>`, their sizes in lights from `devices\<id>`. A part
is turned about its middle after scaling. One a plugin makes itself has no size there, so only its corner
is drawn. SignalRGB reports no colours, and a plugin sees the canvas under its own box only. So only our
sixteen lights are live: the plugin sends them with its push (`lights`), and the status frame carries them. The registry is never written. `RMEdiyADI2` can be moved, and after a tick in the page any whole device. A part cannot:
`device_writeposition` says "Device not found". Ours is a whole device because the plugin is ours. A changed
plugin is loaded by SignalRGB 2.5 without a restart.

**The effect runs in SignalRGB's own small browser, which logs no script errors.** It must begin
with `<head>` and not with a doctype, or SignalRGB waits 15 seconds for its description and
gives up ("Metadata timeout" in its log). Each `<meta property>` becomes a global variable, so
declaring one again stops the script. Effects are read only when SignalRGB starts: until then ours
is listed under its file name (`effect_unread`). It runs with the address
`https://signalrgbmarketplace.pages.dev`, so websockets, fetch and XHR to `http://127.0.0.1` are blocked
as mixed content. A page inside it with a `data:` address may open a websocket, so the effect has one, which
hands the levels on. `/api/signalrgb/levels` is for that and takes a pass that Install writes into the file.
Pictures are allowed as well and were used at first, but SignalRGB notes each in its console and its window
stood still for 50 to 60 ms about twice a second, with 4 pictures a second as with 25.
Its settings are read and set with the MCP server's `read_effectsettings` and
`effect_setproperties`, which act on whatever effect runs, so `checkLook` refuses them for another.

**A network plugin needs a `DiscoveryService`.** SignalRGB loads plugins by
matching VID and PID against the USB bus; a `Type() "network"` plugin has
nothing to match, so the discovery service is what creates the device. It
must announce a controller carrying `{id, name, ip, port}` through
`service.addController` and `service.announceController`. Without one the file
is parsed and then nothing happens. `signalrgb/legacy/` keeps the working
plugin this was derived from.

**A channel's processing chain is in the mirror, not in a hard-coded
table.** TotalMix publishes three EQ bands, a low cut, a compressor and
expander, auto level and - on an output - a nine-band room EQ for every
channel, as `/input|output|playback/{n}/...`. The chip in a mixer strip's
header opens all of it. Three things bit while building it.

The bus names in the channel list are `input`, `playback` and `output`,
not the `in`/`out` of a meter key, and the first version tested for the
meter-key form. Every test fell through to the input branch, so an
output's chip opened the hardware input of the same number *with the
output's name in the title* - a wrong panel that looks entirely right.

`ctlValue` reports a missing address as `null`, not `undefined`. The band
guard tested `undefined`, so every band existed: a playback channel, which
has no EQ at all, came back with three bands at 0 Hz and a curve drawn
through them, which is indistinguishable from an EQ that is simply flat.
Inputs and outputs were right only because their addresses really are
there. Anything reading the mirror has to test for `null`.

RME numbers a band's types relative to its position, so one flat table
gets the top band wrong - band 1 and band 3 both report type `1`, and it is
a low shelf on one and a high shelf on the other. Only the edge bands carry
a type at all (checked on the wire: `/eq/band1type` and `/eq/band3type`
exist, `band2type` does not, and the room EQ's are on 1, 8 and 9), and the
top one is found rather than assumed, so room EQ band 8 keeps a generic
table instead of being promoted into band 9's.

A block whose controls are all absent is dropped rather than disabled. On a
desk with 196 channels most blocks would otherwise be a heading over
nothing - an ADAT return has no 48 V switch - so what is on screen is what
the channel actually has.

**A tick list of four panels is not a dashboard.** The first dash was a
fixed registry and a checkbox each, which answers "show me the standard
page" and nothing else. What a desk needs is a page per job - one watching
an AV receiver's eight surround returns with the scope beside them, another
watching two main outputs - so a dashboard is now a *named* layout, there
are as many as the user wants, an element is *placed* rather than enabled,
and an element that shows meters is told which meters.

An item is `{t, x, y, w, h, o}` - type, position, span, height, options -
with short keys because the whole layout travels in a URL. `x`, `y`, `w` and
`h` are all set by dragging in Edit layout, `h` by the grip in the corner. The meter painters size themselves from the
channel count and the column count, so a taller card is padding, not more
meter; columns is the control that changes it. A control that only pads is
worse than no control.

Three traps, all found by driving it rather than reading it.

**The channel picker re-sorted under the cursor.** Chosen channels are
hoisted to the top so a saved selection is readable, and the first version
re-ran that sort on every tick. So clicking the first box moved it to the
top and slid everything else down, and the second of eight clicks landed on
whatever had arrived under the pointer. Picking eight channels in a row was
not possible, and the list appeared to jump at random. The order is now
frozen for as long as the sheet is open and only the numbers move.
`tools/settings-check.mjs` clicks by *position* each time, the way a person
does, so a list that re-sorts fails it.

**Two places set edit mode and could disagree.** Adding an element turns the
mode on, which is right - the new card's options should be one click away -
but it did so without moving the button, so the next click on "Edit layout"
turned the mode off while the label still said to turn it on. `setDashEdit`
is the single writer.

**The span table lied.** `data-span` 1, 2 and 3 mapped onto 2, 3 and 6 of the
six columns, which was invisible while the spans were hard-coded per widget
and became nonsense the moment a user could press "wider": each press moved
a different amount and three presses hit the wall. Span is now the column
count itself, 1 to 6.

The link carries the board rather than its id, because an id means nothing
in another browser - a shared page that silently opened as the reader's own
layout would be worse than no link. A link also wins over local storage at
boot and then stops winning: `saveDash` strips the query, or the next reload
reads it again and throws the edit away.

**A meter is not an entity, and the dash exists partly to say so.** Driving
meters as Home Assistant entities puts every update through the state machine
and the recorder; at the 20 Hz TotalMix really sends that is 20 rows a second
per channel for a number nobody queries historically, which is why the
per-channel sensors are disabled by default and throttled to 1 Hz. The
`#dash` page takes `?panels=` and `?embed=1`, so a Webpage card renders the
real console at 60 fps over RMEdiy's own websocket and writes nothing. The
entities stay right for volume, mute, dim, snapshots and parameters, which
are states worth recording.

The dash is also the reason `paintSurroundScope` and `paintSurroundMeters`
take a canvas rather than finding one by id. Two things to keep in mind when
adding a card: resolve the surround levels through `dashSurround()` and not
`surroundLevels()` directly, because `resolveLevel` advances a ballistic
keyed per channel and two cards calling it in one frame halve the time
constant; and switching to the dash must `invalidateWidths()`, since the
cards were `display: none` and a canvas sized from a zero-width parent paints
nothing, which is indistinguishable from a frozen meter.

**Home Assistant is local push.** The integration holds the websocket open and
polls once a minute as a fallback. Per-channel meter sensors exist but are
disabled by default, and listener notifications for meters are throttled to 1 Hz
— a recorder entry per audio frame would be absurd.

**Writes are authenticated, reads are not.** Any endpoint that changes the device
(including `/api/adi/discover`, which puts SysEx on the bus) needs
`device.server.api_key`. The websocket is read-only, so it is unauthenticated and
accepts any origin; it is meant for a trusted LAN.

---

## 5. File map

The main package has the start-up, the list of routes and the embedded page. All else
is a package under `internal/` or `pkg/`, and a package never imports the main one. What is in
`pkg/` (`osc`, `mcp`, `oscmcp`, `measure`, `converters`, `tmremote`, `adi/model`) can be used by other
projects. It imports nothing of RMEdiy outside `pkg/`, and no type without a capital may stand in its exported names. A lower row may
use a higher one, not the other way round.

| Package | Role |
| --- | --- |
| `pkg/osc`, `store`, `httpjson`, `broker`, `midiport` | the OSC codec and a link to a device; the state file's place; JSON in and out; a small pub/sub; MIDI ports by name |
| `config`, `auth`, `hub` | `config.yaml` and its checks; who may read and write, and from which origin; the websocket: coalescing, fan-out, patches |
| `adi`, `pkg/adi/model` | the ADI-2: finding it, SysEx, the parameter table (`adi_params.go`), limits |
| `pkg/converters` | what a MADI converter's settings mean, a file for each unit: decoder, lamps, sockets |
| `madi` | finding converters, asking them for settings and levels, and their order on a shared line |
| `rmenet` | the newer converters over HTTP: 12Mic, AVB Tool, M-32 Pro, M-1610 and M-1620 Pro |
| `pkg/tmremote` | TotalMix's Network Remote: RMS, held peaks, hidden sends, Trim |
| `totalmix` | the mixer's mirror: both OSC dialects, feedback, which feed the levels come from, their 30 minute history, the last 300 changes, Trim |
| `pkg/measure` | what is calculated from samples: bands, fine spectrum, loudness, true peak, phase. Knows no device or page |
| `audio` | the audio streams, who measures what, which channels a device carries, outputs measured elsewhere (`rmediy-loopbacks.json`) |
| `devices` | the list of hardware, and when each unit started and stopped answering |
| `desk` | everything done to a desk: the order of writes, undo, scenes and what a recall leaves alone, named groups, mute all, speaker sets, and the REST calls for them |
| `room` | Room EQ Wizard: routing for a measurement, its set-up, filters |
| `watch` | channels watched with no page open (`rmediy-watches.json`) |
| `api` | the REST calls for the ADI-2, the converters and the screen |
| `metercolor`, `screen` | the ADI-2's meter colour and where it comes from |
| `adibackup`, `cables` | named ADI-2 backups; cables the user noted |
| `integrations` | the Home Assistant integration as a download, and the address for the command in Setup |
| `console` | serves `web_static`, and keeps what open pages report about themselves |
| `pkg/mcp` | the MCP protocol itself: tools, documents, HTTP, standard input and output. Knows no audio |
| `pkg/oscmcp`, `cmd/osc-mcp` | search, checks and TotalMix's rules for any OSC device, and a program with only those. `internal/mcp` uses the same ones |
| `mcp` | RMEdiy's tools at `POST /mcp`, and `rmediy mcp` for clients that start a program |
| `term` | the terminal version: a client of the websocket and the REST API that opens no device. `StartTUI` is gone: without `-headless` it runs in the same process, with the log on a page because stderr would spoil the screen (`logs.go`). `tag` keeps two cards with one channel from stepping its ballistics twice. `RMEDIY_LOOK=127.0.0.1:3333 go test -v -run Look ./internal/term` prints its pages The mixer remembers its channel by id (`chosenAt`), since a search or a filter shortens the list under the keys. |
| `testkit`, `testkit/rig` | settings for tests; pretended mixers |

| Elsewhere | Role |
| --- | --- |
| `main.go`, `startup.go`, `live.go`, `routes.go`, `api_docs.go`, `assets.go` | start-up; what the websocket tells a page; the routes, and their list, which a test compares; the embedded page |
| `audiocap/` | the computer's audio, WASAPI or Core Audio, only with `-tags audiocapture` |
| `web_static/` | the console |
| `home_assistant_rmediy/`, `signalrgb/` | the two integrations |
| `tools/` | checks, deployment, `movepkg` |

### Moving code into packages

`go run ./tools/movepkg` moves files by what the names mean: first `-split`, which
collects the tests that belong to the files, then the move. It gives capitals only to
what others use, and changes nothing while a moved file still needs something that stays.
Check that the number of tests is the same afterwards. A handler that writes has to pass
`auth.RequireWrite`, in every package: `TestEveryMutatingRouteIsGated` follows it there.

### Console structure

`web_static/index.html` is the shell. `js/` holds one file per part of the page
and `css/` one stylesheet per part. Each theme is one file with only colours,
`theme-<name>.css`, listed in `js/themes.js`; `theme.css` has the type and shapes they share.
`app.js` only connects controls and
starts the page. There is no build step and no framework. The scripts are plain,
share one scope and run in the order `index.html` lists them.

Rules, enforced by `tools/module-check.mjs`:

- A name is declared in one file.
- Nothing is called while loading that a later file declares.
- A file never assigns another file's variable. It calls a function that the owner
  provides, such as `dropControlIndex` or `resetSilent`.
- Every file in `js/` is on the page.
- `detectors.js` has the calculations behind the meters and uses no other file and no
  browser. `levels.js` keeps what they need between frames, `meter-scale.js` the scale.

An instrument that needs the server to measure something registers a question with
`whatShows` (`shown.js`). Nothing else has to know about it.

`node tools/module-check.mjs --graph` prints which file uses which. An element that
two pages need gets one implementation: `knobs.js`, `controls.js`, `faces.js` and
`canvas.js` are the shared ones.

Strips are rebuilt only when the channel set or
filter changes; values are written into cached nodes. A control the user is
dragging, or one with a write in flight, is never overwritten by feedback.

---

## 6. Development workflow

```powershell
gofmt -w .
go vet ./...
go test -count=1 ./...
node tools/module-check.mjs       # no file of the console reaches into another
node tools/theme-check.mjs        # every theme is complete and can be read
node tools/console-smoke.mjs      # the console actually runs
node tools/config-path-smoke.mjs  # the setup form writes the shapes Go accepts
node tools/signalrgb-smoke.mjs    # the SignalRGB plugin runs, not just parses
node tools/ballistics-check.mjs   # the meters still respond like meters
node tools/layout-check.mjs       # no face paints outside its cell
node tools/scope-check.mjs        # the surround outline does not knot
node tools/soak-check.mjs         # 4000 frames, nothing accumulates
node tools/mixer-check.mjs        # the submix highlight means something
node tools/mixer-controls-check.mjs  # the faders and buttons do something, both ways
node tools/eq-import-check.mjs    # imported filters land on bands that can hold them
node tools/adi-backup-check.mjs   # a backup goes back as it was
node tools/undo-check.mjs         # undo names, asks and takes back the right step
node tools/scene-check.mjs        # the recall window leaves out what it is told
node tools/speaker-check.mjs      # a speaker set says what its outputs really do
node tools/signal-path-check.mjs  # the no-sound view names the first thing in the way
node tools/integrations-check.mjs # the lighting layout and the installation cards
node tools/diagram-check.mjs      # every unit's block diagram: no line through a box, no socket missing
node tools/analysis-check.mjs     # the kept levels, their gaps and averages, and the scope's scale
node tools/help-check.mjs         # the hover help knows every setting and its paragraph
node tools/eq-compare-check.mjs   # A/B writes only what differs
node tools/diagnostics-check.mjs  # the connection check names the link that failed
node tools/rig-check.mjs          # every socket mark is backed by a reading
node tools/reliability-check.mjs  # one value reads the same wherever it is shown
powershell -File tools/install.ps1  # install or update as a logon app
./tools/export-signalrgb.sh         # regenerate the standalone plugin repo
node tools/shoot-console.mjs --scale 1 --out docs/img   # README screenshots
go build -o .tmp/rmediy.exe .
python -m compileall home_assistant_rmediy
python tools/ha-check.py          # the integration runs, not just parses
```

**Channel names were lost to a start-up race, not to TotalMix.** `Restore()`
skips any channel that already exists, and a meter message creates one on
sight with a generated name. `go s.listen()` used to run *before*
`s.Restore()`, so the few milliseconds in between were enough for the level
stream to manufacture "Output 1", "Output 2" and so on - each of which then
permanently blocked the saved name, because Restore would not touch a channel
that was already there. That is why the names kept vanishing across restarts
and had to be coaxed back by toggling *In Use*: the enable dump was the only
thing that could overwrite them. Restore now runs first, and where a channel
is created anyway a cached real name replaces a generated one
(`isGeneratedName`). Verified: 119 of 196 channels keep their real names
through a cold restart with no toggle.

Worth knowing for the next idea: making TotalMix re-dump from this end does
not work. Sending its usual `/set/level/peak 1` from a *fresh* UDP source
port, on the theory that it would look like a new remote, produced no dump at
all. There is no query either - a bare address is a write.

**The meter rate is two TotalMix settings, not a property of the protocol.**
With Peak Hold off and the bandwidth limiter at none, a UFX+ sends about
**20 Hz per channel** and 736 `/level` messages a second across the whole
desk, with no gaps. With either one on it is 2-3 Hz and the stream is absent
68% of the time. See the note below: every earlier figure recorded here -
0.8 Hz, 1.45 Hz, 4 Hz - was measured through one throttle or both.

Neither the hub nor the renderer sets the pace. The hub flushes at 20 Hz and
the console paints at 60 fps with a **1 ms** paint, zero frames over 50 ms,
and the newest data 35-250 ms old at paint time; the renderer has two orders
of magnitude of headroom. `GET /api/totalmix/status` reports `level_messages`
and `messages`, and `GET /api/console/stats` reports what the open pages are
doing, so this can be measured rather than argued about.

The ballistics are still time-based and the peak attack is still finite rather
than instant, because an instant rise meant the bar sat still for several
frames and then jumped, which reads as lag even though the paint loop is
healthy. They matter less at 20 Hz than they did at 2 Hz.

**The console's assets are cache-busted, and a stale page says so.** `app.js`
and `styles.css` used to go out with no ETag, no Last-Modified and no
Cache-Control at all. A response with no validators and no directive is not
"do not cache": browsers apply heuristic freshness and serve it from disk
without asking. So a rebuilt binary could serve new code that the open page
never fetched, and a fix looked like it had done nothing - or, worse, like it
had made things slower. A long debugging session went into chasing a
rendering problem in a browser that was quietly running an older copy of the
renderer.

Assets are now hashed at startup, `index.html` is rewritten to point at
`/app.js?v=<hash>`, hashed URLs are immutable-cached and everything else
carries an ETag with `no-cache` (one conditional request, then a 304). The
page reports the version it loaded, and `GET /api/console/stats` returns
`asset_version`, `stale_pages` and `cached_pages` - **check both counts are 0
before believing anything else that endpoint says.**

`stale_pages` alone is not enough, and the claim that stood here - that a page
too old to report a version counts as stale - was wrong. A page cached from
before the reporting code existed reports *nothing*, so it is counted as
neither a page nor a stale page; it appears only as a websocket client being
fed frames. `clients: 2, pages: []` is what a dead console looks like, and it
cannot be told from no console at all until those two numbers are compared.
That cost a second debugging session: a settings sheet whose every control was
correctly wired, in a page that had never loaded it. So the hub now records
each socket's `User-Agent`, `browser_clients` counts the ones that really are
browsers (Home Assistant's aiohttp and SignalRGB's XMLHttpRequest are not),
and `cached_pages` is the excess of browser sockets over reporting pages. A
reconnect does not clear it - the page re-opens the websocket without
re-fetching `app.js` - so only a hard reload does.

**Measure a meter's step response, never its autocorrelation.** Fitting a
time constant from the lag-1 autocorrelation of the output while driving it
with a square wave measures the *input's* period, not the filter's - a
perfectly instant meter following a 1 Hz square comes out looking enormously
slow, and a change that made the meters faster read as making them slower.
`tools/ballistics-check.mjs` drives a single 20 dB step at the 4 Hz the
source actually delivers and times 63% of it, separately for attack and
release, and fails if a face drifts past its limit. Current:

| face | attack | release |
| --- | --- | --- |
| digital | 17 ms | 267 ms |
| analogue (true VU) | 150 ms | 583 ms |
| dorrough | 133 ms | 133 ms |

For reference, TotalMix's own meters measured an effective ~453 ms from a
screen recording with both displays in frame (autocorrelation on real music,
so a different method - useful as a target, not as a like-for-like figure).

**A Dorrough average is not a VU.** Integrating amplitude and then taking the
logarithm, as a VU must, is very slow in dB terms near the bottom of the
scale: the Dorrough bar came out at a 1.7 s effective response that way and
the display looked dead. `averageBallistic` smooths in the dB domain instead,
where the response is symmetric and the constant means what it says. The true
VU face keeps the authentic 300 ms linear integration - it is supposed to be
slow, and the check gives it a looser limit for that reason.

**One integrator per channel per frame, and only one.** The surround view
felt sluggish while the identical data on the home page felt fine, and the
paint was never the reason: measured from the browser it takes **0.6 ms**, at
53 fps with no long frames. Two faults in the ballistics chain did it.
`surroundLevels()` ran everything through `ballistic()` and then each face
integrated *again* - `drawVU` with a 300 ms VU constant - so two low-passes
in series and about a second of settling. And because the ballistics are
keyed per channel in a shared map, the scope, the meter grid and the balance
rows each calling `surroundLevels()` advanced the same integrator three times
a frame, making the effective time constant depend on how many panels
happened to be drawn. `resolveLevel()` is now the single place a raw level
becomes a displayed one, called once per channel per frame in
`paintSurround()` and handed to all three painters; the faces draw what they
are given. It also keeps `raw` alongside `db`, because a Dorrough needs both
- the bar is the VU average, the floating segment is the true peak, and the
gap between them is the entire point of the display. That peak had been
reading an already peak-smoothed value.

**Paint cost is cached, not recomputed.** `cssVar()` used to call
`getComputedStyle(document.documentElement)` on every draw call - ten or more
per channel per frame, each forcing a style resolution. The surround view at
six channels asked for about two thousand style recalculations a second. The
same went for `parentElement.clientWidth`, read immediately after writing
`canvas.style.width`, which forces a synchronous reflow. Both are cached now
and invalidated on resize, theme change and view switch. The level-balance
rows were rebuilt with `innerHTML` every frame and are now built once per
layout.

**A canvas overlap is a geometry bug, and the canvas will not tell you so.**
Every face paints onto one shared bitmap, so a dial that reaches past its own
cell looks exactly like a neighbour drawn too wide, and nothing throws. Three
faults shipped that way. `drawVU` sized its radius from the full cell height,
so in any cell shorter than about 110px the arc crossed the channel name - and
a four-up grid made every cell shorter than that. Its tick labels at -5 and -3
are two VU apart on a 23 VU scale, which collide below roughly a 90px radius;
they are now measured with `measureText` and accepted in order of importance
only while they still clear the numbers already placed. And cells were laid
edge to edge, so two faces' borders shared a pixel column and a row of dials
read as one run-together block; there is now an 8px gutter, and an analogue
cell is `max(104, cellW * 0.72)` tall rather than `cellW * 0.62`, which left
room for neither the label band nor a usable radius.

`tools/layout-check.mjs` is what found all three. It swaps in a context that
records the bounding box of every primitive instead of rasterising - sampling
an arc over its swept angles, not its whole circle - then fails if any mark
escapes the cell it was handed, if artwork runs under the channel label, or if
two texts in a cell overlap. It reports which face, at which grid size, by how
many pixels and in which direction.

**`hidden` does not hide an element your own CSS gave a display.** The UA
sheet's `[hidden] { display: none }` is author-overridable, so
`.lvl { display: grid }` beat it: setting `host.hidden = true` to swap the
digital signal list for the VU wall changed nothing on screen, and because the
painter had already returned early to draw the canvas face instead, the ladders
sat there frozen at their last values - which reads as "the meters stopped",
not "a panel failed to hide". Three per-class `[hidden]` rules had been added
one at a time as each panel was caught; there is now one
`[hidden] { display: none !important; }` reset instead.

Switching the face also has to call `invalidateWidths()`. The cache is dropped
on resize, theme change and view switch, but a style switch swaps a DOM ladder
for a canvas, so the cached parent widths describe a layout that no longer
exists - and a canvas sized from the width its parent had while it was
`display: none` paints at nothing, which is indistinguishable from a frozen
meter. A face with no channels to show is now cleared rather than skipped, for
the same reason: a canvas keeps its last frame forever.

**A radial plot connected in channel order is a tangle, and it looks like
noise.** The surround scope walked its samples in the order the layout table
lists them: for 7.1 that is L(-30) R(30) C(0) SL(-90) SR(90) RL(-150) RR(150),
a path crossing itself four times. On a quiet mix the knot is small enough to
pass for a busy display. Side by side with DigiCheck's it is obviously not an
outline of anything. Sort by angle.

Smoothing it is where the second trap is. A closed Catmull-Rom through the
points in Cartesian space - the obvious way to round off seven samples - still
self-intersects: where neighbouring speakers differ sharply the curve
overshoots and loops past the centre. `radialOutline` interpolates the
*radius* over the angle instead, so the curve is star-shaped about the centre
by construction and every ray meets it exactly once; it cannot knot whatever
the levels are. The interpolated radius is also clamped between the two
samples it joins, so smoothing may round a corner but never invents a louder
channel. `tools/scope-check.mjs` flattens the recorded path and fails on any
crossing of non-adjacent segments, across four layouts and four deliberately
lopsided level sets.

Stereo has no speaker behind the listener, so its field is a fan and not a circle:
two points enclose no area, and the outline was a single line.

**The Dorrough's scale is a setting, not a constant.** A real 40-A runs -25 to
+14 VU, which at the -18 dBFS alignment bottoms out at -43 dBFS - above where
most of this desk's channels sit, so the meter read empty on perfectly good
programme. The top of the scale stays the hardware's, because that is where
the reference marks and the bands around them mean something, but the bottom now
follows `state.meterFloor` like the digital ladders, so all three faces agree
about what "nothing" is (-40 dB floor gives -22 VU, -90 gives -72). Peak hold
is the shared setting too; with it off the floating segment shows the
instantaneous peak rather than disappearing, because the gap between peak and
average is the whole point of the display. Ticks are generated from the floor,
and the scale end gives way to the decade tick when the two would collide -
`layout-check` caught exactly that at -42 against -40.

**A paint gate set to exactly the refresh rate halves the frame rate, at
random.** The meter faces were gated on `now - lastPaintAt >= 1000 / 60` and
the display is 60 Hz, so the gate was being handed the interval it was set
to. requestAnimationFrame timestamps jitter a fraction of a millisecond
either side of the refresh interval, so roughly a third of frames arrive at
16.4 or 16.6 ms and are rejected - and the next one, at 33 ms, is accepted.
Simulated over 600 vsyncs with realistic jitter: **383 paints, and 217 of the
intervals two frames long.** The meters ran at an irregular mixture of 60 and
30 Hz, which is seen as a stutter on a slow-moving bar, and is invisible in
every counter - the page reports a healthy 50-plus fps, the paint costs a
millisecond, no frame is long, and the stream underneath arrives at a clean
20 Hz. Three milliseconds of slack puts the gate below the jitter band: all
600 paint, every interval one frame. The slack is far less than one frame at
any refresh rate this runs at, so it cannot let two paints through in one
vsync.

The dash had no gate at all, which is the other half of the same story: a
board carrying a few hundred faces repainted on every animation frame while
the overview beside it honoured a setting. It is gated now, and the rate is
`meterOpts.paintFps` (60, 30 or 20) because the source is 20 Hz - the frames
in between are the ballistics interpolating, which is real smoothness bought
at a cost that scales directly with how many faces are on screen.

**The stutter that remained at 20 Hz was the source, and it needed a jitter
buffer.** With the paint gate fixed the page ran at 59 fps with a 5 ms paint
and the hub dropped nothing in steady state, and the dash still stuttered.
Timing one channel's arrivals for ten seconds showed why: TotalMix's 20 Hz is
not even. The median gap is 42 ms but one in ten is 83 ms or more, up to
160 ms - a missed beat or two about once a second - and a missed beat is a bar
standing still and then jumping, which no paint rate or ballistic can hide
because the reading has not arrived. `meterLevel` keeps each key's last few
readings with their arrival times and draws `delayFor(face)` ms in the past,
on the line between the two real readings either side: every reading is still
drawn exactly, only later. The delay is per face because the cost is not:
60 ms is most of a digital ladder's lag and nothing beside a VU's 300 ms, so
the defaults are 60 / 100 / 100. MADI keys bypass it - the ADI-8 QS reports a
band, and a line between two band edges crosses bands it never sent.

Measure arrivals by polling `/api/totalmix/meters` every few ms and timing the
value changes; the OSC log at `/api/totalmix/osc/log` samples and is useless
for intervals.

**Each meter keeps its own time** (`steppedThisFrame`). It steps once a frame, however many cards
show it, or its speed would depend on how many there are. The step is the time since this meter was
last stepped, for up to a second. It was the page's frame time, cut off at 250 ms, so after a slow
frame a bar stood 7 dB too high. After more than a second it begins at the level there is.

**Stopping a MIDI listener does not close its port.** gomidi's stop only takes the reader away.
The unit goes on sending into the open port, and from the 1024th message on rtmidi prints
"message queue limit reached" for each one. The ADI-2's listener was restarted that way, so
whoever calls stop has to call `Close` as well.

**A SysEx listener's buffer is a crash, not a tuning knob.** gomidi copies
SysEx into a fixed buffer without a bounds check, so a message one byte past
it panics on the MIDI callback thread, where nothing can recover, and the
server exits. The MADI level poller had 512 bytes; the rescan that found a
second converter brought a longer dump onto that port and the process died
with `index out of range [512] with length 512`. Every listener now uses
`sysExBuffer` (8 KiB), including the ADI-2's, which had been getting gomidi's
unstated 1024 default. `TestMIDIListenersHaveRoomForADump` parses the package
and fails on any SysEx listener not sized with it, including one that leaves
the size out.

**That was not the fix, and the server died again** with `index out of range
[8192] with length 8192`. The buffer is only a deadline: the Windows driver
hands a long dump over in 1 KiB chunks and gomidi appends until it sees F7,
so a dump longer than the buffer, or one whose F7 is lost, overruns any size
eventually. The fault is gomidi's missing bounds check, so the fix is in
gomidi: `third_party/gomidi-midi-v2` is the release in use with one patch
that drops an oversized message and counts it, wired in by a `replace` in
`go.mod`. `TestAnOversizedSysExDoesNotKillTheReader` feeds the reader a
chunked oversized dump and an unterminated one; against the unpatched copy
it panics with exactly the message the live server died of. A bigger buffer
is still worth having, so a real dump is not dropped. See
`third_party/README.md` before upgrading gomidi.

**`madi/<model>/<dev>/gr/<n>` is not a channel.** It is an A/D channel's
limiter gain reduction, published beside the levels with the same five-part
shape. `madiChannelsFromMeters` accepted any five-part key, so each one
became a second "ADI-8 QS Out N" carrying a gain-reduction figure as a level.
Anything that walks meter keys has to check the side is `ad` or `da`.

**Peak Hold is a property of each OSC remote slot, so a second slot can
carry TotalMix's own held peaks.** TotalMix's workspace
(`%LOCALAPPDATA%\TotalMixFX\last.<device>.xml`) stores `OSCLevelHold` and
`GlobalOSCSettings` inside each `<OscRemoteN>` block, not once. Measured with
slot 1 at Peak Hold off and slot 2 at Peak Hold on: slot 1 kept 22 Hz with
the same gaps as before, slot 2 sent about 40 level messages a second across
the desk (a held value only changes when the hold moves), its maxima matched
slot 1's within 0.2 dB, and the hold sat about 2.4 s and then fell at
13-17 dB/s. That contradicts the note further down that several slots cost
rate; that measurement had every slot identical and is not this case.

**There is no RMS over OSC.** `/set/level/rms` is not in RME's table and does
nothing: slots set to RMS and to peak at the same moment sent the same stream
(813 of 819 pairs identical), and switching one slot back and forth leaves the
maxima the same to 0.1 dB. The RMS switch in TotalMix's own window does not
reach OSC either: with it being toggled, the playback level was compared for
five minutes with Windows' peak meter for the same device
(`IAudioMeterInformation`), and it stayed on the true peak throughout. The console had an option for it, now removed;
`meter_source` is still read from old configs.

`hold_listen_port` takes slot 2's outgoing port. `totalmix_hold.go` keeps only
its levels - everything else it sends duplicates slot 1 - and serves them as
the `holds` topic while the slot has spoken within 3 s. "Send status cyclic"
on that slot is what keeps it talking when no hold moves, so leave it ticked.
The console's `deviceHold` uses those holds wherever a held peak is drawn and
falls back to holding locally the moment the frame goes stale, empty or
lacks the key. It never draws a hold below the bar, because the bar is a
smoothing delay late and the hold is not. The gain over holding locally is
the transient slot 1 drops in a missed update, which the held stream keeps.

**A dash surround card has its own speakers.** `lay` and `spk`
(`"L:in/0,R:in/1"`) on the item; whatever is unset follows the Surround page,
so a new card is the page and a second can be an input scope.
`surroundKeyFor` resolves card choice, then the page's patch for that layout,
then the page's bus and first channel. Anything keyed per speaker has to key
on the channel, not the speaker id: the scope's held peak was `scope:L`, so an
input scope and an output scope shared one. The Surround page's own layout,
bus and first channel are saved too - they were memory only, and the console
reloads itself on every rebuild, which put a 7.1 page back on 5.1 each time.

**The LFE display trim has to move both marks.** `lfeTrimmed` was applied to
a channel's average and not to its peak, so on the one channel it applies to
the Dorrough's persistence bar sat 10 dB above its own peak dot - impossible
on a peak meter - and at a quiet moment the untrimmed dot fell off the bottom
of the scale and the face printed `avg -41.4  pk --`. That is what the
subwoofer looking wrong was: not the data, which arrives at 21 Hz with no
stalls, and not the renderer, but two marks on one channel drawn against
different scales. `dbTrue` and `raw` stay untrimmed, because they are what
the numeric readouts print.

**The Dorrough is a dBFS meter, and it shows three things.** An earlier
build shifted its scale by the 0 VU reference and capped its span at 45 dB,
so a -45 dBFS signal printed as -27. A meter that prints a number the device
did not report is not a meter. The scale is now the floor to 0 dBFS like
every other face, the readout says `dBFS`, and the reference setting only
places the three reference LEDs and the bands around them. Per the hardware manual's Peak Display
Functions, average and instantaneous peak are *both* always shown and the
held maximum is the third, optional one - so `dorroughValues` returns
`{avg, peak, hold}` and the live peak is its own detector (`dpk:`), not the
bare sample, which had been printing `avg -48.1  pk -48.5`.

Its colours are the hardware's five bands mapped onto this theme's tokens
rather than a ramp, because the bands are where the reference marks and the
Normal Peak Range mean something. Unlit segments keep their band's hue at
low alpha, which is what the real face does.

Tick labels are placed by `measureText` in rank order and rejected on
collision, not by a width heuristic. The heuristic was a proxy that happened
to work in VU and broke the moment the units changed - `layout-check` caught
`-20` overlapping `-18` at four cell sizes. Both the measurement and the
rank sort are cached per floor.

**A held peak was never drawn on a mono Dorrough, and no check could
see it.** The two orientations each built their per-lane values by hand
and drifted: the horizontal one wrote its mono lane as `[{ avg, peak }]`
and left `hold` out, so `holdAt` came back null and the white marker was
simply absent. What was on screen was the live peak in its band colour,
which is indistinguishable from a peak hold that is working and happens
to sit on the peak - which is how it was reported. `dorroughSides` is
the one lane builder now, and it takes the values the caller already
resolved rather than recomputing them, because `dorroughValues` advances
a hold ballistic keyed per channel and calling it twice in a frame would
halve the hold time the same way two painters sharing an integrator
halve a time constant.

The reason no harness caught it is worse than the bug. `layout-check`
carried **its own** browser stub whose `getPropertyValue` returned `""`
for every custom property, so `theme()` filled its whole map with the
`#888` fallback and every colour in every face came out identical. Any
check of the form "is this mark a different colour from the one beside
it" was vacuously false. `tools/lib/sandbox.mjs` had the same fault with
a different constant - one colour for all tokens - and that is exactly
the second copy the stub was consolidated to prevent. There is now one
exported `tokenColour` that hashes the property name, both stubs use it,
and `layout-check` asserts by difference rather than against a colour
value: with peak hold off the face must not paint anything the same face
paints with it on, for mono and stereo at both orientations. Verified
against the restored bug - it names the mono horizontal case.

**The held-peak colour is a setting.** `meterOpts.holdColour` picks a
theme token (violet, clip red, neon, neon alt, plain) or "band", which
turns the distinct mark off. One resolver, `holdColour()`, serves the
digital ladder, the VU and both Dorrough orientations, because a setting
that moves three faces of four is worse than no setting: the one it
misses reads as a broken face rather than as an option that did not
apply.

**What a TotalMix meter has that ours did not is darkness.** Put the two
side by side - a screen recording of the UFX+'s own output strips against
the Dorrough wall - and the difference is not the bar, the colour or the
rate. It is that everything above TotalMix's bar is plain background,
where ours was the whole scale painted in full colour at 0.26 alpha. On a
dark theme that is not "off", it is "dimmer": the lit part was
distinguished only by being brighter, so the eye had to find a brightness
edge instead of the end of a shape, and two channels could not be
compared at a glance.

It is also what swallowed the floating dot. The gap between the bar and
the peak is dark on the hardware whatever its width, and punching one
segment out of a scale lit end to end cannot produce that - a dot in a
run of 0.26 neighbours is not floating, it is the brightest of a row. At
0.10 the span between them goes to near-background by itself and the dot
separates the way it does on the real face, which leaves the one-segment
punch-out covering only the case where the dot lands on the bar's own top
segment. The reference marks were kept lit at 0.75 for a while. They are not
lit on a real unit until the bar reaches them; see the 380-D note below.

**The floating dot needs a dark segment under it or it is not floating.**
A Dorrough's peak element is one LED and the one below it is held off, so
the dot always reads as separate from the bar. Without that gap the two
merge into a single run as soon as the crest factor falls to a couple of
dB - which is most programme material - and the display stops showing the
one thing it exists for. The same applies to a held maximum sitting just
above a live peak.

**The Dorrough face was checked against a photo of a 380-D set to -20.** One
LED is 1 dB. Red runs from 0 to -8, amber -9 to -18, three red LEDs at -19 to
-21, amber -22 to -31, green below: the bands are symmetrical about the
reference, so they move with the setting. The reference LEDs are dim until
the bar reaches them, and the peak dot does show there. The code had read the
reference with the wrong sign (`vuReference()` is already negative), so the
marks had never been drawn on the scale at all.

**A bar ends short of its held peak on every page, the mixer included** (`barBelowPeak`).
Dense music stays within 0.2 dB of its own peak for more than half the time, so bar and
mark were one block and small falls could not be seen. In TotalMix the two stand apart
because its bar is an RMS, which OSC does not carry. The figure is not touched.

**The bar is an average of peaks, and OSC offers nothing better.** RME's table
gives `/level` as "Peak level" and has no RMS command. `/set/level/rms` was
tried both ways round on the live desk and changed nothing: the same maxima to
0.1 dB. So without the RMS feed the bar sits near the dot, 0.0 dB apart in the median on
music, where a recording of a real 380-D has 6 to 11 dB. Drawing it a fixed 8 dB
lower was tried and taken out, because that distance belongs to the music. A
true average comes from the RMS feed. Without it no figure is printed for the bar,
because "avg" beside it was read, rightly, as a measurement.

That recording, read LED by LED over 633 frames, also shows the dot: one LED,
jumping up at once and falling about 30 dB/s, with an afterglow on the LEDs
beside it. `dorroughGlow` fades that by the clock, not per call. It never lights an LED inside
the gap. Without a dot (`level` mode) the bar gives way by one LED only, or it would
stand still whenever the level is near its held peak. TotalMix's own
peaks fall at about 17 dB/s, so ours cannot fall faster. The gap setting is only the least distance: when the two
come closer, the bar gives way.

A pair has the fine scale between its bars, FS at the top and .1 to 2.0
either side of R. Those are eleven LEDs each way, the same LEDs as the main
scale. `dorroughMode: "fine"` makes the LEDs mean that scale. A figure is
always the true level, so `printedLevel` takes the LFE trim off again.

**Batching the Dorrough's segments into one path per colour is slower.**
Measured at DPR 2 over 32 cells: 1.9 ms median before, 2.4 ms after, at a
-90 dB floor. `fillRect` is a fast path in the rasteriser; a path of ninety
rectangles has to be tessellated first. Reverted, and recorded so it is not
tried again. Run-to-run variance on that benchmark is about 30%, so compare
medians across several runs before believing a difference that size.

**The UFX+'s HOST and MADI lamps can be lit; the rest of STATE cannot.**
HOST means a host is attached over USB. "TotalMix is answering" proves
that and nothing else can produce the feed, but it is a false negative
the moment TotalMix is closed: the cable has not moved, the panel's lamp
is still lit, and ours went dark. The direct read is the driver
enumerating the unit's four MIDI ports, which Windows only does over a
live USB link, so the lamp is that with the TotalMix feed as fallback. MADI lock is provable from the other end: a converter
answering MIDI embedded in MADI channel 56 on UFX+ Port 3 or 4 can only be
heard over a locked input. WC, AES and the two ADAT lamps, and the four MIDI
ones, stay knocked back and labelled - there is no clock or sync address
anywhere in a live control mirror. The right column's labels were also one
row out of step with the left.

**The ADI-2's rear sockets are read from its parameters, not from its status
byte.** `Rear TRS Source` - Line 1/2 or Ph. 3/4 - is what makes the four
analogue output sockets markable at all, because the XLR pair and the rear
TRS pair are not the same output. `Source` on each of the three output
sections says what feeds it, which also settles whether the A/D is in
circuit; `Clock Source` settles which digital input is locked; `Digital Out
Source` settles the digital output. Deliberately *not* read: the status
byte's "active output" and "active line output" fields. They are in the dump
and their enumerations are not - the MIDI table's Status sheet stops at
"detailed description follows" - so turning a 1 into "XLR" would be a guess
printed as a reading.

**Meter display settings live in the browser, not in `config.yaml`.** The
gear on the Signal panel opens a native `<dialog>` holding orientation,
columns, auto scale, floor, 0 VU reference, peak hold and its hold time, and
the numeric readout; they persist to `localStorage` under `rmediy.meterOpts`.
They are display choices, so two people watching the same RMEdiy should be
able to disagree about whether their meters are upright.

Floor and peak hold appear both in the panel header and in the sheet. Both
write through one applier that mirrors every copy, because a setting that
reads differently in two places is worse than one that is hard to find - and
the markup carries the defaults, so `boot()` has to move all three controls
onto the loaded value or a saved -90 dB floor is in effect while every select
still reads -60.

`meterGrid()` is the single cell calculator for both the Signal wall and the
surround grid. An upright meter wants a narrow tall cell and a horizontal one
wants a wide short cell, so the natural cell size is a function of the face
*and* the orientation; before it existed the two walls each carried their own
magic numbers and had already drifted. `tools/layout-check.mjs` now derives
its cells from it instead of listing them - the old hand-written table had
gone stale, testing a shape the grid could no longer produce while missing
ones it did - and runs every face at both orientations: 102 combinations.

`drawDigital` and `drawDorrough` dispatch on orientation to a `…V`/`…H` pair
rather than rotating the canvas, which is the cheap way and rotates the text
with it - a label is unreadable sideways at 8px. Upright digital has no DOM
form, so on the overview it routes through the canvas wall: `drawn` there is
`style !== "digital" || isVertical()`, not a list of the canvas styles.

**Auto scale re-chooses twice a second with a 3 dB deadband.** A floor that
switches on a transient makes every meter on the page jump at once, and the
scale moving is far more distracting than a bar being short. It also has to
`buildStrips()`, because the strips' printed scale is baked into their markup
rather than drawn.

**An L/R suffix means mono, not stereo.** TotalMix sends no stereo flag over
Global OSC - checked on a live UFX+: `groupflags` is present on every send and
is 0 throughout, and the matrix addressing contradicts the names (destinations
mix even-only runs with odd indices). So pairing is inferred from the names,
the same way a person reads it off the TotalMix window, and the first rule
written was backwards. "Front(TV) L" and "Front(TV) R" are *two discrete mono
speaker feeds* in a surround bed, not a 2-channel programme - DigiCheck meters
them separately for the same reason, and naming each half individually is what
someone does when they think of them as separate channels.

A pair is stereo when TotalMix shows **one** name across both halves, which it
does by leaving the right half on its generated default: "Spotify" +
"Playback 64", "Main" + "Output 8", "ADAT 5/6" + "Playback 16". Two real names
means two channels. The one case nothing can settle is a named mono beside an
unused channel - "Back Center" + "Output 6" is indistinguishable from a named
stereo pair - so every strip carries a clickable ST badge that overrides the
guess, remembered in `meterOpts.pairOverrides`.

**The LFE needs its own display offset.** It carries a band rather than a
full-range mix, so on a shared scale it reads as nearly silent next to the
other speakers. `meterOpts.lfeTrim` (default +10 dB) shifts only what is
drawn; the figure in the note stays the true level and says so.

**Two unrelated things in one colour read as one thing.** The scope's
peak-hold trace was `--neon-2`, which is also the LFE disc in the middle of
the same picture. It is now the `--meter-peak` colour every other face uses for
a held peak, drawn as a hairline at lower opacity than the live edge.

**TotalMix does say which channels are stereo - in the matrix, not a flag.**
There is no `/stereo` address and `groupflags` is 0 on every send, so the
first attempt guessed from names and got two wrong. The real signal is how
TotalMix *addresses* a channel: a stereo pair is one strip, so it appears
only at its even index, while two monos are each addressed on their own.
`/mix/pb/62/.../fader` exists and `/mix/pb/63/...` never arrives, because
62+63 are the one Spotify strip; output destinations 0 and 1 both exist,
because Front L and Front R are discrete speaker feeds. Checked against
every pairing the user confirmed - Front L/R, Center, Subwoofer mono;
Spotify, Main, Phones 1 and 2 stereo - and it agrees with all eight, which
the name heuristic did not. Names survive only as a fallback for the seconds
before the dump lands, and an ST badge on each strip overrides either.

**Two TotalMix settings cap the meter rate, and either one alone is enough
to ruin it.** Both are in Options -> Settings -> OSC: **Peak Hold** and
**Bandwidth limitation**. Measured on one output with music playing:

| | limiter 500 kB/s | limiter none |
| --- | --- | --- |
| Peak Hold on | - | 2.7 Hz, decay 2.2 dB/s |
| Peak Hold off | 3.3 Hz | **21 Hz, decay 17 dB/s** |

With both off: 736 `/level` messages a second across the desk and **no gaps
at all**. With either on, the stream is absent about 68% of the time in
two-second stalls, which is what reads as a frozen meter that then jumps.
Reproduced three times at 20.1, 20.8 and 21.2 Hz.

Peak Hold changes the value, not just its rate. With it on the level falls at
about 2 dB/s - nearly nine seconds for 20 dB - so the bar hardly moves. That
was mistaken for a slow envelope baked into the protocol, when it was simply
a held peak. With it off the same signal falls 20 dB in 1.2 s, an ordinary
PPM. At 2 Hz the decay also cannot be measured honestly: the level arrives in
0.8 dB steps about 400 ms apart, and joining those dots gives a slope that
describes the sampling, not the meter.

`Send Peak Level Data` in the same panel is not a peak-versus-average choice.
It is the master switch for the level stream - unticked, the feed stops, at
1 update in 25 seconds.

An earlier note here said the opposite of all this: that the limiter at
500 kB/s gave 4.0 Hz against 1.45 Hz with it off, so leave it on. That is
wrong, and it cost most of a session, because a counter-intuitive result
nobody re-tests becomes a fact. Two faults produced it. It was measured on
the aggregate `level_messages` counter across 196 channels, where an idle
channel and a busy one average into a figure that describes neither - three
consecutive 30-second windows at one setting gave 94.1, 83.5 and 115.4
messages a second, a spread wider than the effect being claimed. And the
per-channel figure was derived by dividing by the channel count rather than
watching a channel. Watch one channel you can see, over a window long enough
to contain a stall, and alternate the settings rather than running A once and
B once.

**Several OSC remote slots carry one identical stream, and cost rate.**
TotalMix supports four remote controllers, so the obvious idea is to run
several and merge the feeds. With slots 1, 2 and 3 enabled at once each
received exactly 1729 `/level` messages over the same 25-second window with
the same 41 ms gaps - one stream fanned out, not independent schedulers - and
running three instead of one took the aggregate from 90.4 to 68.3 messages a
second. The per-slot bandwidth setting had no effect on the other slots.

**"Responsive for a few seconds then lags" is the connect burst, not a leak.**
Worth writing down because it cost a long hunt. TotalMix dumps everything on
enable, which feels live, then settles. Three things were ruled out with
measurements rather than argument - the client (`tools/soak-check.mjs`, 4000
frames, frame cost and every retained Map flat), the hub (`frames_dropped` now
in `/api/console/stats`, 0 with two clients), and the renderer (0.2-0.4 ms a
frame). Nothing downstream of TotalMix is the constraint.

**Several OSC remote slots carry one identical stream, and cost rate.** Worth
recording so it is not tried again: TotalMix supports four remote controllers,
and the obvious idea is to run several and merge their feeds. Measured with
slots 1, 2 and 3 enabled at once, each received exactly 1729 `/level` messages
over the same 25-second window with the same 41 ms gaps - the same stream
fanned out, not independent schedulers. Running three instead of one also took
the aggregate from 90.4 to 68.3 messages a second. The per-slot bandwidth
limiter setting made no difference to the other slots either.

**The ballistics are five settings, not five constants.** Peak attack and
release, the Dorrough average, the VU integration and the peak fall rate are
all in the settings sheet with Fast/Standard/Slow presets, because "the meters
feel slow" was otherwise an argument rather than something anyone could
change. `tools/ballistics-check.mjs` measures the presets and fails unless
Fast comes out at least 1.5x quicker than Slow on every face - a dialog that
writes somewhere the maths does not read fails silently, with the meters still
working perfectly at their old speed.

**The mixer is TotalMix's three rows, and a submix is an output you click.**
The first version was one flat strip list with a bus filter and a Submix
dropdown in the toolbar, and the dropdown dimmed *every* strip that was not
feeding the chosen output - outputs included. So picking "Main" dimmed all
the other outputs as though they were sources that had failed to route, and
the output actually chosen looked no different from the rest. Nothing threw;
it simply did not mean anything.

TotalMix is three fixed rows - hardware in, software playback, hardware out -
and you choose a submix by clicking an output, after which the two rows above
show what they are sending into it. So: the rows are the layout and each
scrolls sideways rather than wrapping (a row that wraps is no longer a row);
the bus filter hides rows instead of filtering one list; the chosen output is
marked `data-selected` in `--neon-2` so it cannot be confused with the
sources lit in `--neon` that feed it; and the output row never dims, because
those strips are other outputs, not unrouted sources. An output the matrix
never names as a destination is marked unselectable rather than offering a
click that does nothing.

`tools/mixer-check.mjs` asserts the semantics: exactly one output selected,
no output ever marked routed, and a source lit if and only if it has a send
above the floor into the chosen output. A send sitting at -650 dB is routed
but closed and must stay dark.

**The strip is TotalMix's strip now, and the differences were read off a
screen recording rather than remembered.** Their order, because it is the
order the desk teaches: name band, pan knob, mute and solo, the peak
numbers, then the body - meters hard left, the printed scale, the fader,
the chips that open the processing - and the fader's value underneath.
Four things came out of putting the two side by side at full resolution.

**A mono output prints "MONO" where the knob goes.** A mono input keeps
its knob, because a mono source is panned into whichever stereo submix it
feeds; an output is one socket with no second side to sit between.
Checked on the hardware outputs row, where Front(TV) L, Center, Subwoofer
and ADAT 1-4 all read MONO while Back Center and ADAT 5/6 carry a knob,
and on the inputs row, where the mono Mic 11 and Mic 12 carry one. The
mirror cannot settle it - `/output/N/balpan` is present on both - so this
is TotalMix's rule, not a reading. Drawing a knob anyway is not cosmetic:
balance on a single speaker feed is a control that cannot do anything.

**A pair is one strip.** The right half has no address in the matrix, so
a strip of its own carried a fader that wrote nothing and a meter copied
from the left half - indistinguishable from a working strip. It also
meant a mono channel drew two identical bars, because the painter fills
both lanes from one value when it only has one. Lane count, peak-number
count and the strip list all come from `channelGroups()` now, and the
pairing is part of `channelSignature` or an ST override redraws nothing.

**A slash name is TotalMix naming the pair, and outranks the matrix.**
"ADAT 5/6", "MA 33/34", "PH 9/10". The first version checked the numbers
against the channel index and that cost the obvious case: software
playback 15/16 is named "ADAT 1/2", because the number is the port within
its own block. The check is consecutive-and-odd-first instead. With it,
playback reads AN 1-8 mono, PH 9/10, PH 11/12, AES, ADAT 1/2, ADAT 3/4,
ADAT 5/6 - which is what TotalMix shows, and is not what the matrix alone
produced.

**The scale is printed on every strip again.** One sticky ruler per row
was the right call while the strips carried no numbers, and the wrong one
here: TotalMix prints 0 6 10 20 40 60 on every strip because the scale is
what makes the cap and the bar readable against each other, and a ruler
thirty columns back along the scroller is not a reference for either.
Unsigned, as TotalMix prints it. The ticks sit at the column's edges with
real space before the digits - jammed against them they read as minus
signs, which makes an unsigned scale look signed.

**The fader cap described in this file had never once been on screen.**
`.fader::-webkit-slider-thumb` is (0,1,0) and the generic
`input[type="range"]::-webkit-slider-thumb` further up the sheet is
(0,1,1), so every rule in the fader block lost on specificity: the track
stayed 2px and the cap stayed the generic neon block with a glow. Adding
`appearance: none` did nothing on its own, because losing a cascade is not
the same as not being applied. The selectors are `input[type="range"].fader`
now. Worth knowing generally: a themed control in this sheet has to beat
the element+attribute rules near the top, and nothing warns when it does
not - the control still works, it just looks like every other slider.

**A fader and a knob move on a drag, never on a click.** A range input
jumps to wherever you press, so a stray click on a 30px knob threw the pan
hard over and a stray click on a fader slammed the level - a write to the
desk from a gesture nobody meant as one, found out about by ear. TotalMix
moves neither on a click. `wireDragOnly` swallows the pointerdown, which
is what performs the jump, and drives the value from the movement instead,
dispatching the same input event so everything downstream is unchanged.
The keyboard still works because the control
is still an input, which is why it was not replaced with a bare div.

**With a submix chosen, nothing dims.** Fading the two source rows to 0.3
was the first version and it is wrong for the reason TotalMix does not do
it: an unrouted strip is still a live channel with a meter worth watching,
so marking a handful of strips turned most of the desk off. Checked
against TotalMix with ADAT 13/14 selected - every strip in the window
keeps its brightness, its meters and its numbers, and the ones feeding the
submix are picked out by a background tint and a coloured name. A mark
that adds signal beats a mark that removes it everywhere else.

**Three more harness stubs invented failures, all the same shape.**
`style: {}` in six harnesses, so `style.getPropertyValue(...)` was
`undefined` and an ordinary DOM read threw in the test and worked in the
browser; a `window.addEventListener` that swallowed its argument, so
anything built on window-level events was untestable by construction and
the harness could not tell that from working; and no `Event` constructor,
so code that re-dispatches one could not run at all. That is now five
times this file has recorded the same fault in a different copy of the
same stub. `makeStyle()` is exported from `tools/lib/sandbox.mjs` and used
by all six, the window records its listeners, and `Event` exists. When
adding a harness, take the stub from that module - do not write a literal.

**The same ruler thirteen times is most of what "cluttery" meant.** Every
strip printed its own `-6 -12 -20 -30 -40 -60` scale, so a row of thirteen
strips carried thirteen identical rulers, each eating 20px of a 104px strip.
The scale is the same on every strip by definition, so repeating it carries
no information. It is now one `.strip-ruler` per row, `position: sticky;
left: 0` *inside* the scroller - which both keeps it on screen while the
strips move and makes it a grid item, so it lines up with the strip bodies
instead of needing an offset kept in step by hand.

It still needs one number: how far down the body starts. `--strip-head-h`,
`--strip-peak-h` and `--strip-body-h` are declared once in `:root` and the
ruler's pad is `calc()`d from them, because a copied 46px goes silently out
of true the first time a header grows a line.

The strip also lost height it was not using - body 178px to 128px, and mute,
solo and the fader value went from three stacked rows to one - and the meter
went from 11px wide to 18px, taking the width the scale had been using. It is
the thing you are meant to be reading. Rows fold from their header, and a
folded row builds no strips at all, so folding one is cheaper as well as
shorter.

**The mixer's controls went one way, and its faders were destroyed
mid-drag.** Four faults, each invisible on its own, which together read as
"the faders don't work, the buttons don't toggle, and the page flashes".

A channels frame arrives whenever anything on the desk moves - including
the fader being dragged, because the server publishes its own optimistic
update - and `setChannels` rebuilt every strip on every one. The fader
under the pointer was replaced, which ends a drag, and every strip blinked.
It now rebuilds only when `channelSignature` changes (key, id, type, index,
name, colour, and the silent set when Hide silent is on); a value is
written into the strip that exists.

Mute and solo flipped the button's class and left the channel alone, so
the next frame wrote the old state back and the click after that sent the
same value again. The click now reads and writes the channel, and a pending
mark stops a frame built before the server took it from undoing it. The
same shape was on the server: `SetControl` sent the OSC and never touched
the mirror, so every switch on the page sprang back on the next controls
frame. `Send` now reflects a write through `applyOSC`, the path real
feedback takes, for any address TotalMix has reported plus any `/mix/`
send; a command such as `/set/level/peak` is not state and is not
mirrored.

An output's fader is `/output/N/volume` and its pan `/output/N/balpan` -
there is no `/output/N/fader` in a live UFX+ mirror - so output faders were
writing an address TotalMix does not have, and their feedback was never
mapped, which left every output strip at its default level.

With a submix chosen, an input or playback fader is now that send, as in
TotalMix; it had been writing the main destination's (the lowest output,
Front L on this desk) whatever was chosen.

`tools/mixer-controls-check.mjs` drives the real handlers: it fails on the
committed build with all of these and passes now. Note that app.js boots
itself and `boot()` calls `wire()`, so a harness that calls `wire()` again
registers every listener twice and each click toggles straight back.

**A stub without a `dataset` turns an ordinary DOM write into a harness-only
crash.** Both the mixer and soak harnesses had a `parentElement` that was a
bare `{ clientWidth }`, so `section.dataset.folded = ...` threw in the test
and worked in the browser. Stubs model elements: give them `dataset`,
`style` and `classList` or they invent failures.

**Two deployment paths fight over port 3333, and the loser fails silently.**
Once RMEdiy is installed as a logon task there is the installed copy under
`%LOCALAPPDATA%\Programs\RMEdiy` *and* whatever `dev-up.sh` starts. The
second one to start cannot bind, so it exits or idles while the first keeps
answering every endpoint - a restart that looks completely successful and
serves the previous build. Caught only because `serving-check` compares
hashes: "the running binary serves app.js 66110811871e but the working tree
has 6786d84dddb3". `dev-up.sh` now reads the port's owner out of `netstat`,
resolves its image path, and if that is the installed copy it updates *that*
binary and restarts the task rather than starting a rival. So "restart the
server" means one thing however the server was started.

**Never debug without checking which build is running. `./tools/dev-up.sh`.**
Two long sessions have now been lost to this, and the second was the worse
one: an entire settings sheet declared broken, when every id matched, every
handler was written, every function it called existed, and the page simply
had never loaded any of it. Both failures are silent by construction - the
server answers every endpoint, the meters move, and the thing you just wrote
is absent with no error anywhere.

Three copies of the console have to agree and nothing used to compare them:
`web_static/app.js` on disk, the copy `//go:embed` baked into the running
binary, and the copy the open browser is executing. `tools/serving-check.mjs`
hashes all three the way `internal/console` does - sha256, first 12 hex - and fails
naming which pair disagrees. `./tools/dev-up.sh` is the only way the server
should be restarted: gofmt, vet, `node --check`, build, stop, start, wait for
health, then run that check, so a restart cannot finish quietly against a
stale binary.

The browser half is now self-healing. Every websocket frame carries the
server's asset version in `av`, so a page learns within one frame of
reconnecting that the binary moved underneath it, and reloads itself -
`checkBuild` in app.js, guarded by `sessionStorage` so a reload that does not
fix the mismatch warns once instead of looping. A rebuild therefore refreshes
every open page by itself. The one case it cannot help is a page cached from
before `checkBuild` existed: it has no such code, so it needs one last
ctrl-shift-R, and `cached_pages` is what tells you it is there.

**A `<script>` without `defer` cannot see markup written below it, and an
`if (el)` guard turns that into silence.** The meter settings sheet was
declared dead three times before this was found. Every id matched, every
handler was written, every function they call existed, `node --check` passed,
the Go tests passed, and the console smoke test painted every view. The
`<script src="/app.js">` sat on line 490 and `<dialog id="meter-settings">` on
line 491 - one line below. A classic script runs the instant the parser
reaches it, so the dialog did not exist yet, `$("#meter-settings")` was null,
`if (sheet && openSheet)` was false, and the entire binding block - fifteen
controls, both gear buttons, the Response presets - was skipped without
throwing anything. Everything else on the page worked, because everything else
is declared above line 490.

No harness could have caught it: they build their id map from the whole file,
so document order is invisible to them by construction. `settings-check` now
lints it directly - if app.js is loaded without `defer` (or as a module) and
any `id=` appears below the tag, it fails and names them. The tag is now
`defer` *and* last in the body; keep both.

The diagnosis came from the page itself, which is the other half of the
lesson. `POST /api/console/error` and `GET /api/console/errors` exist because
a browser exception was previously invisible from here: the server answers
every endpoint, the meters keep moving, and "that button does nothing" reads
identically to an unbound handler, stale code, a CSS fault or a throw. The
console now reports uncaught errors, unhandled rejections and guarded handler
failures, plus a one-shot boot probe carrying the gear's real
`getBoundingClientRect`, computed style and `elementFromPoint` - so a 0x0 or
covered control is distinguishable from dead code. `reportError("gear-click",
...)` proving the click arrived is what closed this out.

Two traps in that probe worth keeping in mind: a control on a hidden view
measures 0x0, which is correct rather than broken; and `showModal()` throws
`InvalidStateError` on an already-open dialog, which would kill the button
permanently, so `openTheSheet` closes first.

**A handler nothing ever fires is a handler nothing ever tested.**
`tools/console-smoke.mjs` stubs `addEventListener` as a no-op and never calls
`wire()`, so for all its coverage it proved only that the renderers run - not
that a single control does anything. The meter settings sheet shipped with all
17 ids matching, every handler written, every function it calls defined, and
`node --check`, the smoke test, the layout check and the Go tests all green.
Whether a click reached any of it was simply never asked.
`tools/settings-check.mjs` records listeners, dispatches real events and
asserts the model moved: that the gear opens the dialog, that each of the 15
controls changes `meterOpts` or `state`, that choosing a Response preset both
applies all five numbers and survives the `syncOptForm()` rewrite that follows
it, that the settings reach `localStorage`, and that Reset restores the
defaults.

**Screenshots are captured, not taken by hand.** `tools/shoot-console.mjs`
drives Chrome over the DevTools protocol. Chrome's own `--screenshot` flag is
not enough: it photographs the viewport of a URL, and the meter face is
`state.meterStyle`, held in memory rather than in `localStorage`, so the VU
and Dorrough walls cannot be reached by URL at all - the button has to be
clicked. Views are addressable as `#mixer`, `#surround` and so on, which also
means a reload stays where you were; note that navigating to a hash scrolls
that element into position, so the tool resets the scroll or every picture
loses its header.

Two things the screenshots found that no harness had: every mixer strip was
ellipsising its own name to make room for an index chip printing the number
the name already ended in, and the overview's two columns were stretched to
equal height, leaving Main Out as a mostly empty box about 500px taller than
its contents. Both had been on screen for a long time. A picture is a cheap
test of things no assertion is watching.

**Run the console smoke test after touching `web_static/app.js`.** `node --check`
proves the file parses and nothing more. An edit that updated four call sites
but failed to insert the function they called shipped a console that threw
`ReferenceError: ballistic is not defined` on every animation frame — while
every Go test passed and every API endpoint answered correctly. The server was
healthy and the page was dead.

**And `node tools/signalrgb-smoke.mjs` after touching the SignalRGB plugin,**
for exactly the same reason. The plugin shipped with `GRID`, `vLedNames` and
`vLedPositions` used in three places and declared in none. It parsed
perfectly, SignalRGB loaded it and created the subdevice, and then every
`Render` threw a ReferenceError into a log nobody reads - the symptom was
"SignalRGB colour sync is not working" with no error anywhere. The smoke test
stubs `device`, `service` and `XMLHttpRequest`, runs the real lifecycle, and
asserts a push reaches the right endpoint, that an unchanged canvas does not
spam, that a dim colour is boosted, and that discovery announces a controller.

`tools/console-smoke.mjs` stubs enough of a browser to load `app.js` for real,
asserts the identifiers the renderers depend on exist, feeds it the frame
shapes the server sends (including classic stereo meter keys and a dialect
mismatch) and paints every view twice, so the ballistics decay path runs too.
It exits non-zero on any ReferenceError or thrown exception.

**Releases are built by GitHub Actions, not by `make release`.** `make
release` builds for the host only, which is why v0.1.0 and v0.1.1 shipped
`rmediy.exe` and `rmediy-screencapture.exe` and nothing else - no Linux, no
macOS, despite `build-darwin` existing in the Makefile. rtmidi is C++, so
every build needs cgo (`-lasound` on Linux, CoreMIDI on macOS, winmm on
Windows), and cross-compiling cgo from one host needs a C++ toolchain per
target; a runner per platform is simpler and builds natively.
`.github/workflows/release.yml` builds Linux amd64/arm64, macOS arm64/amd64
and Windows amd64, both variants each, and writes `SHA256SUMS` itself.
`ubuntu-24.04-arm` is free for public repos, and the Pi in §6 is a real
deployment target.

It also closes the trap below permanently: CI builds from the tag, so a
binary cannot predate the commit it is supposed to carry, and the workflow
greps each binary for a string from a recent change before uploading it.
`.github/workflows/ci.yml` runs gofmt, vet, both tag sets, `-race`, the nine
headless console harnesses and `compileall` on push and on every pull
request.

Note that `-trimpath` is deliberately absent. Altering the build to change
the binary's signature is evasion of the user's security software, as §12
records, and that applies to CI as much as to a local build.

**A release is built by `make release`, which starts with `clean`.** That
removes `dist/` entirely, so nothing hand-written survives there - a set of
release notes staged in `dist/` was deleted by the next build. Notes belong
outside it. The target also writes `SHA256SUMS` itself now; the first release's
checksums were worked out by hand, which means they proved nothing about the
artifacts and would not have caught the real mistake that happened: the
binaries were built *before* the last commit, so the published pair predated
the fix they were supposed to carry. Check that `strings` finds a symbol from
the newest change in both binaries before uploading them, and that only the
capture build mentions `kbinani/screenshot`.

`make build`, `make build-win`, `make build-darwin`, `make install` are in the
Makefile. CGO is required (rtmidi). `go.mod` requires Go 1.26.12, fetched
automatically under `GOTOOLCHAIN=auto`.

### Running a disposable instance

Never test against the repo's own `config.yaml` — RMEdiy rewrites it when the
console saves. Copy the binary and a modified config into a scratch directory:

```bash
mkdir -p .tmp/smoke && cp .tmp/rmediy.exe .tmp/smoke/
sed -e 's/port: 3333/port: 3344/' -e 's/enabled: false/enabled: true/' config.yaml > .tmp/smoke/config.yaml
(cd .tmp/smoke && ./rmediy.exe -headless > run.log 2>&1 &)
```

Background it in its own subshell and give it a few seconds; the process blocks
on a signal, so do not wait on it from the same shell call.

### Driving the OSC path without TotalMix

This is how the meter pipeline was verified. It sends OSC to the port RMEdiy
listens on, exactly as TotalMix would.

```python
import socket, struct

def padded(b):
    b += b'\x00'
    while len(b) % 4:
        b += b'\x00'
    return b

def osc(addr, *args):
    out = padded(addr.encode())
    out += padded((',' + ''.join(
        'f' if isinstance(a, float) else 's' if isinstance(a, str) else 'i'
        for a in args)).encode())
    for a in args:
        if isinstance(a, float):
            out += struct.pack('>f', a)
        elif isinstance(a, str):
            out += padded(a.encode())
        else:
            out += struct.pack('>i', a)
    return out

s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
dest = ('127.0.0.1', 9002)          # totalmix.listen_port
for packet in [
    osc('/status/device', 'Fireface UFX+'),
    osc('/level/in/0', -22.5),
    osc('/level/out/0', -0.1),
    osc('/input/0/fader', -12.0),
    osc('/input/0/mute', 1),
]:
    s.sendto(packet, dest)
```

Then read it back:

```bash
curl http://localhost:3344/api/totalmix/meters    # {"in/0":-22.5,"out/0":-0.1}
curl http://localhost:3344/api/totalmix/status    # online:true, device:"Fireface UFX+"
curl http://localhost:3344/api/totalmix/channels
```

A raw websocket client (handshake, frame parsing, no dependencies) was used to
confirm the push path: on connect it receives a `status`/`channels`/`adi`/`meters`
snapshot, then live `meters` frames as OSC arrives, and a `status` frame when the
watchdog flips `online`. If you need it again, the handshake is a plain
`GET /ws` with `Upgrade: websocket`, `Sec-WebSocket-Key: <base64 of 16 random
bytes>` and `Sec-WebSocket-Version: 13`; the server never masks, so frames are
`[b1, b2, payload]` with the length in `b2 & 0x7F` (or the next 2 or 8 bytes).

### What the tests cover

21 tests, all fast and hardware-free:

- `bitman_test.go` — SysEx encode/decode round-trips against the documented examples
- `discovery_test.go` — port-name normalisation, in/out pairing (including the
  refusal to pair with an unrelated port), model signatures, SysEx reply parsing
- `totalmix_test.go` — OSC codec, display-string parsing (including `"-1,5 dB"`
  and `"-oo dB"`), meter-key mapping in both dialects, feedback → channel state,
  on-demand discovery and its bound, `channel_base`, the empty-argument refusal,
  dB scaling round-trips, snapshot isolation

---

## 7. Operational notes

- Saving config from the console writes `config.yaml` and reports
  `restart_required`. MIDI ports, OSC ports and the HTTP bind address are only
  read at startup.
- The API key is never returned by `GET /api/config`; it reads as `"configured"`,
  and sending that value back preserves the existing key.
- The console remembers the API key and the theme in browser local storage.
- `device.server.ip: 0.0.0.0` exposes the console on the LAN. Set an API key
  first.
- The OSC listener binds all interfaces, so TotalMix can be on another host.

---

## 8. Open work

1. **The DIN MIDI / Mackie Control backend (option 3).** The agreed next feature.
   It needs: a MIDI backend talking Mackie Control over the interface's DIN
   ports, bank tracking (Mackie is 8 channels per bank, so full state means
   paging), meter decoding from channel-pressure messages, CC7 on channel 1 for
   main volume while the host is asleep, and a mode where feedback stopping
   switches RMEdiy from OSC to volume-only. Use a class-compliant USB-MIDI
   interface; cheap unbranded cables drop SysEx and running-status bytes.
   Unverified: whether the unit treats a sleeping USB host as "offline" and so
   re-enables stand-alone MIDI.
2. ~~Confirm the inferred Global OSC addresses.~~ Done against RME's table. Not
   used yet: `loadpreset`, `/layout/load`, `/showwindow`.
3. **Channel names from TotalMix.** Channels are currently named "Input 3" and so
   on. If TotalMix reports the user's own names, use them.
4. **Snapshot and workspace control**, plus the `/controlroom` extras (dim, mono,
   speaker B). Note that loading a snapshot sends no feedback, so shadow state
   has to be updated optimistically.
5. **Wake-on-LAN** from RMEdiy itself, so the API can wake a sleeping TotalMix
   host rather than leaving it to a Home Assistant automation.
6. **`/api/config` validation.** A `PUT` currently trusts the body; a bad channel
   count or port is only caught at the next start.
7. ~~Low Vol Ref reads outside its range.~~ Fixed: 0.5 dB parameters are ÷2.
8. **Classic-mode meter curve.** Classic level messages are normalised 0…1 and
   are converted with the fader taper, which is inferred rather than documented.
   Global OSC sends real dB, so this only affects TotalMix 1.96–2.0.
9. **OIDC / forward auth.** See below; the single shared API key is the only
    authentication today.

## 9. MADI devices over MIDI — investigation record

RME Premium Line units (ADI-6432, ADI-648, ADI-642, ADI-8 QS, Micstasy, MADI
Bridge) are remote controlled with a documented SysEx protocol:

```
F0 00 20 0D <model> <device> <command> ... F7
```

`00 20 0D` is the manufacturer id, `<model>` is the product, `<device>` is
00h–7Eh for one unit or 7Fh to broadcast, `10h` requests status, `11h` requests
level meter data, `20h` sets a value, `30h` is a value response and `31h` a
level response.

**A model id is read out of that model's own manual, never inferred from its
neighbours.** The Premium Line converters sit in a `0x6x` block - 62h ADI-642,
**63h ADI-6432**, 64h ADI-648, 66h Micstasy, 67h MADI Bridge - and the
**ADI-8 QS is 41h**, outside it entirely (its manual, ch. 19.1). RMEdiy
carried it at 65h for a while, guessed from the block, and the cost was
most of a session: a request addressed to a model nothing recognises draws
no reply and no error, so the line reads exactly like an unplugged cable.
Three scans, a device-id sweep and a passive listen all came back empty and
the cabling got the blame. `madi_models_test.go` pins the documented ids and
forbids 65h for that reason. RME embed
MIDI invisibly in the MADI stream (channel 56 user data), so a converter on the
far end of a MADI cable appears on a MIDI port of the host interface. On a
Fireface UFX+ that is **MIDI Port 3 (optical) and Port 4 (coaxial)**.

`madi.go` implements this: `ScanMADI` sweeps every RME-looking port, and
`ListenMADI` watches without transmitting.

**Two things silence a converter, and neither is the cabling.** The model id
above is one. The other is on the ADI-8 QS's front panel: its REMOTE button
selects AES, MIDI or OPTN (the Option slot, which is the I64 MADI card here),
and **it answers over MADI only when OPTN is the sole selection**. With MIDI
selected alongside it, the unit is silent and nothing on the panel says why.
Udit found that one; it is what finally brought the unit up.

The matching correction is about the ring itself. An earlier note here, and a
section of SETUP.md, argued from the ADI-6432 manual's sentence *"The MIDI
input signal will never be transferred directly from MADI to MADI"* that a
6432 in the middle makes everything behind it unreachable, and recommended a
particular cable order on that basis. The live rig contradicts it: with
`UFX+ -> ADI-8 QS -> ADI-6432 -> UFX+` - the order that reasoning called
impossible - both converters answer. The sentence may well describe something
real, but not that. It was documentation reasoned from rather than measured,
which is the failure mode this file exists to catch.

Worth keeping because it is true and was the other half of the confusion:
**healthy meters prove nothing about the remote-control path.** The 6432's
MADI output carries its own AES inputs whatever reaches its MADI input, so
audio can arrive at the UFX+ perfectly while every remote request goes
unanswered.

**Result against the live rig (ADI-6432 + UFX+ over USB): it works.** A scan
returns model `0x63` at device id 0 on **UFX+ MIDI Port 3**, with a full
parameter dump:

```
F0 00 20 0D 63 00 30 00 50 01 34 02 34 03 00 04 12 ... F7
```

An earlier version of this section recorded the opposite - three probe
attempts finding nothing, and the conclusion that MIDI over MADI was not
reaching the driver. **That conclusion was wrong**, and it is worth
understanding why it survived, because the evidence for it looked strong: a
broadcast sweep, a 29-second device-id sweep and a passive listen all came
back empty, and a passive listen seeing *nothing* is exactly what a dead
transport looks like. The check that would have settled it was written down as
step 1 and never run - whether RME's own `MIDIRemote.exe` sees the unit. It
does. Once that is known, every other explanation is ruled out and the fault
has to be local.

What the earlier scans were missing is not recorded, since the code that ran
them has changed since; `looksLikeRME`, the name-based out-port pairing and
the ADI-2 port exclusion all postdate those attempts. The lesson that
generalises is the one about step 1: when a probe finds nothing, run the
reference implementation before concluding the transport is at fault, because
"nothing replied" and "we are not asking correctly" produce identical
evidence.

**The real reason it never appeared in the console is simpler, and is not a
protocol problem at all.** `ScanMADI` was called from exactly one place, its
HTTP handler. Nothing probed at startup, so a converter that was plugged in,
powered and answering stayed invisible until somebody pressed Scan - and the
device rail, the only place it would ever have been mentioned, was the one
thing that might have prompted anybody to press it. `StartMADIDiscovery` now
runs a pass at boot.

That pass broadcasts to each model and listens, rather than sweeping every
device id: **3.4 s against 29 s**, which is the difference between something
that can run every boot and something that cannot. The full sweep stays behind
the Scan button, for a unit whose "MIDI Remote offset" has been moved off the
default - a device that answers only its own id is silent on a broadcast, and
that is the case the sweep exists for.

The pass also repeats on `madi.rescan_seconds` (default 300, -1 for startup
only), so a converter powered on after RMEdiy turns up without a restart.

The trap in repeating it is losing a device rather than finding one. A port
held by another application - RME's own MIDIRemote, most obviously - cannot be
probed, and **a scan that could not look is not evidence that nothing is
there**. A naive rescan would therefore drop the 6432 out of the device rail
for as long as MIDIRemote was open, which reads as a disconnect. So
`mergeMADIScan` carries a known device forward when its port comes back busy,
and only a port that was genuinely scanned and stayed silent is allowed to
retire one. Both halves are tested, along with the duplicate case; verified
against a build with the carry-forward removed, where two of them fail.

Worth knowing about the ports: the in and out lists are not symmetric on
Windows. `UFX+ Midi Port 3` is **input index 2 but output index 3**, because
`Microsoft GS Wavetable Synth` occupies output slot 0. Pairing by index would
send every Port 3 query out of Port 2. `ScanMADI` pairs by name through
`matchingOutPort`, the same helper the ADI-2 discovery uses after the same
trap bit it there.

**The ADI-8 QS level byte is two three-bit fields, and reading it as a
number makes a working meter look dead.** Chapter 19.2's table splits it:
bits 0-2 are the level as eight thresholds (0 = below -60 dBFS, 1 = below
-30, 2 = below -12, 3 = -6, 4 = -3, 5 = -1, 6 = below 0, 7 = over) and bits
3-5 are limiter gain reduction, A/D channels only. It is the front panel's
seven LEDs plus OVR, not a continuous reading, so the meters step.

The first implementation read the whole byte as a linear 0..127 value. The
live unit sends 1 and 2 - the -60..-30 and -30..-12 bands - which came out
as -59.5 and -59 dB, so every channel drew as silence while the desk was
plainly passing audio. It looked like a dead transport and was a misread
spec. Each step means "below this threshold", so the lower edge of the band
is what gets reported: a meter that overstates is worse than a coarse one.

The lesson is the method, not the numbers. The table was in the chapter the
whole time; keyword-searching the extracted text slid past it because PDF
extraction interleaves table columns and the prose around the hits reads
like the whole story. Read the chapter, not the grep hits.

**The ADI-8 QS gets its own meter face, because it does not report a
level.** It reports which of eight bands a channel is in, and drawing
that on a dB ladder misrepresents it twice: the bar lands on an exact
number the converter never sent, and the bands are nothing like evenly
spaced, so equal steps of the hardware come out as wildly unequal
lengths of bar. `drawADI8QS` is the panel's own ladder - seven segments
plus OVR, equal width, one segment per step - and it prints the band as
a range ("-12 to -6 dBFS") rather than as a reading. The limiter's gain
reduction is a second row under it, A/D only because chapter 19.2 marks
the field A/D only; `madi_levels` now publishes it as
`madi/<model>/<dev>/gr/<n>` beside the levels.

It is not a style anyone picks. A rig meter canvas may name its own face
and the QS's does, because a style is a display choice and this is what
the hardware sends. It is also excepted from the `fillHeight` stretch:
it has a fixed eight segments and a legend, so nothing in it grows and
every stretched pixel is blank panel - the same "a control that only
pads" fault the dash's height buttons were removed for.

Writing it turned up a duplicate `adi8qsStep`. A second copy declared
beside the face would have shadowed the one the front-panel lamps read -
last declaration wins, nothing thrown - so there is one, and it says so.

Two more faults in the harness stubs, both of the same shape as the
colour one. `fontPx` was `parseFloat(state.font)`, so a font of
`"600 10px ui-monospace"` measured as 600px and every label under a
weighted font came out sixty times too wide - which `layout-check`
reported as a label escaping its cell by two thousand pixels, a fault in
the stub printed as a fault in the face. And `layout-check`'s `STYLES`
listed only the three a user can choose, so a face that no menu offers
was swept by nothing; it is in the list now, 122 combinations.

**A converter's MADI channels are documented, not guessed.** Three chapters
give it. 19.1: "The lower nibble refers to the device ID (0..7), the higher
nibble refers to the bank number (0..7)". 9.5 numbers the front panel's ID
from 1 and lists the blocks - ID 1: channels 1-8, ID 4: 25-32, ID 7: 49-56.
12.3 gives the rule: "only one block of eight channels is replaced,
according to the ADI-8 QS ID".

So the wire nibble is one less than the panel ID, and the block is
`nibble*8 + 1` to `nibble*8 + 8`. The live unit answers at 0x41/4, which is
panel ID **5** and MADI channels **33-40** - and 33/34 is where its audio
appears on the desk, which checks the arithmetic rather than being the
source of it. Print the panel ID anywhere a human is asked to compare with
the unit's display: telling somebody to look for ID 4 when the panel reads 5
sends them hunting a fault that is not there.

The ADI-6432 has no block. It is a 64 channel converter that fills the
stream rather than taking a slice of it, and it does not answer 11h at all -
checked on the live rig, where the request draws no reply, so it has no
level metering to read.

**The ADI-8 QS and ADI-6432 decoders were checked against every row of
their tables** (chapters 19.3 and 17.4). The 6432 was right. The QS
dropped Setup 4, Setup 5 and the patch sources: limiter drive, dim,
direct level, whether trim and global level are in use at all, the GR
AUTO lamp, and the digital patch mode. The last has a trap. The dump
does not say whether the mode is on, and every source reads 0 both when
it is off and when everything is fed from MADI 1-8, so a patch is only
reported once something in it is not 0. The position of Setup 5's flag
did not survive the PDF's text extraction; the byte holds nothing else,
so any set bit counts.

**Every other converter goes through one report** (`pkg/converters/report.go`), and each unit
has a file of its own there (`micstasy.go`, `mseries.go` and so on) with its decoder and front panel: facts,
lamps, a channel table and routing, which the console and MCP draw without
knowing the model. To add a unit, read its manual's MIDI chapter, then add the
id, a file with its decoder, a line in `Decoders`, and a level request if it has one. Things the tables taught:

- 66h and 67h were in the model list with no source, and the Micstasy is 68h.
- The M series puts its levels in the status dump, so it is polled with 10h.
- The OctaMic XTC sends two data bytes per index and answers a level request
  with a status reply holding only levels. `setParameters` refuses a partial
  dump, or it would replace the settings.
- Levels are taken out of the stored parameters. Left in, every dump looks like
  a change and sends a status frame.
- The ADI-648 manual does not say which matrix numbers are MADI and which are
  ADAT, so the numbers are shown as they are.

- The M-32 Pro answers on the M-32's id (32h) with a shorter table. `mSeriesPro` tells them
  apart by the preset at index 48.
- The 12Mic (5Ah), AVB Tool (5Bh) and 12Mic-D (5Ch) share `netmic.go`. Their charts are only
  in RME's online manuals (docs.rme-audio.com, chapter 511), list ids 0 to 15 and mention no
  broadcast, so a scan also asks id 0. They, the M-32 Pro and the M-1610 and M-1620 Pro also
  take JSON over HTTP: see `rmenet` below.

None of these has been tried on hardware. The pictures are RME's own, from
their press archive, and light up lamps that are not readings, so they carry a
note saying so.

**The ADI-2 reports lock and sync on its own inputs** (`decodeADIIO`), in two
28 bit words sent low byte first. High byte first gives plausible nonsense.
The Hardware page used to call an input locked because the clock setting pointed at
it. With ADAT on the optical input the SPDIF lock, sync, rate and word length
still hold, as RME's ADI-2 Remote shows them, but the channel status bits flip
every second and are dropped. Sync is judged over ten readings, because two
clocks that run apart make it come and go. With SRC on that input sync means
nothing, so it reads "lock" as in the manual. SRC is a setting (12/41); the status
message does not carry it. An "active output" of 1 was matched
to Line Out on a Pro by comparing with RME's window. The other values are not
known, so the state table does not name them.

**The newer converters are read over HTTP** (`internal/rmenet`, `network-units.js`), as chapter
150 of their online manuals describes. The unit's schema has null in place of every value,
and null asks for a value, so the schema is also the question for all of them. A poll must
therefore never carry anything else, and a test holds that. Only settings the unit reported
and the manual describes can be changed. Presets, stream formats and routing are left to
RME's own web remote, because a wrong one interrupts every stream. The units do not answer a
search, so their addresses are in `network.units`. Not tried on a unit.

**ADI-2 backup and restore** (`adiBackupData`, `adiRestorePlan`) works on the
parameter model in display units. A backup only goes back to the same model,
because the lists behind the numbers differ. "EQ Preset Select" is saved but
never written: selecting a preset loads it over the bands. The server shows a
written value until the next poll, so a restore is checked against the unit
twelve seconds later and says which settings it did not take.

**The backups are kept by the server** (`internal/adibackup`) as the document the console
saves to a file. The server does not read the settings in it; comparing and restoring
stay in `adi-backup.js`, so there is one place that decides what is written.

**EQ bypass** (`eq-bypass.js`) remembers which switches were on, in this browser. The
sides of a pair share their switches, so one entry covers both. An entry is dropped
when a switch comes on by other means.

**Importing EQ filters** (`parseEQFilters`, `fitEQFilters`) reads REW,
Equalizer APO and AutoEq text for both EQs. The hardware has nine or five
bands and only the outer ones can be shelves, so a file often does not
fit: what is left out or limited is listed before anything is written,
unused bands are made flat, and Undo writes back what was replaced. REW
uses the system locale, so a comma is a decimal point unless it groups
thousands, which only a frequency can reach.

**Room correction uses REW's API** (`internal/room`; `room-correction.js`, `room-graph.js`, `rew-status.js`), checked against 5.40
beta 157. Starting a sweep over the API needs REW Pro, so the user presses Measure
in REW and the console picks up the new measurement. What is worth knowing:

- Everything under `/measure` can be read but not set without Pro: level, name,
  timing. Devices and calibration files can be set. The sweep level is therefore
  made with the TotalMix send.
- REW answers yes to the output "Default Device" and is back on the earlier one
  1.2 s later. Named devices stay. "Primary Sound Driver" is the same output under
  a name that stays, and a device only counts once it has been held for 1.5 s.
- The routing for a sweep belongs to the server (`internal/room/session.go`), not the page. It
  first lived in the page and a reload left the desk changed. The page ends the
  session when its window closes or on `pagehide`, and renews it while open;
  without either, the server ends it after 150 s. `rmediy-measure.json` carries
  it over a restart.
- Outputs linked in TotalMix move together: opening a send to Front R also opened
  it to ADAT 2 and MADI 2. All sends of the pair are therefore recorded, and
  putting back looks again until nothing differs.
- A number field with a value outside its step blocks a `method="dialog"` form, so
  its close button does nothing. That form is `novalidate`.
- REW listens on 127.0.0.1:4735 only, so the server has to ask, not the page.
- Its "Generic / Configurable PEQ" starts out with TotalMix's Room EQ limits: 9
  bands, 20 Hz to 20 kHz, 20 dB, Q 0.4 to 9.9.
- A command is answered with 202 and a number, and `/measurements/process-result`
  still holds the job before it until the new one ends. Compare the number.
- The match settings are shared by all of REW and are put back after each run.
- Curves are Base64 of big-endian 32 bit floats at `start * 2^(i/ppo)`.
- The average distance from the target barely moves when a deep dip is in range,
  because a dip cannot be filled. The highest peak is shown beside it.

`/import/frequency-response-data` takes a made-up response, which tests all of
this without sound. Remove what you add.

**A socket's outline is read out of the photograph, never measured by
eye.** The Hardware page marks each connector on a picture of the real panel,
and a mark that is a few pixels out sits visibly beside the thing it is
marking. The first set was read off a fraction grid laid over the image:
it put the 8 QS's two TRS rows a third of a socket too wide and about
0.008 low in x all the way along, and had every D-sub shell too narrow -
errors that are invisible on one socket and obvious across eight.

`tools/portfind` reads them instead. The panels are dark and the
connectors are bright metal, so the outlines are already in the image:
threshold on luminance, label the connected components, drop the ones
too small or too large to be a socket, and each one reports its own
centre and size to a fraction of a pixel. Several passes are needed per
panel, because not every connector is brighter than the panel around
it - `dark` finds the ones that are darker, such as a DIN's ring (its
body reads 37 against a panel at 40, so what is found is the outline),
and `band lo hi` finds the ones that are neither, such as an IEC inlet
sitting between its black recess and the panel beyond.

It reports the **silhouette**, not a bounding box. For each component it
walks 20 scan rows and records where the component starts and ends on
each, tracing the left and right profile, and emits that as a CSS
polygon in percentages of the component's own box. Every connector on
these panels is convex seen head-on, so the profile captures it exactly.
That matters most for the shapes a hand-written rule gets wrong: a D-sub
is not a trapezoid - its shell has a flange that steps out top and
bottom, its corners are rounded, and it rakes about a third as much as
the `polygon(0% 0%, 100% 0%, 95.5% 100%, 4.5% 100%)` that used to stand
in for all three of them. A C14 inlet's chamfer is the same story.

`go run ./tools/portfind/attach adi8qs-back <output of portfind>` carries a trace into the unit's map, and three
rules in it were each written after a failure:

- It takes the nearest **usable** candidate, not the nearest. Several
  passes over one photograph leave a socket with one clean trace and a
  handful of fragments around it, and the fragment is often closer.
- A trace has to be about the size of the socket. A bar of shadow under
  an IEC inlet has the right bounding box and the wrong shape; taking it
  clipped the inlet to a bar, which reads as the socket vanishing.
- A trace has to span its own box. A partial outline - the left edge of
  a recess plus the shadow below it - passes the size test and then
  clips the socket away to nothing.

The geometry is rewritten from the matched detection as well as the
clip, because a polygon in percentages is meaningless against a box it
was not measured in. A D-sub that never separates from the panel (the
6432's COM socket is the same grey as the panel) borrows a traced
sibling's outline instead: same connector family, same rake, different
width.

Open the map in a browser and zoom in to check it: it lies on the
photograph it describes. The page renders
these markers about 800px wide, where a socket is 17px and a three-pixel
error cannot be seen; at 2400px it is obvious. Check a panel this way
after changing its map - every error above was found by looking at
that picture, not by reading the numbers.

**A noted cable is never a reading** (`hardware-cables.js`). `rigMark` gives a socket
the tone `noted` only where `rigPortState` says unknown, and the texts say "noted by
you". What the receiving unit reports stands beside the note and is not merged with it.

**Knowing a converter's MADI block is not knowing its socket order.**
The ADI-8 QS has no TotalMix channels - it is on the far end of a MADI
cable and TotalMix has never heard of it - so clicking one of its
analogue sockets opens the converter's own A/D or D/A meter, which it
reports over SysEx in reply to 11h. The block is 33-40 from the panel ID
and the UFX+ numbers MADI from in/30, so it lands on in/62 onwards; that
much is confirmed, because TotalMix names in/62 "MA 33/34" itself.

The first version went one step further and printed a channel per
socket - analogue in 1 to MADI 33, in order. Udit: "no, the analog ins
dont map like that, nor do the analog outs." Which socket sits on which
channel inside the block is a routing question, not an arithmetic one,
and it depends on what the INPUT selector is doing as well: with
"Digital input" chosen the A/D is not what feeds MADI at all. Nothing in
the 11h reply or the parameter dump says. The panel now names the block
and says the per-socket mapping is not reported, which is the same rule
the UFX+'s STATE lamps follow.

Worth keeping from that attempt, for whenever the mapping *is* known:
TotalMix addresses a stereo pair only at its even index, so in/63 is the
right half of the MA 33/34 strip carrying a generated "Input 64", and
printing that for a channel is accurate about the index and useless
about where the audio is.

**The ADI-8 QS level reply is not constant.** An earlier note here recorded
it stuck at `02`. It now returns
`F0 00 20 0D 41 04 31 00 00 ... F7` - sixteen zero bytes - with the unit's
analogue input set to Digital input and nothing routed to its MADI block.
`02` was a real reading of the -30..-12 band, `00` is a real reading of
silence, and the transport, the request and the bit-field decode are all
working. There is nothing to fix; to see it move, route audio to MADI
channels 33-40.

**Converters on one port are on one line.** A MADI input takes one stream, so two
units that answer on UFX+ MIDI Port 3 are daisy chained. No unit reports the
order, but it can be measured (`internal/madi/madi_order.go`). The line is a ring: a message to
no model comes back after 4 ms, sent on byte by byte at MIDI speed. A unit sending
its settings (30 ms) loses whatever arrives meanwhile. On this rig the 6432 never
heard a request sent while the QS was answering, and the QS did hear one sent while
the 6432 was, so the QS is first. It is measured once per set of units, and again on
Rescan MADI. The two answers run into each other during it, so nothing received then
may be parsed as settings. For the same reason two programs must not poll the port
at once: Windows lets both open it, and their messages mix.

**A lamp is placed and coloured from the photograph, like a socket.**
The front panels are mapped the same way the rear ones are, with
`tools/portfind` and `PORTFIND_MIN=0.012 PORTFIND_MAX=0.06` to bring the
size filter down from socket-sized to lamp-sized. Reading coordinates off
a fraction grid put the ADI-6432's clock STATE column 0.0055 out and its
48/44.1 column 0.0092 out, which is half a lamp - visible as soon as two
columns are compared, invisible on one.

Three things the detector settled that eyes had not:

The **ADI-8 QS's DIGITAL INPUT block is a lock grid, not a selector** -
four AES lamps, two ADAT, one OPTN, and all seven can be on at once. It
had been mapped as "which input is selected", one lamp driven from
`digital_input`, so a unit with every AES pair locked showed a single dark
dot with the photograph's four lit lamps around it. Every one of them was
already in the dump.

**The word clock ERROR lamp works only while word clock is chosen.** `!word_lock` alone
lit a bright red ERROR on the 6432's WORD INPUT, on a unit clocked
perfectly well from MADI with nothing plugged into its word clock socket.
That is the same false alarm the block was written to remove, arriving by
the other door; the condition is now `clock_source` selects that input
*and* it has no lock. MADI and AES ERROR are different: by chapters 4.1 and 8.1 of the manual
they light whenever no valid signal is there, whatever the clock.

**One setting can light two lamps, and a lamp can flash.** On the ADI-8 QS and the
M-32 DA an output level of +24 dBu lights +19 as well, because the TRS sockets stay at
+19. A chosen clock without a signal flashes, a locked input out of sync flashes, and
in redundancy mode the failed input flashes. `lampSet` and `clockLamp` do this for all
units. Read the front panel chapter for such cases when adding one.

**What an unlit lamp looks like is a property of the photograph, and
sometimes of where on it the lamp sits.** One flat off-colour served
neither unit: the QS was shot bright enough that its dark lamps read
`#21602b` and its unlit ambers plain grey, the 6432 was shot darker and
reads `#002806`, and the UFX+ has its mic strips on silver (`#5d5d5d`
off) four centimetres from its STATE block on blue. A lamp inside an LED
window is a third case again - the 6432's matrix and the QS's meters sit
on black, where off is the window itself. (Since replaced, see the next notes.)

**A panel's geometry is one SVG a face, and nothing else has positions.**
`web_static/img/<unit>-front.svg` and `-back.svg` are drawn in the pixels of the
photograph, which is their bottom layer, so opening one in a browser or a drawing
program shows the map on the picture. Lamps, sockets and screens are shapes with an
id and a title in the groups `lamps`, `sockets` and `screens`. `panel-map.js` reads
them; decoders and the page know a lamp only by its id. To add a unit: put its two
pictures in the folder, trace the sockets with `tools/portfind`, draw the lamps, run
`lamps-off.mjs`. `rig-check` and `madi_panel_test.go` fail on an id that is reported
and not on the map.

**The pictures have every lamp painted unlit**, and the same way on every unit. A
cover drawn in the page could not hide a lit lamp at every size: scaled down for the
header, the glow spread past it. `tools/portfind/lamps-off.mjs` paints the lamps out
once, at full resolution, and the page draws only lit ones. Lamps are drawn as one
SVG in the picture's own pixels. As elements they were rounded to whole screen
pixels, so at header size each came out a different size.

**The lamps in an LED window are square and half the size of those on the panel**:
5 pixels on the ADI-6432 picture, 4 on the ADI-8 QS. They were drawn as 9 pixel
discs, and one matrix row was 2 pixels out.

**The UFX+'s STATE block cannot be read, and says so.** There is no clock
or sync address anywhere in a 21,069-entry control mirror off a live
UFX+ - `/status` carries `connection`, `device` and `dsp` and nothing
else - so WC, AES, ADAT 1, ADAT 2 and MADI lock, and the five MIDI lamps
beside them, are unknown. The press photograph has all ten lit. They are
drawn knocked back and labelled "not reported" rather than left showing,
the same rule the 6432's ERROR columns follow. What *is* readable there
is the four mic strips: TotalMix mirrors `/input/N/48v` and
`/input/N/instrument` for exactly the four combo inputs, zero-based and
offset, so the panel's channel 9 is `/input/8` - confirmed by its name
coming back as "Mic 9" rather than assumed.

**A fall-through branch marks every socket it did not name.** Each
model's arm of `rigPortState` ended in a bare `return`, so the last
sentence in it was printed on whatever the arm had not tested for. On
the ADI-6432 that meant the mains inlet, the RS-232 port and both word
clock sockets were drawn as lit rings reading "the unit reports it is
listening on Optical"; on the ADI-8 QS the mains inlet, the remote
socket, both ADAT outputs and both analogue D-subs were marked
candidates carrying "MADI is locked and synced, on one of these two" -
a reading about the I64 card's two sockets, drawn on eight that are not
them. Nothing is wrong on screen in either case: the ring is the right
colour, the tooltip is a real sentence, and it is about a different
socket. Each arm is now keyed on the sockets its reading is about.

**Three deciders disagreed about whether a socket had anything behind
it.** The marker asked `rigSocketChannels`, which is TotalMix only, so
every ADI-8 QS socket came back empty and none got the pointer cursor -
while the panel knew better and opened the converter's own A/D meter
anyway. The click handler asked nothing at all, so a socket with no
reading of any kind opened a panel whose entire content was "No
TotalMix channel is mapped to this socket", a sentence about RMEdiy
rather than about the rig; the mains inlet said it. `rigSocketKnown` is
the single test, and `rig-check` asserts the invariant directly: a
socket is clickable exactly when there is a panel behind it. A mark
with no meter opens what the unit does report about that socket: lock,
rate, source, level (`rigSocketInfo`). A socket with neither stays inert.

An absence is not a reading anywhere else either: the ADI-2 page used
to draw a Clock block whose one grey row said "not reported", taking
the space of a block with four real values in it. A block with nothing
in it is dropped, the same rule the channel strip's processing blocks
follow. The exception is a lamp, because the photograph shows it lit -
knocking it back and labelling it is correcting the picture, not
reporting an absence.

**`tools/rig-check.mjs` exists because no other harness renders the Hardware
page.** `console-smoke` paints eight views and the rig is not one of
them, so an edit that dropped a variable the marker loop still read
shipped a `ReferenceError` that rendered no device cards at all - and
gofmt, vet, the Go tests and all nine JS harnesses stayed green. It
drives `rigPortState` over every socket of every model against the live
rig's own device state, asserts no mark lands on something that carries
no signal path, asserts the clickable-iff-openable invariant, and
renders every panel at both faces. Verified by restoring both faults:
it names the three ADI-6432 sockets and the ReferenceError by file
position.

**The browser stub is one file, `tools/lib/sandbox.mjs`.** It was 200
lines inside `settings-check`, and the moment a second harness needed
it the choice was a copy or a shared module. A copy is how two
harnesses come to disagree about what a browser does - and the stub has
already invented failures twice, once for a `parentElement` with no
`dataset` and once for a `style` with no `setProperty`. Both are fixed
in the one place now.

**Nothing in this design dashes a line.** A dashed stroke reads as a
selection marquee or as a drag in progress, not as a reading, and four
places had drifted into using one: the scope's peak-hold trace, the dash
editor's card outline, the Hardware page's candidate port markers and the mixer's
partial-list underline. A weaker claim is drawn at lower opacity and lighter
weight instead - the scope's peak trace is a hairline at 0.55 alpha against
a 2px solid live edge, which separates them by the same means every meter
face already uses.

## 10. Multiple devices

`devices.go` holds the registry: one `DeviceEntry` per piece of hardware
whatever the transport, served at `GET /api/devices` and rendered as the
console's device rail.

**TotalMix hosts are genuinely plural.** `config.TotalMix` is a
`TotalMixConfigs` slice with a custom unmarshaller that accepts either shape,
so every existing config keeps working:

```yaml
totalmix:              # one device, the original form
  enabled: true

totalmix:              # several
  - id: "ufx"
    port: 7001
  - id: "booth"
    port: 7003
```

A single device marshals back as a mapping, so saving from the console does
not rewrite a hand-written config into a list. One `TotalMixService` runs per
enabled host; the unqualified endpoints act on the first, and `?device=<id>`
selects another (404 for an unknown id). That keeps every existing client and
the Home Assistant integration working untouched.

**The ADI-2 path is still single-instance.** Its SysEx state lives in package
globals — `CurrentDeviceStatusMap`, `sysexDeviceBase`, `out`, `adiAvailable`,
roughly 66 references across nine files — so supporting several means threading
a device context through all of it, including the terminal UI. The registry is
already shaped to hold more than one, so that refactor will not change
`/api/devices` or the rail when it happens. Nobody has needed two ADI-2s yet;
the work is real but speculative.

## 11. Home Assistant

The integration is local push: it holds `/ws` open and polls once a minute as a
fallback. Two devices, the ADI-2 and the mixer, plus services for the things
that should not be entities.

**Entities are built from the server's model, not a bundled copy.** The
integration used to ship `parameters.json` and derive the display scale from
the documented increment. That guess was wrong in both directions — a volume of
−114.5 dB went out as the raw value −114.5 instead of −1145, and a 6 dB EQ gain
became 12 instead of 60 — so every ADI-2 write from Home Assistant was off.
`parameters.py` now parses `/api/adi/model` and writes through `/api/adi/value`
in display units, which puts the scaling in exactly one place. Verified against
the live device: Line Out volume raw −145 reads −14.5 dB, EQ gain raw 14 reads
7 dB (÷2, see §3), Q raw 10 reads 1.0.

318 parameters are modelled; 36 are enabled by default. Enabling all of them
would bury everything else, so only the monitoring groups start on and the rest
are available from the entity registry or through `rmediy.set_parameter`.

Services cover what would be absurd as entities: `set_parameter`, `set_send`
(a submix matrix on a UFX+ is tens of thousands of cells), `set_control` for
any mirrored OSC address, `send_osc`, `scan_madi` and `sample_meter_color`.

**None of those services had ever run.** They were registered as a `lambda`
returning a coroutine. Home Assistant awaits only a real coroutine function, so
it called the lambda and dropped the result, without an error.

**An entity is written only when what it shows has changed.** Every frame used
to rewrite all 600, which Home Assistant logged as updates taking 0.6 s, and
each fader, mute, solo and pan carried the live peak as an attribute, so the
recorder kept them all every second. `QuietEntity` compares first, and levels
go only to the meter sensors. `tools/ha-check.py` covers this and the services.

**The OSC listener is unauthenticated by necessity, and two maps grew without
limit behind it.** TotalMix does not authenticate, so neither can RMEdiy's
listener, and it binds all interfaces on purpose so TotalMix can live on
another host. That means any host which can reach the port decides what goes
into RMEdiy's memory.

`max_channels` had been added for exactly this reason and bounded only channel
discovery. Measured against the live instance:

| map | before | after |
| --- | --- | --- |
| mirrored controls | 2000 junk addresses sent, **2000 retained** | capped at `max_controls`, default 50000 |
| meter keys | 1500 out-of-range indices sent, **1500 retained** | 0 retained; `meterKey` bounds the index |

Neither was a crash, which is why neither showed up: the console kept
working, the meters kept moving, and the process just got bigger. The cap
**refuses new addresses rather than evicting old ones** - evicting would let
junk push out the real address space, where refusing keeps whatever arrived
first and leaves updates to known addresses working, so a full mirror still
tracks the device it was built from. `controls_dropped` in
`/api/totalmix/status` is how a full mirror is noticed at all.

`meterKey` bounds both dialects. A meter for a channel that cannot exist
carries no information, so rejecting it costs nothing. Both bounds are
tested, and the control-mirror test was verified against a deliberately
uncapped build: it fails and prints "the mirror grew to 500 entries with
max_controls = 50".

Worth remembering when adding anything that keys a map on inbound OSC: the
key comes from the network, not from the device.

## 12. Authorisation coverage

Writes are gated by `requireWrite`. A route audit found three endpoints that
predated the role system and changed devices with no authentication at all:

| Endpoint | What it does |
| --- | --- |
| `GET /metercolor/:color` | sets the ADI-2 meter colour |
| `POST /mcp/command` | puts arbitrary SysEx on the MIDI bus |
| `POST /set/:channel/:param/:value` | legacy parameter write |

All three are now guarded. `TestMutatingHandlersRefuseAnonymousRequests`
walks mutating handlers with an anonymous request and asserts 401 or 403 - but
it does so from a **hand-written slice of 13**, while the router registers
**19** mutating routes, so the claim that a new endpoint cannot quietly reopen
the hole was false: four gated routes were untested and an ungated one would
have sailed through.

`TestEveryMutatingRouteIsGated` closes it properly. It parses the package with
`go/ast`, finds every `router.POST/PUT/DELETE/PATCH` registration, resolves
the handler, and asserts its body reaches one of `requireWrite`,
`requireAPIKey`, `requireRole` or `requireAdmin` - following one level of
delegation, since several handlers just call another. Adding a route is enough
to bring it under the check. Three endpoints are exempt in `openByDesign`,
each with a written reason: the two console diagnostics intakes (a page that
is failing to boot has no key, and they only write to a bounded in-memory
ring) and `AuthLogout` (ending your own session cannot require proving you
have one). Verified against a deliberately ungated route: it fails and names
it. Reads stay open unless
`auth.require_auth_for_reads` is set.

**`require_auth_for_reads` was an inert setting, and the websocket was never
gated at all.** Two separate holes, both invisible, found when Udit asked that
RMEdiy "not open at all without auth".

`requireRead` existed, was written correctly, was reported back by
`/api/auth/me` and `/api/config` - and had **zero call sites**. Setting
`require_auth_for_reads: true` therefore did nothing: every channel name,
fader, meter and device parameter stayed readable by anyone who could reach
the port. An inert security setting is worse than an absent one, because it
answers "is this closed?" with yes.

`hub.go` called nothing from `auth.go`, so `/ws` - which carries the whole
state stream - was unauthenticated by construction, independently of any
setting.

Both are now closed by wrapping at *registration* rather than inside each
handler: `readGate` for fetched endpoints, `readGatePage` for the four a
browser navigates to, which redirect into `/auth/login` instead of answering
401 (a bare 401 in the address bar is a dead end - there is no route from it
to a login). Three routes are exempt with written reasons: `/auth/login`,
`/auth/callback` and `/api/auth/me`, because gating them makes authenticating
impossible. Registration-level wrapping is what lets
`TestEveryReadRouteIsGated` parse the router and prove coverage - 30 routes,
3 exempt - the same way `TestEveryMutatingRouteIsGated` does for writes.

**The Home Assistant websocket did not send the API key.** `api.py` built
`self._headers` and passed it to every REST call but not to `ws_connect`.
That was invisible while `/ws` was open to all; the moment reads are gated the
upgrade is refused, the integration silently drops to its one-minute poll, and
the symptom is "Home Assistant is laggy" rather than an auth error. Fixed.

Note that gating reads needs `trusted_networks` to carry loopback if the
machine itself is to keep working without a login - `127.0.0.1` and `::1`.
`identify()` returns `Authenticated: true` for a trusted address, which is
what satisfies `requireRead`.

**Defender quarantines the RMEdiy binary as `Trojan:Win32/Bearfoos.A!ml`,
and it is this binary, not Go.** Measured rather than assumed: a trivial
`package main` that prints hello builds fine on the same machine at the same
moment, and the RMEdiy binary built fine all morning - the code change that
tipped it over was adding `readGate` to 33 routes. Bisected by restoring the
pre-`readGate` sources, which build, and restoring the current ones, which do
not. So the ML score was always marginal and a routine change crossed it; it
will cross it again.

The reason it scores at all is the feature set: RMEdiy captures the screen
(`kbinani/screenshot`, for the meter-colour sampler), opens network listeners
and drives MIDI devices. To a behavioural model that is an infostealer's
shape.

Symptom: `go build -o` fails with "the file contains a virus or potentially
unwanted software" naming `a.out.exe` under Go's temp exe directory, while
`go test` builds and runs normally - so the whole suite stays green while
nothing deployable can be produced. `go vet`, `gofmt` and every JS harness
also pass, which makes it look like a working tree.

Do not try to build around it. Changing `GOTMPDIR` or adding `-trimpath` to
alter the signature is evasion of the user's security software and will be
refused. Allowing the file, or excluding the install directory, is the user's
decision; `tools/install.ps1` detects the failure and prints where to do it.

Worth re-running after adding any handler:

```bash
# list routes whose body mutates a device but never calls requireWrite
grep -n 'router\.\(GET\|POST\|PUT\)' routes.go
```

## 13. Authentication options

Today: one shared secret in `device.server.api_key`, required on every write,
with reads open. That is appropriate for a trusted LAN and nothing more.

Two ways to put real identity in front of it, in increasing order of effort:

**Forward auth (recommended with Authelia).** Authelia's usual deployment is as
a forward-auth endpoint behind nginx, Traefik or Caddy. The proxy authenticates
and injects `Remote-User`, `Remote-Groups` and `Remote-Email`. RMEdiy would
trust those headers *only* when the request arrives from a configured proxy
address, and treat a recognised user as authorised for writes. This is roughly
a config block and a middleware — small, and it inherits Authelia's 2FA,
sessions and access-control rules for free. The API key stays alongside it for
machine clients (Home Assistant, MCP) that cannot do an interactive login.

**Native OIDC relying party.** RMEdiy itself performs the authorization-code
flow with PKCE against Authelia's OIDC provider, sets a signed session cookie,
and protects the console and the write endpoints with it. Needs
`github.com/coreos/go-oidc/v3` plus `golang.org/x/oauth2`, a cookie session, a
redirect endpoint, and a logout. A few hundred lines. Worth it only if RMEdiy is
to be exposed without a reverse proxy in front.

Either way the websocket needs attention: it is read-only and unauthenticated
today. Under forward auth the proxy covers it; under native OIDC it would check
the session cookie on upgrade. And machine access should stay on bearer tokens
rather than being forced through an interactive flow.

---

## 14. Notes on the console, MCP and metering

**A channel's processing opens beside its strip, not over the desk.** A
sheet covering the mixer hides the one thing you are editing against -
the neighbouring channels' meters - so the panel is a grid item in the
row, three tabbed pages built from the same blocks as the old sheet.
Two numbers in it are load-bearing. It is `height: var(--strip-total-h)`
with the body scrolling, because the row is a grid and a tall item sets
the row height for every strip in it: sized by its content it stretched
the row and put a second scrollbar on the page. And it spans five strip
columns, not four; at four a band's type select ran past the edge and
clipped the one word that says what the band is ("Low S", "High S").

**Fader groups are bits 12-15 of `groupflags`, and the first attempt
read the wrong bits.** A version shipped here that called channels
sharing the *low* bits grouped. It turned Udit's one fader group into
two, and he said so in one sentence - which is the cheapest test there
is for a claim about somebody's own configuration.

The real layout, from the TotalMix remote-protocol spec and confirmed
by its own verification note (the member channels moved from 0 to 4096
when Fader Group 1 was edited): **bits 12-15 are fader groups 1-4, bit
16 is the free shift-click group**, and the low bits are the cell's
other flags and are not membership at all. Decoded that way this desk
gives exactly one group with fourteen members, which is what is set.

Two things to know about the field. It is published on outputs only -
a 24,168-address mirror has no `/input/N/groupflags` and no
`/playback/N/groupflags` - so a group on a source channel cannot be
seen from here. The sources' membership is per submix, in
`/mix/{in,pb}/{src}/{dst}/groupflags`. And `/fadergroup/1..4`,
`/mutegroup/1..4` and `/sologroup/1..4` are the groups' switches, not
membership.

**TotalMix does publish a stereo flag, and two earlier notes in this
file said it does not.** `/input/N/stereo`, `/playback/N/stereo` and
`/output/N/stereo` are in the mirror on every channel of every bus -
39, 41 and 54 of them on this desk - and they agree with every pairing
Udit confirmed: Front(TV) L and R, Center and Subwoofer read 0; Main,
Phones 1, Phones 2, Spotify and the slash-named ADAT pairs read 1.

Everything written here about inferring the pairing - from the names,
then from which indices the matrix addresses - was work done to replace
an address that was there the whole time. Both are still in the code,
below the flag, because they cover the seconds between the channel list
arriving and the enable dump landing, and the ST badge still overrides
everything. But the flag is the answer, and the lesson is that "this
address does not exist" was asserted from a search of the mirror rather
than from an enumeration of it. Enumerate: 183 distinct address shapes
come off a live UFX+, and listing them took one command.

**Narrow is a width class on the row, not a second strip renderer.** The
collapsed strip in TotalMix drops the pan knob, the peak numbers, the
fader, the chips and the fader value, turns the name on its side
and stacks mute over solo - which is tempting to build as its own
markup, and that is exactly how two strip implementations come to
disagree about what a mute button does. There is one `stripMarkup`;
`.strip[data-narrow="1"]` hides the rest, the fader too, keeps the meter at its size and
rotates the name, so every handler, meter key and cached node carries
over. It is per row rather than per strip because that is the choice
being made - narrow the 41 playback strips to fit them on one screen,
leave the outputs wide - and it persists in `meterOpts.narrowRows`.

**`1fr` is `minmax(auto, 1fr)`, and a range input's auto floor is huge.**
The strip body is four columns - meter, scale, fader, chips - and the
fader's was a bare `1fr`. Its min-content width is the browser's default
slider width, far wider than a 76px strip, so the grid overflowed to the
right and carried the chips column off the end of the strip, where it
was clipped to a few pixels. The EQ button was in the DOM, correctly
wired, the right size and a few pixels outside the box. Nothing throws
and the strip merely looks tight, which is why it survived a screenshot
pass. `minmax(0, 1fr)` plus `min-width: 0` on the input fixes it; the
chips now end 4px inside the strip's right edge.

**The mixer is the rows, an FX rack and a control rail.** Both of the
references Udit put side by side with this console - TotalControl and
TuxMix - put reverb, echo, snapshots, groups and the control room beside
the strips rather than on another page, and they are right: those are
the things you reach for *while* watching the meters, and a control you
have to navigate to is a control on another page.

The rack and the rail are built entirely from addresses the mirror
already carried and that nothing surfaced - 21 reverb and echo
parameters, 19 control-room ones, the eight snapshots, and the twelve
group enables. A block whose addresses are absent is not rendered, the
same rule the channel strip's processing blocks follow, so a smaller
interface shows less rather than showing dead controls.

Removing the old control-room toolbar was part of it. Once the rail
carried DIM, MONO, TALK, SPK B, LINK, EXT IN, MUTE FX and the eight
snapshot slots, the toolbar above the rows was a second copy of all of
them - the repeated-information fault the Hardware page was corrected for
twice.

**One knob, used everywhere.** `knobMarkup` and `knobSet` are the single
knob: pan, every EQ band's frequency, gain and Q, the dynamics values,
all twenty-one FX parameters and the control room's three trims. It
prints the value inside the dial because the number is the reading and
the arc is only how far along it is, and it renders a real range input
so the keyboard works and `wireDragOnly`'s click-versus-drag rule
applies unchanged.

Two things it keeps in one place. The arc starts at `zero`, which is the
centre for a bipolar control and the minimum for a unipolar one; an arc
that always starts at the bottom says nothing about the sign of a value
that has one. And the caption grid is `repeat(3, 1fr)` rather than a
wrapping flex row, because a caption may be wider than the 26px dial it
names and two of them on one flex line ran into each other.

**`.fx-knobs` and `.rail-knobs` are grids for a reason, and the harness
stub taught the same lesson again.** `wireDragOnly` asks for every
draggable control in one selector, and `mixer-controls-check` matched
that selector as a *literal string*. Adding `.knob input` to it broke
the harness with "dragging up did not raise the fader" - a failure that
reads as the drag handler being unwired, when the stub simply did not
recognise the new selector. It parses the selector list now. That is the
sixth time this file has recorded a stub inventing a failure.

**The mixer page is pure, and that is a decision, not an omission.** A
strip shows the level the device reported, on the ruler printed beside it,
and nothing else. None of the meter-face settings reach it:
not auto scale, not the per-face floors, not the LFE display trim, not
the hold colour, not the ballistics presets. Those exist to make the
Signal, Surround and dash faces readable as *displays*. A mixer strip
is an instrument, and an instrument that quietly rescales itself, or
trims one channel by 10 dB, is lying about the desk.

The ruler is RME's fader curve and the bar, the held peak and the fader all use
it (`rulerPercent`). The bar used to run straight from a chosen floor to 0 over
the full height, so -9 stood level with the line that says 0. With one ruler
there is nothing left for a floor setting to do.

Getting here took far longer than it should have, and the reason is
worth recording. Udit said "the mixer page does not follow any of those
settings, its pure" and said it several times; it was read as a bug
report about propagation rather than as a requirement, so three
sessions went into tracing a floor through `applyFloor`, `buildStrips`
and the control mirror - all of which worked - instead of giving the
page its own setting. The actual propagation fault, when it existed,
was a `ReferenceError` from a bad splice, and even that was only ever a
symptom. When someone states the same thing more than twice, it is a
specification.

One real trap did sit underneath it: `meterFloor()` returns
`autoFloor()` whenever `autoScale` is set, so while auto scale was on
the floor select was inert on *every* page. Every copy of the control
agreed it said -90, the saved setting really was -90, and every face
went on drawing to whatever the auto scale had picked. A setting that
reads as applied and is not is the worst shape a setting can have.

**A change made in TotalMix did not reach the page until it was
reloaded, and the guard that caused it was put there on purpose.** A
controls frame arrives whenever anything on the desk moves, and an
early build rebuilt every strip on each one - 220 strips several times
a second, with the meters as canvases inside them, which reads as
flashing. The guard became the address *count*, which only ever catches
the opening snapshot. Everything that is *markup* rather than a number
was therefore frozen from boot: the group rings, the loopback chips and
lanes, the stereo pairing, and the rack and rail switches. Change a
fader group in TotalMix and the console showed the old one until F5.

`controlMarkupSignature` is the second guard. It hashes only the
addresses that decide markup - the twelve group enables, each channel's
`groupflags`, `stereo` and `loopback` - and those are switches and
masks that do not stream, so hashing them every frame is cheap and a
change in one really is a change to what should be on screen. Values
keep the no-rebuild path, and the rack and rail get `updateRackAndRail`,
which writes into the nodes that exist and skips whatever has focus,
because `innerHTML` would replace the knob under the pointer and end
the drag.

**Three marks about groups, because there are three facts.** A channel
can be *in* a group, the group can be *engaged*, and the channel can be
muted *by* it. Showing only membership leaves a strip looking the same
whether the gang is live or switched off; showing only engagement makes
a member indistinguishable from an ungrouped channel while the group is
idle. So `data-g` draws an outline in the group's colour, `data-glive`
fills it, and a channel muted by an engaged group gets `is-by-group` -
lit, because it really is muted, and hatched in the group's colour,
because a flat red says "somebody muted this strip", which is a
different fact and sends you looking in the wrong place.

The four group colours are editable and persist in `meterOpts`. They
default to theme tokens through `var(--group-N, var(--neon))`, so an
unpicked group needs no override at all and a theme switch moves it.

**The loopback mirror is a lane in the input's own meter.** An output
with `loopback` on feeds the matching hardware input, so that input's
strip shows the output's level - as a narrow overlay in the loopback
amber down the right of the bar, never as the bar itself, because the
socket's own feed may be live at the same time and the two have to stay
tellable apart. It is keyed on the output so it cannot share a ballistic
with the input's real signal, and it is part of the strip signature:
the lane is markup, so switching loopback on has to rebuild the strip
or the mirror never appears.

The chip that toggles it had never worked. The strips container is not
a `wireControlHost` host - the FX rack, the rail, the device detail and
the channel editor are - so every click on the loopback chip went
nowhere, which is indistinguishable from a switch TotalMix refused. The
handler is scoped to the chip rather than wiring the whole container,
because the channel editor sits inside a row and is already wired, and
a second handler over the same subtree would toggle twice and land back
where it started.

`sendControl`'s `redraw` is optional now. It was called unconditionally
and two call sites passed `false`, so the write went out, the mirror
updated, and the handler died before repainting - the control sprang
back and the page looked like it had ignored the click.

**A group is a switch, and pressing it does not touch its members.**
Recorded with TotalMix's own buttons: pressing M1 on the desk sends
`/mutegroup/1 1`, releasing it sends 0, and no member's mute address
moves. Fader groups send theirs the same way.
Solo groups are assumed to; their membership bits are 6-9 by RME's table and were
read as 7-10 here before. Nobody has used a solo group on the live desk yet. So a rail slot is a
plain toggle on that address, and a strip is muted when its own mute is
on *or* a mute group it belongs to is on. `setStripSwitch` is the one
function that draws M and S, from both; held by a group, the button is
lit in that group's colour.

This file used to say the opposite, that `/mutegroup/N` reported
whether the group had members. That came from one moment when groups 1
and 2 read 1 and happened to be the two with members. The mirror was
stale. The console then muted the members itself and lit the button
from them, so it never matched the desk from either side. One snapshot
cannot tell a state from a coincidence: change it and watch the wire.

**The group mark is the fader's own line, not a box round it.** A box
is a second rectangle beside the strip's existing recess, cap and
meter, and at 88px that is one outline too many - it reads as a
selection marquee round the control rather than as a property of it.
The track is the thing being ganged, so the track is what is coloured,
tinted for a member and lit for an armed one.

**An output has CUE, not solo, and there is no channel solo address at
all.** The mirror carries no `/output/N/solo` and no `/input/N/solo` -
soloing is a property of a *send*, `/mix/{in,pb}/{src}/{dst}/solo`,
4205 of them. TotalMix's hardware outputs row shows M and CUE for the
same reason. Cue is exclusive and lives in one address,
`/controlroom/cuechan`, holding the output's index or -1 for none, in
the same index space as `mainout` and `phones1` - verified by writing
it: clicking an output set it to 2 and lit exactly one button,
clicking again cleared it to -1.

**The surround scope holds its own peaks, and does not take the
device's.** Everywhere else `deviceHold` is right: TotalMix's second
OSC slot sends a held value only when the hold *moves*, so a ladder
draws exact readings and a missed frame costs nothing. The scope is
different in kind - it is one closed outline through every speaker at
once, so vertices that update at different moments trace a shape the
desk never had. One spoke jumps while its neighbours sit and the whole
outline flexes, which reads as the mix moving. The local ballistic
advances every spoke on the same frame clock, so the held trace stays
coherent, and its fall rate is the one in the settings sheet.

**The meter settings follow across tabs.** They live in
`localStorage` because they are display choices - two people watching
the same RMEdiy should be able to disagree about whether their meters
are upright - but two *windows* on one machine are one person sharing
one store, so a change in one and not the other meant the next write
from either clobbered it. Last tab to touch a setting won, and which
tab that was is not something anyone tracks. `wireSettingsSync`
listens for `storage`, which fires only in the tabs that did not
write, with a timestamp guard for browsers that have fired it locally.

**The channel panel's controls were wired to nothing, and the stub
could not see it.** The panel became a grid item in the mixer row
rather than a dialog, and `wireControlHost` stayed on
`#channel-editor`, the dialog it replaced. Every switch, select and
knob in it rendered, carried the right address, and was connected to
nothing: a click wrote no value, raised no error, and sprang back on
the next frame - which is indistinguishable from a write TotalMix
refused. Measured on the live desk: clicking mute in the panel left
`/input/0/mute` at 0; wired, it goes to 1. The panel is rebuilt with
the strips, so it is wired in `renderChannelEditor` rather than once at
boot, and `wireControlHost`'s own mark stops it doubling up.

No drive could catch it. The panel is written with `innerHTML` and the
sandbox cannot query inside that, so every node in it comes back as a
stub - the strips are testable only because app.js caches its own
nodes in `stripNodes`, and the panel's are cached nowhere. A drive
written against those stubs would assert nothing and pass whatever the
code did, which is the vacuous-check fault this file has now recorded
seven times. `mixer-controls-check` lints the source instead: the
function that renders the panel must hand it to `wireControlHost`.
Verified against the restored bug.

The stub had a second fault behind it. `lookup` ended in
`return makeElement()`, minting a *fresh* object for every unmatched
selector, where a real document returns the same node each time. So
code under test set a property on one object and the check read
another: the property was always absent, which makes a test for
presence always fail and a test for absence always pass. Selector
lookups are cached now.

**A processing block's enable belongs in its heading.** Every one of
these blocks is a thing that is on or off, so "EQ" followed by a row
reading "Enabled  OFF" spent two lines and about 50px saying the title
twice - and the panel sits beside the strip, where vertical space is
the entire budget.

**An EQ band is five grid cells, and was three.** `.eq-rows` is a five
column grid and `.eq-row` is `display: contents`, but a band emitted a
tag, one flex wrapper holding all three knobs, and a type - so band 2
began in column 4 of band 1's row and band 3 wrapped onto a line of
its own with its knobs under the gap. Each knob is its own cell now,
and a missing one is an empty span, because the count per band has to
be constant for any of them to line up. The middle band prints PEAK
where the others have a type select: RME gives a type only to the
outermost bands, and an empty cell there reads as a control that
failed to render rather than as one that does not exist.

Found alongside it: four `.eq-band` rules and two `.eq-row` rules, the
second of the latter silently undoing the first's grid. Nothing warns
when a sheet contradicts itself - the later rule wins and the earlier
one reads as code that does something.

**The strips fill the page, and the height is converged on rather than
computed.** `--strip-body-h` was a constant, so the mixer was whatever
tall it happened to be: on a short window the three rows ran off the
bottom and on a tall one most of the screen was empty below them. Both
are wrong for the same reason - fader travel and meter height are the
two things worth spending vertical space on, and how much there is to
spend is a property of the window, not of the stylesheet.

Two attempts to *calculate* it failed the same way, by modelling a
layout the browser has already measured. Adding up row padding,
borders, headers, scrollbars and gaps came out 21px short across three
rows; deriving the overhead by subtraction ran before layout settled
and slammed into the clamp at 420px with the rows 841px off the
bottom. `fitMixerHeight` sets a height, asks whether the *page*
overflows, and corrects by the miss divided between the live rows,
up to four passes. Aiming at the rows' own bottom edge is not enough -
that left seven pixels of page padding below them, and a page that
scrolls by seven pixels is a page that scrolls.

Three traps in it. It must run after the strips exist: three empty
rows are about 100px of headers, which passes a bare height check and
leads straight to "there is room for the maximum". It must run again
after `renderMixRail`, because the rail's blocks land after
`buildStrips` has already sized the strips. And the rail itself is
capped to the rows' height and scrolls internally - its blocks
together are taller than the window on a desk that publishes all of
them, so left to grow it is the rail rather than the strips that makes
the page scroll, and shrinking the strips would never have fixed it.

**The mixer's toolbar is in the rail, not across the top.** A
full-width band spent about 60px of height on four small controls, and
height is the one thing the strips want - every pixel it took came off
the faders and the meters. Moving it gave 23px back to each row's
body. It is real markup in the rail, *not* a `<template>`: a
template's contents are inert, so every id in it would resolve to null
at boot and each control would be wired to nothing without raising
anything. `renderMixRail` writes into `#mix-rail-blocks` rather than
the rail itself, or its first run would delete the toolbar.

**Two knobs a row in the rail, not three.** At 188px three knobs get
about 56px each - wide enough for the 26px dial and far too narrow for
the caption under it, which is the part that says what the dial does.
"pre delay ms" and "room scale" ran into their neighbours.

**The group hues were the meter ramp, which is why an armed group
looked like a clipping meter.** The four defaults were `--neon`,
`--neon-2`, `--warn` and `--meter-mid`, and three of those are the
meter gradient itself - `--neon` *is* `--meter-low`, `--neon-2` *is*
`--meter-high`, and the fourth is a meter token by name. So an armed
fader group painted its members' tracks in the exact cyan of the bars
beside them, and a full-height lit spine next to a meter reads as a
meter pegged at 0 dB. On a desk where fourteen outputs are grouped,
that is most of the row apparently clipping in silence.

`--group-def-1..4` are green, blue, orange and lime, clear of the
cyan-violet-pink-red ramp, of the loopback amber and of the white a
held peak uses, with darker values for the light theme. The rail's
colour picker reads the same token rather than its own list, or the
swatch and the mark on the strip disagree. This is the third time
this file has recorded two unrelated things sharing one colour, after
the scope's peak trace and the LFE disc.

**A dash card's height belongs to the person who set it.** A version
here sized each card from the face inside it, on the claim that nobody
could change `h` any more. That was read off the note above about the
height buttons and was false: the buttons went, and a resize grip
replaced them. The auto-fit rewrote `--h` on every paint, so a resize
sprang back, the packer's rows and the drawn rows disagreed, and a
signal wall changed height as channels came and went. Reverted. An
empty-looking card is fixed by a better default `h` for that element or
by dragging it, not by overriding a saved layout.

**A switch whose state is only a class cannot be read at all.** Every
toggle on the page carried `is-on` or `data-on` and nothing else, so a
screen reader announced "M, button" whether the channel was muted or
not - 167 of them on the mixer, plus 36 ADI-2 switches with no
accessible name, because their label is a sibling span. That is the
longest-standing complaint about TotalMix's own window (its UI is
unreachable to screen readers, and RME's answer on the forum was to
keep OSC control supported), so repeating it in a web console that
could simply not have the problem is the wrong end to copy from.

`aria-pressed` is on every switch and every live writer keeps it in
step with the class beside it - the strip's M, S and CUE, the inline
switches, the chips, the rack and rail toggles, and the ADI-2 rows,
which also get an `aria-label` from the text in their sibling. The
nine rail slots left without one are snapshot *actions*, where a
pressed state would be a lie. `mixer-controls-check` asserts the
attribute follows both the click and the frame that confirms it, and
was verified against the restored bug.

The stub had to be fixed first, for the ninth time. `setAttribute` was
a no-op and `getAttribute` always returned null, which makes any check
of an attribute vacuous - and `mixer-check` carried its own element
literal rather than `makeElement`, so it had no `setAttribute` at all
and an ordinary aria write crashed the harness while working on the
page. The shared stub now stores attributes, `makeElement` is
exported, and `mixer-check` builds its nodes from it.

**The control mirror is 24,000 entries, and moving one fader used to send
all of it.** Measured during a simulated drag: 68.5 MB/s down the socket
and 18.5 ms of JSON parsing per frame in the page. A client that connects
with `/ws?delta=1` now gets `sends` and `controls` whole once and then
`sends_patch` and `controls_patch` with only the changed entries: 0.01 MB/s
for the same drag. A client that does not ask still gets whole frames, at
most every two seconds, so an older Home Assistant integration keeps
working. Two rules keep it correct. A client whose frame was dropped is
marked stale and gets a whole frame next, because a patch on top of a
missed patch is silently wrong. And the page replaces its array when it
merges rather than editing it, because the lookups key on identity.
Compression applies only to frames above 16 KB; the meter frame is small
and sent twenty times a second.

`app.js` and `styles.css` go out gzipped from a cache built once per hash,
with the encoding in the ETag: a 304 for the wrong encoding hands the
browser a body it cannot read.

**Scenes exist because TotalMix publishes `/snapshot/load` and no store.**
`internal/desk/scenes.go` copies addresses out of the control mirror, and the list of
what it may copy is an allow-list. Preamp gain, 48 V, instrument and the
control room are left out, since recalling a scene must not put phantom
power on a socket that has been repatched since. Recall writes only the
differences, sets levels and mutes last, pauses 5 ms every 16 writes, and
saves what it is about to replace first. The exception to writing only
differences is after a snapshot: TotalMix sends no feedback for one, so
the mirror no longer describes the desk and everything is written.
`noteSnapshot` watches both directions for that reason. A scenes file that
will not parse is never overwritten.

**What a recall leaves alone is decided on the server** (`internal/desk/scene_scope.go`), so the
dashboard, MCP and the API follow it too. The window only shows it. TotalMix moves
the members of a fader group together, so writing one member would also move a
protected output: such a recall is refused, not done halfway. The automatic
"Before ..." scene holds only what the recall replaced and ignores the protection,
or an output protected afterwards would stay as the recall left it.

**Block diagrams are a list of boxes and lines** (`block-diagram.js`), used by the signal
path and by the units (`hardware-diagrams.js`). The renderer knows nothing about audio.
RME's own drawings were read from the manuals as pictures, because their text has no
lines. Selectors that take many sources are drawn as one tall box, or the lines would
cross. A line is lit only from a source with a signal to a sink with one, and an ADI-2
mode that is not set is drawn without any. A drawing is for units that are mostly not
here, so `diagram-check` measures each one: it found sockets that were left out, and a
line through a box. Put a new unit in `UNIT_DIAGRAMS` with the manual's
chapter, its PDF and the page, which the line under the drawing links to; an interface
with TotalMix is a table in `INTERFACES`. A box's colour says what it is for (`toneOf`, the
themes' `--bd-` colours), and never good or bad.

**Cards fill their room with figures, unless told not to** (`card-extra.js`,
`meterOpts.extraFigures`). They are readings the page already has. The ADI-2's display
follows its "Hor. Meter" setting: Pre, Post or both (in Dual the bar is Pre and the thin lines are Post, as the owner sees it on the
unit, although the manual words it the other way round), as smooth bars with RME's scale
lines, and the spectrum is left as it was. Post is worked out from the source and the
output's settings, because the unit sends no levels.

**Speaker sets are mutes, in an order** (`internal/desk/speakers.go`): the other sets first, then
levels, then the chosen set opens, so for a moment nothing plays and never both. What
a set is doing is read from its outputs by the page, not remembered. The dim is ours,
by lowering the levels, because the ADI-2 has only on and off. It counts as over once
a level is not where it left it, and ending it then raises nothing. A switch whose
levels would move members of one fader group apart is refused, since TotalMix moves
them together.

**The listening level moves a set together and never applies its trims**
(`internal/desk/speaker_balance.go`). It used to apply them, so on a set that stood apart from
its trims a small turn raised the subwoofer 15 dB, and a fader group blocked the volume. During
a drag the balance comes from what was sent last, not from the reports: those are a mix of old
and new levels, and the balance would drift. A set stops 0.5 dB above the bottom, since a
speaker at its lowest level counts as off. All stop where the first one reaches an end, or the
balance would be squeezed. The saved trims come back only when asked for: `GET /api/speakers/trims` says where
each output would go, and the restore sends that plan along and is refused when the desk has moved since.

**"Why is there no sound?" only reads** (`signal-path.js`). It walks from one source
to one output and names the first step that stops the sound, or else the first that
makes it faint. A source's groups are read for that send, not for the submix in view.
A cable and what feeds an ADI-2 are marked as noted. When every step is fine it says
that nothing after the output is reported, and does not guess at the amplifier.

**A copy that replaces a submix starts with nothing chosen.** The source
list restored its previous value through `Number(keep)`, and `Number("")`
is 0, which is always an output, so the select showed a blank box over 53
options while the button beside it looked ready. It now offers "choose an
output" and the button is disabled until something is.

**The strip height is stated, and the fit measures the rows alone.** Three
earlier versions of `fitMixerHeight` failed for different reasons: the
rail's overflow was read as the rows', the correction loop oscillated, and
the strips were 6px taller than the sum the loop was using, so the rows
grew after they had been fitted. `--strip-total-h` is now the strip's
actual height, declared on `:root, .mix-row` because a custom property's
`calc()` is resolved where it is declared and a row's own override never
reached the one on `:root`. Three rows fit down to a window about 840px
tall; below that the page scrolls.

**A Signal bar is clipped, not resized.** The bars were given a width, and
the colour ramp is a background of the bar, so the whole ramp was squeezed
into whatever length the bar had: a channel at -50 dB ended in clip red.
The rule meant to prevent it used a `--full` variable nothing ever set. The
bar is now always full width with a `clip-path` over it, so a colour means
the same level on every row, and painting no longer costs a layout per
frame.

**A page says when it closes.** Reports are kept for thirty seconds, so
every rebuild left the old page's last report behind and counted it as a
stale page, which failed `serving-check` on a healthy restart. A `pagehide`
beacon with `closing: true` now removes it. A page that is killed rather
than closed still ages out. The page also closes its socket then: Chrome keeps
a page it left frozen for the back button, and the server was sending frames to
six of those during a screenshot run and dropping half of them.

**Review the meters with levels on them.** The desk was silent for a whole
design pass, and an empty meter hides nearly every fault a meter can have.
Injecting frames into one headless page (replace `handleFrame`, drop the
real `meters` frames, call it with synthetic ones every 50 ms) touches
neither the server nor the desk, and it found four things at once. Names
on the dash wall ran over their own bars; `fitText` cuts them to the
column now. The LFE label sat under the scope's outline. The Signal wall's
canvas was a direct child of a padded panel, and `clientWidth` counts
padding, so it was always 26px too wide and lost its last column. And the
numbers trailed their bars by up to 9% of the scale: the ten-a-second text
window was opened once per animation frame, but the paint gate skips most
animation frames on a display faster than 60 Hz, and a window opened on a
skipped frame was lost. It is opened per paint now.

**The MCP server is a list, not a second controller.** `internal/mcp` maps a tool to
a call RMEdiy already had. The list is built for every request from what is
connected: a group kind, a control room switch or a snapshot is offered only
if TotalMix has sent its address, and the ADI-2 tools take their names,
choices and ranges from the connected model. `set_control` refuses an address
the device has not reported, so an assistant cannot invent one. A risky change
answers "needs confirmation" and does nothing until it is repeated with
`confirm`. `rmediy mcp` must return from `init()` before any port is opened.

**MCP reaches every endpoint, but not past its checks** (`internal/mcp/knowledge.go`). `call_endpoint`
runs a request through the router with the caller's own key and address, so an endpoint's own checks
still apply. Only what is in `apiRoutes` can be called, and whatever changes something needs
confirmation. `closed` lists what stays shut: logins, writing the configuration, the screen's picture.
`read_docs` cuts the embedded guides at their headings, so a new chapter is found without doing anything.

**A batch is checked whole before any of it is written.** `internal/mcp/desk.go` holds the
tools beyond levels and mutes. `oscmcp.Plan` and the ADI-2's `plan` check the whole
list first, so `set_controls` and `set_adi_many` can refuse one bad entry or ask once
for all of them. What TotalMix needs to be asked about is in `oscmcp.CheckTotalMix` only. A change inside a batch
cannot carry its own `confirm`. A copied submix keeps only the values it
replaced, so putting it back leaves other mixes alone.

**Global Mute does not mute everything.** By the UFX+ manual (chapter 25) it
switches the mutes that are set off and on again. Turning it off brings back
every muted channel, so MCP asks first.

**What `channelGroups` keeps is the pairing, not the channels.** Its `members` are from when the pairs were
last worked out, so their levels and mutes are old. `stripLeaders` gives the present ones. The Overview's
knobs used the old ones and jumped by 5 dB for a moment at every status frame.

**One value has one printer.** `formatLevel` is for levels and `formatDB` for faders:
-65 is the end of a fader (`MIN_DB`), while levels go down to -99. A meter without a
reading has `NO_LEVEL`, never -65: that is a level like any other. A frequency goes through `eqHz`. A list of channels meant for reading goes
through `signalCells`, because the right side of a pair has only a generated name
("Output 64"). `totalMixMeters` leaves out the converters' levels.

**An EQ band's colour is `--band-1` to `--band-9`**, always as a variable, so it follows
the theme. None of them is a colour that means good or bad.

**A card with more meters than fit draws whole rows and says "+N more".**

**Only the Home Assistant integration is Python**, with `ha-check.py`, which runs it.
Other tools are Go or Node. `go run ./tools/odscsv <file.ods> <folder>` turns RME's
tables into CSV.

**One font for text, the code font for wire data.** `--ui` is the page's font;
`code`, `pre` and the OSC table use `--mono`. Canvases do not inherit it and name
`CANVAS_FONT`.

**Main Out has no fader address.** `/controlroom/mainout` is the number of an
output and the level is that output's volume. `SetMasterLevel` wrote to
`/controlroom/mainout/fader`, which does not exist, so the Main Out slider in
Home Assistant and on the console did nothing and read 0 dB.

**The control room's assignments point at two different lists.** Main, Main B,
phones and cue are outputs. Talkback and external in are inputs, by the UFX+
manual's settings chapter. `ROOM_ASSIGN` carries which, and one `ctlChannel`
draws the picker on both pages.

**Another website cannot make changes.** Loopback is a trusted address, so any
page open in this machine's browser could have posted to RMEdiy.
`sameSiteWrites` refuses a change whose `Sec-Fetch-Site` is `cross-site`. Only
browsers send that header, so scripts and SignalRGB are unaffected.

**Undo records where a write leaves, for the request that made it.** A console page
sends `X-RMEdiy-Page`, and `X-RMEdiy-Step` for writes that belong together
(`newStep`). `totalMixFor` then returns the same mixer with a recorder on it
(`TotalMixService` is a pointer to the shared core plus that recorder), so the value
before is the mirror's and nobody else's write can land in the step. An ADI-2 write
goes through `sendRecorded`. Not recorded: snapshots, EQ Preset Select (it loads over
the bands), names, `/api/rew` (it puts its own routing back) and classic mode. A
new way to write from the page has to match `UNDO_PATHS` in `undo.js`. "Changed since" allows for rounding by
the device, while whether a step did anything is judged exactly. Writes of a step go
out by `rank`: the ADI-2's own settings first, levels and mutes last. Room correction
keeps its own Undo, because that one must survive a restart.

**The volume limit sits where writes leave** (`limits.go`, in `Send` and
`SendCommand`), so no client can go round it. It is off by default. Presets and
typed values that raise a volume by more than 12 dB ask for a second press
(`js/level-guard.js`).

**"Live" is one state per device** (`js/link.js`). The ADI-2 and the converters
count as online only while they keep answering. `main_destination` comes with every
status frame and is absent until TotalMix has sent a routing.

**A second RMEdiy opens no device** (`running.go`). Started beside a running one, it shows that
one in the terminal, or stops with a message when `-headless`. Two of them polled one MADI line
and the ADI-6432 seemed to come and go: `status_replies` counted six answers a second from a
unit asked once.

**A scan asks twice.** Two units on one line talk over each other, and one lost answer
removed a working ADI-6432 from the page for five minutes. After the sweep, whoever did not
answer is asked again, and a known unit once more by itself, before it counts as gone.

**A converter's settings request needs quiet around it.** The ADI-8 QS sends
nothing when a key is pressed; its manual (19.2) says it only answers requests. It
also drops a status request that has a level request right behind it. Sent that way
it answered none, while the ADI-6432 on the same port answered all, and its settings
followed only the five minute rescan. `madiStatusTurn` asks one unit at a time and
holds the level requests until it has answered. `status_replies` in
`/api/midi/madi/levels` counts the answers.

**A converter's settings are pushed, not fetched.** The `madi` frame carries them
whenever a status reply differs. The page read them once, on opening, so a key
pressed on the ADI-8 QS changed nothing on its picture. The unit reports levels and
settings but not its lamps, so peak hold and GR AUTO are drawn as chapters 8.3 and
8.4 of its manual describe them. A hold that began before the page opened is not
shown.

**A trusted address is not enough; the name has to be ours too.** A website can
point its own domain at 127.0.0.1 and then read and write here as the same
origin. `ownHostName` applies `trusted_networks` only when the request names an
address, a private name or one in `auth.trusted_hosts`. Tests need a `Host`:
httptest's default is `example.com`, which is refused. `sameOrigin` covers the
plain-http LAN case, where browsers send no `Sec-Fetch-Site`.

**Output 0 is a real destination.** `mixAddress` treated it as "nothing
reported yet", so on this desk every input and playback level, pan and solo
from Home Assistant went to an address TotalMix does not have. Solo on an
output is cue, and that is one address holding the output's number.

**Nothing on the OSC path may wait for a file.** `MarkStateDirty` took the lock
the state writer holds for the whole write, so each save stalled the meters.

**Strip order is the user's and lives in the browser**, as keys per row in
`meterOpts.stripOrder`. A channel missing from it goes after the one it
follows in TotalMix, so a new device block does not land at the end.

**The Hardware page was called Rig, and the code still says so.** `#rig` in an
address opens it; functions and CSS classes keep the `rig` prefix.

**Every pictured device's sockets and lamps are on its SVG maps**, fetched for the
units that are connected. A converter's decoder fills
`Panel` (lamp id to on, off or flash), `Sockets` and `Displays` in its report, and
`madi_panel_test.go` fails if an id is not on the picture, or if a lamp on the
picture is neither decoded nor on the list of those the unit does not report.
Open the map itself to see it on its picture.

**The strips' bars and peak numbers are drawn on one canvas per row** (`drawLanes`),
which lies inside the scroller and moves with the strips. As elements they were the
cost of the page: every change to one made the browser paint or sort its strip
again. With all 134 strips moving, in one headless Chrome on this PC:

| How a bar was drawn | Frames a second |
| --- | --- |
| a mask scaled over a coloured track (0.4.0) | 36-50 |
| a moving, clipped, see-through element | 17 |
| a background with a changing size | 21 |
| one canvas per row | 179 |

The page itself paints at 60 at most. The peak numbers, written ten times a second
as text, still cost one skipped frame in five until they moved to the canvas too.
Our own code never took more than 3 ms in any of these, so `paint_p50_ms` does not
show it: read `fps` and `frame_p95_ms` in `/api/console/stats` after changing
anything on a strip. Printed digits are placed with a margin and not a transform
for the same reason.

**TotalMix's low cut is drawn into the EQ curve, with the EQ off too**, because it
has its own switch. The manual gives 3 dB down at the frequency for every slope.
The shape was fitted to TotalMix's own curve at 12 dB/oct: equal first-order stages
are within 0.25 px, a Butterworth is 1.4 px out. The other slopes follow the same
rule and have not been compared.

**Trim is not in Global OSC.** Neither RME's table nor the live mirror has it, so
TotalMix's own Trim buttons cannot be read or pressed from here.

**A lamp on a picture needs an id to be refreshed.** The ADI-8 QS meter lamps had
none, so they changed only when the page was rebuilt. Lamps now follow every meter
frame and sockets every half second. The converter is asked for levels every 50 ms
and answers about 19 times a second.

**An ADI-2 has no meter until its source is chosen.** RMEdiy gets no level from it.
The Overview used to fall back to the Fireface's main output, so an ADI-2 output
showed another device's level under its own name. What feeds it is wiring, which
nothing reports, so the card asks, and names the source once it is chosen. The
controls on that page are any channel (`monitor-targets.js`); an input or playback
is a send, so its card also has the output it is heard on.

**One output is always selected** (`submixToShow`), as in TotalMix: the one chosen here, else
the last one in this browser, else TotalMix's main output. Before TotalMix has sent its routing
there is none, so `state.submix` can still be null. TotalMix's Mirror, which keeps two mixes
equal, is not in Global OSC. Its FX send follows the fader by itself.

**Which submix is on screen is separate from what a channel feeds.** The name at a
strip's foot opens TotalMix's routing menu (`strip-routes.js`): ticks are the outputs
the channel feeds, bold is the one shown. A width change must call `dropLanes`, or the
meter canvas keeps its old width and holds a scrolled row past its last strip.

**The mixer has two faces, strips and a routing matrix** (`mixer-matrix.js`). Both take
the same filters and set a level through `typeLevel`. Favourites, own channel colours
and strip order are display choices in this browser (`channel-marks.js`). Selecting several
channels is `mixer-select.js`. The control room block and the channels fixed at the left of a
row are `mixer-dock.js`; both hold real strips, built by the same `stripMarkup`.

**The strip's foot is TotalMix's**: the level with a faint "-" beside it, which narrows the
strip, and the routing on a row of its own. `--strip-dest-h` is that row; it is 0 on outputs.

**Room correction is a page, and leaving it is what closing the window was**:
`leaveRoom` puts the routing back. A calibration path holds the user's name, so only
the file's name leaves the server. The target curve and the status call follow REW's
API description and have not been tried against a running REW.

**A surround card with a `src` follows nothing on the Surround page** but the layout,
and that only until it has one. Without `src`, `spk` or `lay` it is the page. Meters
and difference cards can name a scope on the same board (`link`) and then use its
speakers. With the scope gone they use their own again.

**The header shows eight tabs.** One with `data-under` appears only while its group is
open: Surround under Meters, EQ under ADI-2, OSC under Setup. Ctrl+K (`finder.js`)
goes to any page, channel, dashboard, device or setting. It never changes the desk.
It is plain word matching (`finder-match.js`) over a list built when it opens
(`finder-items.js`). A language model was considered and left out: it would add tens
of megabytes or more, and the list is a few hundred known things. A word such as
"muted" is asked of the desk, so it never falls back to a similar name.

**Pinned strips have their own container** beside the row (`STRIP_HOSTS`), with
their own meter canvas. Held in place inside the scrolling row, their bars would lag
a frame behind it. A pinned strip is shown whatever the filters hide.

**The session counts by strip, in the page** (`meter-session.js`, `meter-channel.js`).
A pair passes a level once. A channel's own alert level (`alarmFor`) wins over the one
for all, and "off" counts as its own. Labels (`ownLabel`) are only for the meters; the
mixer shows TotalMix's names.

**Cards live on a board, and the Overview is one more board.** `dash-elements.js` says what
can be placed, `dash-layout.js` packs and saves, `dash-options.js` and `dash-editor.js`
change it, `dashboard.js` builds and paints. `dashBoard()` and `dashHost()` give the board and
the place of the page on screen; the Overview's is `state.overBoard`, saved beside the list and
never in it.

**A dashboard card is drawn or mounted.** A drawn one has `paint` and gets a canvas
every frame. A mounted one (`dash-controls.js`) builds its nodes once and returns a
function that updates them, so a button is not replaced while it is pressed. That
function runs ten times a second, which is right for figures. One that draws something
moving sets `everyFrame`, or it looks late: the Stereo balance did. Its
volume is the Overview's own (`overviewMonitor.mount`).

**The ADI-8 QS does not report its REMOTE key**, so the OPTN lamp is the one lamp lit
from evidence and not from a reading (`adi8qsRemote`): the unit takes requests only
from the source chosen there, so one that answers over MADI is on OPTN. The lamp's
text says so. It goes dark when the unit stops answering.

**The setup guide reads what the connection check reads** (`setup-guide.js`), so the
two cannot disagree. The API list shows changes as a command and never sends them.

**The console shows one TotalMix host.** The server runs several and takes
`?device=`, but the websocket carries only the first, so a selector would need
frames per device first.

**The hover help is a list** (`help-texts.js`): a part is found by selector, a TotalMix
control by its address, an ADI-2 setting by its name, the innermost first. The texts are
ours and short. The link leads to the paragraph in RME's PDF: `help-places.js` holds its page,
section and first words, and `tools/help-places.mjs` writes that file from the PDFs. Chrome
goes to the first match in the whole document, finds words inside other words and joins words
split over two lines, so the words must not occur anywhere earlier. Firefox marks them with its own `search`. `help.js` moves the card into an open window,
because outside one it could not be clicked, and puts the browser's own tooltip away
meanwhile. A new control on the page needs an entry; `help-check` finds missing settings.

**A shortcut that changes the desk needs a strip with the focus** (`shortcuts.js`).
The sheet behind `?` is drawn from the same table the keys are read from. A strip
gone to by search or by `.` and `,` has its focus on the level button, not on the
fader, so an arrow key pressed next does not move a level.

**What the manuals say about single units**, checked in `tools/rig-check.mjs` and
`madi_panel_test.go`. Most of it is one line in a chapter about something else, so
read all of a manual before drawing its unit:

- ADI-8 QS: digital patch mode uses every digital input at once, and each lamp
  without a signal flashes (9.16). The dump does not say that only the chosen
  input's lamps light, so all are drawn.
- ADI-6432: AES has 32 channels at 48 kHz, 16 at double speed and 8 at quad (9.2).
  MIDI passes between the DIN sockets and MADI whatever the remote source is (12.1),
  so a DIN socket is never called unused.
- Micstasy and DMC-842: a locked input flashes on the internal clock until it is in
  sync. They do not report REMOTE either, so `remoteOnOptn` covers them too.
- ADI-642: with Auto Channel on, the matrix in the dump is not in use.
- ADI-2 Pro and 2/4: phones 1/2 are off until Dual Phones is on, plugged in or not.
  "Mute Line vs." silences the rear outputs while phones are in, balanced phones do
  so on a Pro only, and a Toggle Phones/Line hands it to the knob, whose position is
  not reported. TRS stays at +19 dBu when the Ref Level is +24.
- ADI-2 DAC: one converter, so Line, Phones and IEM take turns. The XLRs are 6 dB
  above the Ref Level, and IEM is fixed at -3 dBu.
- All ADI-2: digital outputs stop at 192 kHz, Bass/Treble and Loudness go off above
  it, DSD turns every effect off, and a bitstream on SPDIF is muted.
- UFX+: MIDI Port 3 is optical MADI and Port 4 coaxial (21.4). Some reverb controls
  act only on some types (25.6). A channel hidden from OSC in Channel Layout is not
  sent at all.

**Two converters can agree in model and device id**, one on each MADI line. The
second gets its MIDI port in its key (`nameMADIUnits`) and keeps it when the first is
unplugged, until RMEdiy restarts; everything that names a unit
uses `unitKey` in Go and `madiKeyOf` in the page.

**A large volume rise is confirmed for one control, one mix and one level**, and is
measured from the bottom of that control's own range: -114.5 dB on an ADI-2, not the
-65 of a TotalMix fader. A typed level is judged from where the level is at Enter, not
from where it was when the box opened (`typeLevel`).

**Only a confirmed write counts as done.** `writeEQCurve` answers "applied",
"unconfirmed" or false, and the last two both leave A/B, Undo and Bypass able to go
back: an EQ that stopped half way is a mix of two curves and is never kept as either.

**`faderlin` is turned into dB where it arrives** (`inDB`), with RME's own curve, and
stored at the dB address. So the page, scenes and the volume limit see one form.

**One key and one lit key** are declared in `controls.css`: a soft see-through shape with
no box and no ridge round it, as in TotalMix. On a channel, mute and solo are one key in
two halves, and a lit EQ or DYN lights its letters and a small lamp, not the whole key. The signs beside
the fader have a tile only under the pointer or while their page is open. A button sets its size
and, where the colour means something, `--lit`. It does not get a look of its own.

**The driver's settings are out of reach, by decision.** Clock source, lock per input,
MADI and optical formats and buffer size are not in Global OSC or in the registry.
Only RME's MADIface settings window shows them, and reading another program's window
was ruled out as too invasive. The UFX+ lamps they would light stay "not reported".

**A saved MIDI port number is checked by name at every start** (`movedADIPorts`).
After a restart of the PC the ADI-2's saved numbers led to a network MIDI port, and
the console still said "sync", because a written value counted as something the unit
had said. `statusLoaded` now needs a real answer as well. Ports without the unit's
name are left as saved, for a unit behind an ordinary MIDI interface.

**An unknown login attempt begins again by itself** (`restartLogin`). Attempts live in
memory for ten minutes, so a restart of RMEdiy or an old tab loses them. A second
failure within a minute shows a page instead of looping.

**After a restart of the PC the installed copy is the one that runs**, not the one in
this folder. `dev-up.sh` updates whichever holds the port. Check the build before
looking for a fault in the page.

**A port is remembered by its name, for the converters too** (`madiPortsNow`,
`mergeMADIScan`). A converter remembered from an earlier run does not count as
answering until it has answered in this one. An ADI-2 switched on after the start is
looked for every 30 seconds while none has ever answered (`lookForADI`), and the page
then loads its settings list again.

**Active signals holds every device that sends a level** (`signal-devices.js`). The
devices left out are what is saved, so a new one is shown. An ADI-8 QS channel
always has its own eight steps, on every wall and whatever the chosen face, and is not smoothed,
because there is no reading between two bands. It is part of the wall on every face: a row
of steps among digital rows (`paintStepRow` in the list, `drawADI8QSBar` on a canvas), a
ladder in a cell among Dorroughs. In the list the steps lie at their places on its
dB ruler, with gaps between them, and the figure is the band. A block of its own under the
others looked odd, and a plain bar would be a level the unit never sent. Among needles it is
a dial (`drawADI8QSDial`) whose scale is the eight steps, equally wide. The needle stands in
the middle of the reported step and never between two.

**The mixer's balance of a pair** (`setLean`, off at first) is by the RMS where there is one,
whatever the bars show, and is drawn on the lanes canvas. Its 9 px come off the faders.
**Any output can be measured elsewhere** (`loopbackRows`), also one with Loopback on that
Windows has no recording device for, which was missing from the window at first.

**The needle meter is a studio dial** (`face-vu-studio.js`), drawn on a plate of 480 by 281
and scaled as one piece. A cell gets the plate's proportions (`PLATE_RATIO`) and is never
stretched to fill a box: stretched, the Overview's looked far too tall. The face does not
change between frames, so it is drawn once for each size (`studioCached`). The size is counted in screen
pixels and the place is not part of it: with it, a wall at 150% scaling needed more pictures than are kept,
and they were drawn again in every frame. `vuDial` has the
hardware's scale from -20 to +3 and the older dial in the theme's colours (`face-vu.js`).
The figure is always in dBFS. Cells snap to whole screen pixels, or a pair shows a seam.

**A pair on needles is two dials side by side** (`vuHalves`), each a full cell, which touch and
share one frame. Two needles in one dial were tried and rejected. The left one carries the
balance, from the levels alone, and the right one the phase, each as a flat edgewise meter
printed on the face (`studioEdgewise`), its pointer coming
up out of the foot. Two linked channels with a dial each share them in the same way (`shareVuMarks`); one whose partner is not in sight shows both. One lamp
lights a pair, so there is no seam. Without a reading there is a scale and no pointer.
The other faces have a bar and a dot, so that one is not taken for the other.

**An ADI-2's display is ours, not its own.** The unit sends no levels. The picture's analyser is
the 31 band filters on the channel the user named as its source, and the card says so and has the
choice on it. It must be quick: `liveBands` and `lcdPeak` rise at once and fall 60 dB a second (RME
gives no figures), without the jitter delay and the RMS. Audio frames go out about 30 times a second by
`hub.FeedNow`, which sends that one feed and leaves the others on the 50 ms tick. Its three lowest bars
have filters of their own (`pkg/measure/lowest.go`): with the strict row they stayed empty under a drum
at 50 Hz, and with single biquads each showed its neighbour's tone in quiet bass, 10 to 15 dB too high. The Spectrum card keeps the strict ones.

**The browser gives the canvases to the graphics card by itself.** `drawn_by` in `/api/console/stats` and
the connection check say what draws the page. Headless Chrome is software, so its frame times are a worst case.

**Quick mix has one column a channel, divided by lines**, and shows a channel's colour as a dot. What
is in a column stays at most 184 px wide, in its middle.

**Quick mix is the mixer's own channel** (`stripParts`, `paintStripValues`, `wireStrips`, `readStripMeter`,
`drawLaneRow`). A card stands in its own mix: `inMix(index, run)` sets it for as long as `run` takes,
and `atStrip(el, run)` finds it from `data-mix`. The mixer looks for its channels only in `#mix-rows`.
Its channels share the card's width, up to 180 px each.

**Measuring and drawing are apart.** A tall wall or a wide bridge draws only what is in view (`seenPart`),
with 240 px more on every side. A face outside it goes through `measureFace`, so its held peak,
afterglow and balance go on as before.

**A level on its way has one name** (`levelKeyOf`, `sendKeyOf`): the output, or the send with its source and
destination. The knob on the Overview, Quick mix, the mixer and the matrix all write and read it there, so they
move together in the next frame (`waitingChanged`) and go back together when it is refused (`refusedKey`). By the
channel alone, two cards with one source in different mixes showed each other's level.

**A figure is the face's own reading** (`shownFigures`, `faceText`): the same delay, the same frame, without the sub's
display trim. The figures under a meter were read for the digital face, 40 ms ahead of a Dorrough.

**Monitor control begins as Compact** (`monitor-compact.css`): all about an output in one column. Grouped and By
output stay. On a phone Compact is Grouped (`layoutNow`).

**The digital list writes only the rows in view** (`rowsOutOfSight`, `styleOnce`), and measures them all. With 134
rows at 3840 pixels, without a graphics card, that went from 44 to 57 frames a second.

**The graphics card takes a whole wall as one order** (`gpu-canvas.js`). The browser gives canvases to
the card by itself, but each `fillRect` is an order, and 192 Dorroughs had some ten thousand a frame.
`GPUPainter` answers like a 2D context and collects them. The faces do not know which of the two they
draw on. It has only what the faces use: for a curve, a shadow or a round gradient use `drawPicture`. Any
error switches it off and the same frame is drawn in 2D. Without a card the same faces
draw on the 2D canvas. What stands still is one picture on both ways (`drawPicture`), also the lit and the
unlit LED row, so only the few LEDs that stand out are drawn. With 192 channels at 3840 pixels wide the
Dorroughs went from 34 to 155 frames a second and the needles from 63 to 117 (RX 5700 XT, 60 is the
page's own limit). Every page needs 1 to 4 ms of our own code a frame, so a Worker would bring nothing.

**A computer that cannot keep up gets less sharp canvases** (`easeDrawing`, `screenScale`), after
three slow reports, and only for as long as that helped. Use `screenScale()` and never `devicePixelRatio`.
Readings are never changed.

**The needle has the RMS as it comes.** With TotalMix's RMS, an average over 200 ms, it is not
smoothed again. Without it `vuBallistic` takes the peaks to 99% in 300 ms.

**Quick mix keeps its own order.** Dragging a name uses the mixer's `wireStripMove` with `reorder`, and
turns what was shown into the card's own list. Options has arrows for the keyboard and for touch. Its stereo balance is
the card's own option (`lean`) and on at first; the Mixer page has its own switch.

**On a phone a bar puts its further settings behind one button** (`wireFoldMore`, `.fold-more`). The
mixer's button counts the filters that are on, because a hidden filter looks like missing channels.

**What is out of view is not drawn** (`inView`): the signal wall, the monitor meters, Quick mix and the
hardware pictures. A card that measures or keeps a past goes on, so only `onlyDraws` cards stop. The text
width cache has to hold a full page's figures: at 400 entries it was emptied all the time.

**The Spectrum analyser card uses that fine spectrum too** (`spectrum-analyser.js`, its sums in
`fine-math.js`). Overtones and THD are printed only while one tone has 99% of the power and has
stood still for two seconds; music would otherwise get a distortion figure.

**The spectrogram has its own spectrum** (`pkg/measure/fine.go`, `spectrogram-fine.js`): four
windows from 1.4 s for the bass to 85 ms for the treble, 48 steps an octave, with the power
of each bin moved to the frequency its phase tells (reassignment). Power is moved and never
scaled, so a tone reads its level and noise has no step where two windows meet; the tests
hold both. Each range is drawn at the middle of its window, so the bass at the right edge is
0.7 s behind. The 31 bands stay for the Spectrum, where the balance is what counts. A higher
sample rate would not tell bass notes apart any better; only a longer window does.

**ASIO can read the inputs, and only them** (`audiocap/asio_windows.c`, `audio.asio`, off by
default). It has all 94 inputs of a UFX+ in one clock, also those without a Windows device.
An ordinary ASIO client does not hear what other programs play, so playback stays with
WASAPI, and the final outputs are in neither. Rules it keeps: the sample rate and buffer
size are read and never set, no outputs are opened, and inputs are found by the driver's own
names with the unit number TotalMix shows. The driver lives on a thread of its own with a
message loop. Its calls do not say whose they are, so there is one stream at a time. A reset
request ends the stream, and it is opened again two seconds later. While it is open Windows'
recording devices are left out (`insteadOf`), and they come back if it does not open. While
the inputs are measured other programs cannot change the sample rate.

**What smooths or holds a level is named by the place it is from** (`pointTag`), or Pre FX
began from what Post FX had left. The history is always Post, so a card that draws a live
level beside it runs inside `afterEffects`. The full scale lamp (`overLately`) goes by the
level the device sent and not by the hold or the sub's trim. After a pause in the audio the
phase and the spectrum's average begin anew.

**`noteArrivals` cannot tell a quiet OSC channel from a missed beat.** It takes the way to the
next reading as 100 ms at most, or a sudden rise would be drawn before it came.

**The displays on the device pictures** (`hardware-lcd.js`, `hardware-adi2-screen.js`) copy the
real ones and show only what is known. An ADI-2 has its analyser only when a meter source is
chosen for it, else its volumes.

**A slider or knob moves on a drag only, on every page** (`wireDragOnly`, called by
`wireControlHost`). A value the server refused is put back at once, also in the control
that has the focus.

**The other mouse actions are TotalMix's** (`mixer-gestures.js`, `clickControl`; manual 25.3,
25.9 and 26.3). The wheel counts only when it began on the control, or scrolling past a
fader would move it. Double click obeys `riseAllowed`.

**Global Mute is the master of every mute** (`mutesIdle`). With it off a set mute does
nothing, in TotalMix either, so M is drawn as an outline and speaker sets refuse to switch
(`mutesWaiting`). With no mute set it may be off as well, and a switch then turns it on.

**Group marks are painted, never rebuilt.** `groupflags` holds the mute in bit 0, so with it
in the markup signature each press of M rebuilt every channel, which was seen as a flash.

**A trim is judged from where the drag began** (`Link.stood`). Judged from the step before,
one late report made every later step look refused, although TotalMix had followed.

**A picture of the desktop needs the key** (`/api/displays/preview`), as a write does.

**The dot on the surround scope is worked out, not measured** (`levelLean`): the
speakers' directions weighted with their power. A plain sum would lean to the front
with equal levels, because more speakers stand there, so the rear ones are weighted up
until equal levels give the centre. Its text says that it comes from levels, not phase.
The red circle (`overallLevel`, off at first) adds the powers of all speakers but the sub. DIGICheck has
one too, but RME does not say what it counts, so ours is not claimed to be the same.

**Questions are asked with `ask.js`**: a name, one of a list, or yes and no. It gives a
promise. `module-check` refuses the browser's own boxes. When something is deleted or
48 V is turned on, Cancel has the focus.

**A setting that cannot work is refused before it is saved** (`config_check.go`, 400 with
the setting's name). A bad port was otherwise found out at the next start, with no page left
to correct it on. The Setup page sends only what was edited, and refuses a field that was
changed both there and on the server since it was opened.

**A value the server refused goes back to the last one it accepted** (`queueSend`). The new
value waits in `state.pending` and reaches the mirror only after the answer. A strip's pan and
level have their own key each, or moving one drops the other.

**In Home Assistant a name does not mean the unit answers.** `adi_available` is for
building entities, `adi_online` for whether they are available.

**The RMS comes from TotalMix's Network Remote, the dot beside it from the levels**
(`pkg/tmremote`, `rms.js`, `docs/ufx-metering.md`). OSC has peaks only. The
server for RME's Remote app sends an RMS and a peak for all three rows, about 20
times a second, on an undocumented protocol. Compared with captured audio: peaks
equal, RMS with a full scale sine at 0 dBFS, a 200 ms average of power. The page
must not average it again. Its peak is held for two seconds. It was used as the dot
for a day, so that both came from one feed, and the dot stood still: that was
reported as the meter working very badly. TotalMix keeps
Post FX for each session, and a new one gets the RMS before low cut and EQ, where OSC's
peak is after them: the Subwoofer's peak was below its RMS half the time. The button in
TotalMix's window says nothing about our session. `postFX` asks for it as RME's Remote app
does, which was found by passing that app's traffic through a relay. Should TotalMix not
answer, `post_fx` in the status is false and the peak can be the lower one. The Dorrough
then draws the dot inside the bar. Raising it to the end of the bar hid that. Both feeds go through the same
delay (`noteArrivals`). TotalMix's held peaks are not drawn beside an RMS. A real RMS keeps
its own distance from the peak, so the gap setting only darkens one LED there. The
client sends GETs, a heartbeat, this one setting of its own session, and Trim. Keep it to those.

**With TotalMix's Peak Hold Time at 0.1 s the levels are Remote's, not OSC's**
(`level_source.go`). Its peak is the highest of the hold time, so nothing between two
frames is lost, and the frames are even. `holdWatch` finds out from the levels: a held
peak cannot fall right after it rose. The same setting shortens the held marks of the
second OSC slot, which is why `Holds()` is empty then and the page holds peaks itself.
`FlushNow` sends these frames as they come; on the hub's own tick three of twenty were
lost. OSC's levels are kept beside them for the moment the feed stops.

**Trim is one command, and TotalMix does the moving** (`pkg/tmremote/trim.go`,
`totalmix_trim.go`, `trim.js`). It writes the summary of a source's sends (destination
byte 0, field 0), as RME's Remote app was recorded doing, and TotalMix moves every open
send by the difference. Doing it over OSC would be up to 50 writes a step and would move
outputs set to No Trim, which OSC does not report. A trim counts only once a send has
moved by that much in the host's report. The page sends how far the fader is from where
the drag began, not a level: with a No Trim output as the highest send, a level would run
away. Undo holds the single sends, so it is exact also after some reached the bottom.

**The state from the same server is only shown, not a mirror.** The host reports changes
as they happen (type `0b`), and `Listen` merges them. Everything is read again when
Setup's list is opened, and every five minutes while a page is
open, which also compares its levels with OSC (`totalmix_remote_check.go`). A check that could not
finish is pending, not good, and so is one that made TotalMix send everything again. Controls keep coming from
OSC. Destination byte 0 of a send is a summary and byte 2 is output 0. A channel
counts as hidden when OSC has no send of it at all, so the list needs a full mirror.

**Averages are compared with averages.** `addAverages` gives the surround balance an
RMS for every speaker or for none, and the Loudness card counts only frames above
-70 dBFS. LUFS is gated in the page, from the 0.1 s blocks the server sends, because
each card starts its own count.

**Each page gets its own part of the audio frame** (`audioFrame.only`), and each
Loudness card its own count. A review found both shared.

**Several writes go out in `quietOrder`**: close mutes, lower levels, change the rest,
raise levels, open mutes. After a snapshot the mirror does not know the levels, so
`closedFirst` mutes the outputs of the scene meanwhile. Everything that writes a batch
asks `answering()` first: a write to a sleeping host changes the mirror and nothing else.

**A room measurement belongs to the page that started it.** Its id comes with every
request. Another page is refused with 409 until the user takes it over, and a request is
checked before the running session is ended.

**Two units of one model** share a picture, so whatever draws one runs inside
`forRigUnit(id, …)`, and `rigDeviceFor` answers with that unit.

**Pre FX is a second Network Remote session** from 127.0.0.3, because TotalMix keeps the
setting for each session (`tmremote.Point`). It is open only while a page shows it. The
painters run inside `levelsAt`, so a meter never mixes a peak from after the effects with
an RMS from before them. With a long Peak Hold Time only the RMS moves, and only a meter
that needs no moving peak (the mixer on RMS) follows the choice then. Its mark is the peak
TotalMix holds in that session (`preHeld`).

**A held mark is taken from the readings, not from what was drawn** (`topSince`). A
meter looks at the level once a frame, so a short peak was held up to 13 dB low, by how
much depending on the screen. The Dorrough's dot reaches every reading too. Bars keep
their attack. What a mark is held under comes from `holdKey`: a pair apart from its left
side, a sub with its trim apart from the same channel without. The figure for a pair is
the higher of its two marks.

**A loudness measurement has only its own past.** When a cell moves to another device,
`audioPins.choose` starts that bank anew. The true peak of a tenth that a break cuts off
goes out as `tail` with the next run. TotalMix's held peaks count for Dynamics only once
one has risen since the card began (`ownPeak`). A pair needs one device with both sides
(`measuredTogether`), for LUFS and phase alike. The history notes peaks only from the
feed the meters show, and every RMS frame once, as it arrives (`keepRMS`).

**The past comes from the server** (`internal/totalmix/level_history.go`, `level-history.js`): a ring per
channel, tenths of a dB, with a marker for "no reading". A gap stays a gap and is never
drawn as silence. Averages over time or over a pair are means of power, not of dB. After a
restart of the server a page keeps what it had; it drops it only when the clock went back.
A balance watch does not count pauses, since two silent sides are always equal.

**On the scope the area is the average and the line the peaks**, whatever face the
meters have. Its rim follows the highest held peak in steps of 10 dB (`scopeRim`),
outwards at once and inwards after five seconds. A speaker is the sub only if its own
layout says so: the same channel can be SR on one card and the LFE on another.

**What was left out of the analyser:** an oscilloscope and bit statistics. They need raw
samples in the page and say little about levels or a mix.

**A watch is judged on the server** (`internal/watch`), so it works with no page
open. "Loud" is the mean power over its whole time and needs the RMS feed; without it
the watch says so and its sensor is unavailable, never off.

**Spectrum, phase and LUFS are measured from Windows' audio** (`internal/audio`, `audio.js`).
WASAPI has what Windows plays and records. The outputs are not in it, nor in the
ASIO driver's list, whose outputs are the playback channels. The exception is an
output with TotalMix Loopback on, which arrives on the input of the same number and
is listed as the output it is. RMEdiy never switches Loopback: it takes that input
away from everybody else. Things to know:

- A Windows device is matched to channels by the driver's own number in its path.
  The name alone is not enough, because Windows calls the first one "Speakers".
  Another entry with the same number has the real name. The UFX+ and the ADI-2 both
  use number 027, so the device is compared as well.
- An input is not listed until TotalMix has said whether it carries an output.
- A page says over its websocket what it drew in the last second and a half
  (`sayWhatIsShown`). Streams are open only for that, and the `rms` and `audio`
  frames go only to pages that show them.
- An output can be assigned another channel to be measured on (`internal/audio/loopbacks.go`,
  `loopbacks.js`). Two outputs measured on one channel are never a pair: the correlation
  would be +1. Same mixes are only suggested once the hidden channels were compared. The names are swapped only around the measurement: `sources` before
  it, `name` after it. Levels and RMS never go through it, since TotalMix sends the
  output's own. Whatever shows such a measurement says where it was taken.
- Which mono channels are a pair is decided in `phase-links.js`: the user's link, or else the
  names. Both must be on one Windows device (`devices` in the audio status).
- A phase dot (`pairCorrelation`, `drawPhaseDot`) asks for `sides`: the correlation
  without the samples to draw, so a whole wall can have it where the Phase card is
  limited to four. It is off by default, because it keeps an audio stream open.
- A device that plays nothing sends no packets. After 150 ms that is silence.
- Loudness goes out as the last five tenths of a second, with a count and a run. So a
  page that misses a frame loses nothing, sees when it missed more, and never joins
  blocks across a pause or a loss (`newTenths`). Windows says when it lost audio.
- Two Windows devices can carry the same channel. `audioPins` keeps a cell on one until
  that is silent for two seconds and the other plays. Only devices somebody looks at
  are open. `admit` keeps what is being measured when more is asked for than there is
  room for, and the status names what was left out.
- **On a Mac the interface is one device** with all 94 channels in TotalMix's order
  (UFX+ manual, 15.4). Playback comes from a process tap on an output stream, inside a
  private aggregate device that holds nothing else. Its callback runs on macOS' audio
  thread, so it only copies into `ring.h`. A refused permission is silence without an
  error. The texts for it are linked into the program (`Info_darwin.plist`), and the
  tap functions have to stay weakly linked, or RMEdiy would not start before 14.2.
  `mac.yml` compiles and checks this. It has not run on a Mac with an interface.
- The bands are set from both edges. 20 kHz has no room above it and ends early.
- Setup's panels are placed by `nth-of-type`. A new one goes last.

**How the console is laid out**, so new parts match:

- Text is sentence case with no tracking, 11px or more outside the strips.
- A text size is one of the `--fs-` variables in `theme.css`, never a number. Larger
  text (Setup, This browser) changes those, and the strips keep theirs.
  Separators are a middle dot. `::first-letter` capitalises parameter names.
- Panels, fieldsets and cards have a 6px radius, controls 4px.
- A toolbar is one line: a label sits beside its control.
- A strip's columns are fixed (meter, fader, buttons), so the cap cannot reach the
  buttons and the ticks run behind the slot. The scale is printed on the strip and
  the bar passes in front of it and lets the digits show faintly, as in TotalMix.
  Behind both is a slightly darker well, not a black box. An outline that kept the
  digits readable over the bar was tried and rejected. `fitMixerHeight` also sets
  `--strip-w`, so whole strips fill the row.
- 48V, INST and AS head the button column. As a row of their own they left a gap
  on every other strip. A short window drops AS and phase unless they are on.
- `.toolbar--rail` must not wrap: as a column with a minimum height it wrapped
  the search box into a second column, outside the rail, with no error.
