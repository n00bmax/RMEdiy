# RMEdiy

Remote control and metering for RME hardware: ADI-2 series DACs, any interface
TotalMix FX drives, and RME's converters and preamps on MADI or MIDI. One server, one web console, one Home Assistant integration.

The ADI-2 side speaks MIDI SysEx, using RME's own [MIDI table](./static/MIDITable_ADI-2_261030.ods).
The TotalMix side speaks OSC, so a Fireface, Babyface, Digiface or UFX is controlled through
the same server. MADI converters are reached over the MIDI that RME carries
inside the MADI stream itself, so a unit at the far end of a fibre shows up
with no extra cable.

It started as an attempt to emulate the ADI-2 Remote app in a terminal.
__RMEdiator__, aka __RME MIDI mediator__, adds the network layer: a REST API, a
live websocket and a web console. That is what opens the door to Home
Assistant, SignalRGB, MCP clients and anything else you want to automate.

There is also a __Meter Colour Sync__ option, which drives the ADI-2's meter
LEDs from a region of your screen or from SignalRGB's lighting.

Still experimental, but the OSC, meter, discovery and auth paths have all been
exercised end to end against real hardware: an ADI-2 Pro and a Fireface UFX+.

### Notable features

- **One place for all RME gear.** The ADI-2, TotalMix FX and the MADI converters each have a
  remote program of their own. Here they share one console, one API and one state.
- **An MCP server.** An assistant such as Claude can read and control all of it, see
  [below](#one-mcp-server-for-all-of-it).
- **TotalMix in a browser.** All three rows, the matrix, EQ, dynamics, Room EQ, reverb and
  echo, groups, snapshots and Trim, on any computer, tablet or phone.
- **Meters worth looking at.** Digital, VU and Dorrough faces with TotalMix's own RMS, balance
  and phase on pairs, and a surround scope.
- **An analyser.** Spectrum, a fine spectrogram, phase, LUFS and true peak on Windows, and the
  last 30 minutes of every channel.
- **Room correction with REW.** Measure, work out the filters and write them to TotalMix's
  Room EQ.
- **Scenes, speaker sets and undo.** Save the whole desk, switch between sets of speakers, and
  take back what you changed.
- **Dashboards.** As many as you like, laid out by dragging, and embeddable elsewhere.
- **Home Assistant.** An integration with live updates, plus watches for a channel that went
  silent or is loud for too long.
- **Meter colour from your lighting.** The ADI-2's meters follow SignalRGB or your screen.
- **Help on everything.** Point at a control and read what it does, with a link to the
  paragraph in RME's manual.
- **A terminal view.** `rmediy tui` shows meters and an analyser, also over SSH.

### One MCP server for all of it

RMEdiy is an [MCP](https://modelcontextprotocol.io) server, and so a bridge between an AI
assistant and three kinds of RME hardware that know nothing of each other:

| Hardware | Reached over | What an assistant can do |
| --- | --- | --- |
| ADI-2 | MIDI SysEx | read and change every setting |
| Any interface with TotalMix FX | OSC | levels, mutes, routing, EQ, groups, snapshots, scenes, submix copies |
| MADI converters | MIDI inside the MADI stream | read settings and lock state, and levels where the unit sends them |

```sh
claude mcp add --transport http rmediy http://127.0.0.1:3333/mcp
```

Then ask, for example: "Turn the ADI-2 down by 3 dB", "Which converter has lost its lock?" or
"Copy the main mix to the headphones, and undo it if I don't like it."

The tools are made from what is connected, so an assistant is only offered what your hardware
has. Anything risky, such as a large rise in volume or 48 V, is not done until it is confirmed.
[SETUP.md](./SETUP.md#mcp) has the details, also for clients that start a program.

![The Overview](./docs/img/console-overview.png)

The device rail across the top is every piece of hardware RMEdiy has found: an
ADI-2 Pro over MIDI, a Fireface UFX+ over OSC, and an ADI-8 QS and ADI-6432
reached over MIDI embedded in the MADI stream.

### The mixer

It is TotalMix's three rows — hardware in, software playback,
hardware out — each scrolling sideways rather than wrapping. A channel can be
narrowed, pinned, coloured or moved, and the Matrix view shows every send at once.

![The mixer in the Classic theme](./docs/img/classic-mixer.png)

**Trim** works as in TotalMix: press T on a channel, and its fader moves every output
the channel feeds. Those outputs are then marked.

### Help on every control

Press **?** or H and point at anything: a card says in plain words what it does, with a
link to the paragraph of RME's manual that explains it. It knows the mixer, the effects, the
control room and every setting of the ADI-2.

![Help on the Trim button, with the outputs it moves marked](./docs/img/console-help.png)

![Help in the mixer, Classic theme](./docs/img/classic-mixer-help.png)

![Help on a setting of the ADI-2](./docs/img/classic-help.png)

### Meters

Three faces for every channel: digital bars, moving-coil needles and a Dorrough with its
bar and peak dot. A pair on needles is two dials side by side, with the balance between
its sides. All of them read in dBFS, so a channel at -12 says -12 on each face.

TotalMix sends only peaks over OSC. With its Network Remote port entered in Setup,
RMEdiy also reads TotalMix's own RMS, and the bar and the needles show that. Without it
they show a smoothed peak and no RMS figure is printed.

An ADI-8 QS reports a band and not a level, so its channels keep the unit's eight steps on
every face.

![VU meters in the Classic theme](./docs/img/classic-meters.png)

![Dorrough meters](./docs/img/console-meters-dorrough.png)

### Three themes

Neon, Light, and Classic, with grey panels and meters from green to amber to red.

![The Overview in the Classic theme](./docs/img/classic-overview.png)

![A dashboard in the Classic theme](./docs/img/classic-dash.png)

### Your hardware

![The Hardware page](./docs/img/console-hardware.png)

**The Hardware page** draws every unit front and back from its own photograph, with
the front-panel lamps and the display driven by what the device reports rather
than by whatever RME's press shot had lit. Show sockets in use marks the sockets
RMEdiy has a reading for; click one to see what comes out of it.

### More of the console

<details>
<summary>Submixes, channels, the surround scope, dashboards and the ADI-2</summary>

![The mixer in the Neon theme](./docs/img/console-mixer.png)

**Click an output to see what feeds it.** The chosen output is marked in a
different colour from the sources lit behind it, so the submix cannot be
confused with the channels feeding it, and an output the matrix never names as
a destination is not clickable at all. Here the Subwoofer bus is selected and
only the sends that are genuinely open are lit — a fader parked at the bottom
of its travel counts as closed.

![A submix selected](./docs/img/console-submix.png)

**The surround view** plots the speakers on a scope with the outline
interpolated over angle, so it is star-shaped about the centre by construction
and cannot knot however lopsided the mix is. The LFE carries a band rather
than a full-range mix, so it gets its own display trim.

![The surround scope](./docs/img/classic-surround.png)

Which output is which speaker is a setting, not a guess. The defaults suit
a conventional bed, and the patch sheet reassigns any of them.

![The surround patch sheet](./docs/img/console-surround-patch.png)

**Every channel's processing**, from the buttons beside its fader: three EQ
bands over a live curve, a low cut, a compressor and expander, auto level,
and on an output the nine-band room EQ. Nothing is hard-coded - a control
TotalMix has not published for that channel is not drawn, so a playback
channel shows the handful it really has instead of a page of disabled boxes.

![A channel's EQ, dynamics and room EQ](./docs/img/console-channel.png)

**Dashboards you lay out yourself.** Keep as many as you want, each built
from meter walls, the surround scope, EQ curves and the rest. A meter wall is
told which channels to show and in what order, so a page can watch one AV
receiver's eight surround returns and nothing else. Copy embed link puts the
whole dashboard in a URL with the chrome dropped, which is a Home Assistant
Webpage card showing the real meters at 60 fps rather than entity states
crawling through the recorder.

![The dash](./docs/img/console-dash.png)

**The mixer's own controls**, per device: the control room with dim, mono,
speaker B and talkback, the monitoring assignments, the fader, mute and solo
groups, the reverb and echo, and the eight snapshots.

![The device page](./docs/img/console-device.png)

**Every ADI-2 parameter**, generated from the device's own model rather than
a bundled copy, with the real display scaling - so a volume reads -14.5 dB
and not -145.

![The ADI-2 page](./docs/img/console-adi.png)

</details>

## Supported devices

| | How | What you get | Tested on hardware |
| --- | --- | --- | --- |
| ADI-2 Pro, all versions | MIDI | everything in RME's table | yes |
| ADI-2 DAC, ADI-2/4 Pro SE | MIDI | everything in RME's table | no |
| Any interface with TotalMix FX 2.1 or later | Global OSC | the whole mixer | Fireface UFX+ |
| TotalMix FX 1.96 to 2.0 | classic OSC | the bank in view | no |
| ADI-6432, ADI-8 QS | MIDI over MADI | settings, lock state, levels on the QS | yes |
| ADI-642, ADI-648, DMC-842, Micstasy, OctaMic XTC, M-32 and M-16 AD/DA | MIDI or MIDI over MADI | settings and lock state; levels except on the ADI-642 and 648 | no |

The converters are read only. Those marked "no" follow the MIDI chapter of each
unit's manual and have not been tried on the unit itself, so please open an
issue if something reads wrong. The ADI-8 DS Mk III, ADI-192 DD, ADI-4 DD,
OctaMic II, MADI Converter and MADI Router manuals describe no remote protocol,
so RMEdiy cannot see them.

A unit connected with an ordinary MIDI cable needs its port named in
`config.yaml`, see [Setup](SETUP.md#converters-on-a-midi-cable).

## What it does

- **Detects your gear.** The ADI-2 model and its MIDI ports are found from the
  port names, with a SysEx probe as a fallback. No port numbers to guess.
- **Works with any TotalMix device.** Channels are discovered from whatever
  TotalMix reports rather than from a per-model table, so the same build drives
  a UCX II, a UFX+ or a Babyface.
- **Live meters.** Level data streams in over OSC and out to the console and to
  Home Assistant over one websocket, with peak hold and a full meter bridge.
  Three faces — digital, true VU and Dorrough — with the floor, reference,
  peak hold and all five ballistics constants as settings. A UFX+ sends about
  20 updates a second per channel once TotalMix's Peak Hold and bandwidth
  limiter are both off — either one left on caps it near 3 Hz, which is what
  makes meters look frozen;
  [SETUP.md](./SETUP.md#meter-responsiveness-and-what-to-expect) has the
  measurements and the two settings.
- **Scenes and submix copy.** Save every output's level, mute, EQ, Room EQ,
  dynamics and delay, with or without the whole send matrix, and recall it
  later. Recall writes only what differs and saves the state it replaced first.
  One output's mix can also be copied onto another, with undo.
- **Imports EQ filters.** Paste or open filter settings from REW, Equalizer APO
  or AutoEq and write them to an output's Room EQ or an ADI-2 EQ. It shows what
  fits and what does not before writing, and can undo it.
- **Corrects a speaker with REW.** Room EQ Wizard measures, works out filters
  within the limits of TotalMix's Room EQ, and RMEdiy writes them to that output. The Room correction page shows
  REW's status, what would spoil a sweep, and the response before and after.
  Measure again and it shows before, target, prediction and result on one graph.
- **Backs up an ADI-2.** Save every setting on the server or to a file, and later see what differs
  and write only that back. Volume, mute and dim are left alone unless you ask.
- **Notices a sleeping host.** When TotalMix stops answering, the console and
  Home Assistant say so instead of showing stale faders.
- **Runs without an ADI-2.** A machine that only has a Fireface still gets the
  mixer, the API and the console.
- **Takes more than one mixer.** Several TotalMix hosts can be configured at
  once; `?device=<id>` picks between them and the unqualified endpoints act on
  the first, so nothing that already worked has to change.
- **Can be locked down.** A shared key for machine clients, optional gating of
  reads, and OIDC against a provider like Authelia if you want real logins.
  Leaving it open is also a supported choice.

## Additional features

The things that are easy to miss, because each one lives on its own page or
only shows up when you need it.

- **MADI converters with no extra cabling.** RME embed MIDI in the MADI
  stream, so an ADI-6432 or ADI-8 QS on the far end of a fibre answers on one
  of the interface's MIDI ports. RMEdiy finds them at startup, rescans every
  five minutes so a unit powered on later turns up by itself, and keeps a
  known unit on screen while another program has the port, rather than
  reporting it gone.
- **The ADI-8 QS's own meter.** Its levels arrive as eight bands plus limiter
  gain reduction, and they are drawn that way, as the front panel's ladder
  with its limiter lamps, with the band printed as a range ("-12 to -6 dBFS")
  rather than turned into a number the unit never sent.
- **A Hardware page built from the hardware's photographs.** Front and rear panels
  for every unit, with real lamp states, the real display, and the sockets
  RMEdiy can read marked and clickable.
- **Dashboards you can embed.** Any number of named layouts, dragged about on
  a grid, each card with its own meter face and its own list of channels.
  Copy embed link gives a URL that a Home Assistant Webpage card or a spare
  tablet can show full screen at 60 fps.
- **Surround metering that knows its speakers.** A polar scope that cannot
  knot, a per-speaker meter grid, an LFE display trim, and a patch sheet for
  which output is which speaker. On the dash each surround card can have its
  own layout and speakers, so one scope can watch the inputs and another the
  outputs; a speaker you leave unset follows the Surround page.
- **Loudness you can compare.** Average and dynamics of any channel, from TotalMix's
  own RMS, and what a change did to them. On Windows also LUFS, true peak, a spectrum
  with a reference to compare with, a spectrogram, a phase scope and phase dots on the meters, for playback, inputs and outputs with Loopback on.
- **Levels over time.** The last 30 minutes of every channel, as an activity map of the
  whole desk, an analyser for one channel or pair, and the balance between two sides.
- **Watches that need no open page.** A channel that went silent, or one that was
  loud for too long, as a message and as a sensor in Home Assistant.
- **Meter settings per browser.** Floor, orientation, columns, peak hold,
  paint rate, smoothing per face and all five ballistics constants, with Fast,
  Standard and Slow presets. Two people watching the same desk can each have it their way.
- **ADI-2 meter colour that follows your lighting.** From a region of the
  screen, or from SignalRGB through a device plugin the console installs for
  you, finding SignalRGB's plugin folder from its own log.
- **Survives a sleeping host.** TotalMix going quiet is shown as offline
  rather than as stale faders, the ADI-2's MIDI ports are reopened when the
  host wakes, and channel names and the control mirror persist across a
  restart.
- **Self-updating console.** Every frame carries the build it came from, so an
  open page notices a new server and reloads itself instead of running stale
  code.
- **Diagnostics you can read off an endpoint.** An OSC log that tags each
  inbound address with what RMEdiy made of it (`/api/totalmix/osc/log`), and
  per-page paint timings, per-socket frame counts and browser errors reported
  back to the server (`/api/console/stats`, `/api/console/errors`).
- **Runs where you want it.** A logon app on Windows (`tools/install.ps1`), a
  launchd or systemd service elsewhere, or `-headless` on a Linux box or a Pi
  that stays awake. Releases are built on CI for Linux, macOS and Windows.

## Usage

### Install

An installer is provided for each platform. Run it again to update; it leaves
your `config.yaml` alone.

```powershell
# Windows
powershell -ExecutionPolicy Bypass -File tools/install.ps1
```

```sh
# macOS (launchd) and Linux (systemd)
./tools/install.sh
```

It installs the binary, seeds a starter config if there isn't one, and
registers RMEdiy to start when you log in. `-ScreenCapture` / `--screen-capture`
selects the build that can sample a screen region for meter colour; see
[SETUP.md](./SETUP.md) for why that is a separate build, and for `-AtStartup` /
`--system` if you want it running before anyone logs in.

### Run

[Download](https://github.com/n00bmax/RMEdiy/releases) the latest release for your
platform — Linux (amd64, arm64), macOS (Apple silicon, Intel) and Windows, each
in both variants (`rmediy-*` and `rmediy-screencapture-*`) — or from the repo
directory:

```sh
go run .
```

To look at a running RMEdiy from a terminal, also over SSH, use `rmediy tui` or
`rmediy tui 192.0.2.10:3333`. It shows every channel's meters, and a spectrum, loudness,
phase and stereo balance for one channel. It changes nothing.

Add `-headless` to skip the terminal UI and run only the web console and API —
what you want for a service, a Raspberry Pi or a Linux box in a rack:

```sh
go run . -headless
```

### Build

```sh
make build         # native
make build-capture # native, plus screen-region colour sampling
make build-win     # windows
make release       # both variants for this platform, into dist/
```

There are two builds because the screen-capture library makes Windows Defender
flag the binary as `Trojan:Win32/Bearfoos.A!ml`. Capturing the screen, opening
network listeners and driving MIDI devices is an infostealer's shape to a
behavioural model, so the default build leaves screen capture out and nothing
links it. You only need the capture build if you want `sync.rgb.source: screen`,
which samples a region of your desktop for the meter colour. The SignalRGB and
manual colour sources work in both.

#### _This requires CGO_

The MIDI driver is `rtmidi`, so `CGO_ENABLED=1` and a C toolchain are needed.
`go.mod` asks for Go 1.26.12; with the default `GOTOOLCHAIN=auto` the Go command
fetches that toolchain itself, so any reasonably recent Go will build this.

## Config

RMEdiy reads `config.yaml` from its working directory. There isn't one in the
repo, because the console rewrites it when you save and nobody wants their
settings in a diff. Start from [`config-example.yaml`](./config-example.yaml),
or just run RMEdiy: if no config exists it writes a starter one, bound to
loopback, and says where it put it.

The defaults are set up for auto detection. Connect the hardware and start.

```yaml
device:
  # Leave id at 0 and the ports at -1 to detect the device automatically.
  # Pin them if you prefer: 0x71 ADI-2 DAC, 0x72 ADI-2 Pro, 0x73 ADI-2/4 Pro SE.
  id: 0
  midi_port_out: -1
  midi_port_in: -1
  auto: false # true re-detects on every start
  server:
    ip: "127.0.0.1"
    port: 3333
    disabled: false
    api_key: "" # required for write/control endpoints
totalmix:
  enabled: false
  name: "Fireface"
  mode: "global" # global = TotalMix FX 2.1+, classic = 1.96-2.0
  host: "127.0.0.1"
  port: 7002        # TotalMix "Port incoming"
  listen_port: 9002 # TotalMix "Port outgoing"
  hold_listen_port: 0 # a second remote with Peak Hold on sends here; 0 = off
  rms_port: 0         # TotalMix's own RMS from its Network Remote, usually 7009; 0 = off
  channel_base: 0
  meters: true
  meter_interval: 50   # ms between meter frames sent to clients
  offline_after: 15    # seconds of silence before the mixer reads offline
  faders_per_bank: 8   # classic mode only
  input_count: 0       # 0 = discover from TotalMix
  playback_count: 0
  output_count: 0
  submix_count: 0
  max_channels: 96
sync:
  interval: 10 # seconds between status messages
  rgb:
    enabled: false
    refreshRate: 500 # milliseconds
```

### TotalMix FX

In TotalMix FX, Options › Settings › OSC:

1. Pick a Remote Controller slot and tick **In Use**.
2. Set **Remote Controller Address** to the machine running RMEdiy.
3. **Global OSC** (TotalMix FX 2.1+, recommended): set Mode to Global OSC, ports
   `7002` incoming / `9002` outgoing (Remote Controller 2; 1 has `7001`/`9001`), and untick **Submix linked to OSC Controller**.
4. Tick **Send changes**, **Send all data on start**, **Send status cyclic** and
   **Send Peak Level Data** — the last one is what makes the meters move. Leave
   **Peak Hold** and the bandwidth limit off.
5. Enable **OSC Control** in the Options menu.

For TotalMix FX 1.96–2.0, set `mode: classic`, use ports `7001`/`9001`, tick
**Submix linked to OSC Controller**, and make `faders_per_bank` match
**Number of faders per bank**.

Global OSC is worth the upgrade: it addresses every channel directly
(`/input/3/mute`) and meters every channel, where the classic layout has to page
through banks and only meters the visible one.

## Web console

`http://127.0.0.1:3333/`

- **Overview** — ADI-2, TotalMix, meter and server state, main out fader, meter
  colours, and a signal panel with digital, VU and Dorrough meter faces.
- **Mixer** — TotalMix's three rows: hardware in, software playback, hardware
  out. Click an output to pick its submix and the rows above show what feeds it.
  The buttons beside a fader open that channel's EQ, low cut, dynamics, auto
  level and - on an output - its nine-band room EQ.
- **Meters** — a full meter bridge with peak hold, a selectable floor and
  configurable ballistics.
- **Surround** — a polar scope and a per-speaker grid, with layout detection.
- **ADI-2** — what the unit is doing (clock, digital inputs, each output), then
  every generated parameter with live values.
- **Room correction** — a speaker measured with REW, and filters for TotalMix's Room EQ.
- **EQ** — the ADI-2's bands, with the real frequency and gain scaling, and
  filter import.
- **OSC** — send arbitrary OSC or SysEx and watch the feed, with a diagnostics
  ring that tags what RMEdiy made of each inbound address.
- **Dashboards** — a layout editor, and as many named dashboards as you want. Add
  meter walls, the surround scope, the surround faces, an EQ curve, the ADI-2
  status or a note; set each card's width; and tell a meter wall *which*
  channels to show and in what order, from a tick list of everything the device
  reports. So a dashboard can watch one AV receiver's eight surround returns
  with the scope beside them and nothing else. Copy link carries the whole
  dashboard; the embed form drops the header and tabs, which is what a Home
  Assistant Webpage card points at — the real meters at 60 fps instead of
  entity states.
- **Device** — the device rail, discovery and per-device state: control room,
  monitoring assignments, groups, reverb and echo, and snapshots.
- **Hardware** — every unit front and back, with real lamp and display state, the
  sockets RMEdiy has readings for, and server throughput.
- **Setup** — edit `config.yaml`, pick MIDI ports by name, re-run detection.

State arrives over one websocket; control goes back over the REST API.

## API

The Setup page has the full list under **API**, and `GET /api/docs` returns it.

Anything that changes the device needs `device.server.api_key`, sent as an
`X-RMEdiy-Key: <key>` header or `Authorization: Bearer <key>`. Note that
`X-API-Key` is *not* read, and sending it fails as though you'd sent nothing.

Reads are open by default, including `/ws`. Set `auth.require_auth_for_reads`
to close them, and keep `127.0.0.1` and `::1` in `auth.trusted_networks` so the
machine itself still works without a login. There is also OIDC, for putting a
real identity provider in front of the console; see [SETUP.md](./SETUP.md).
Running with `auth.mode: open` stays supported, and will not be taken away.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/ws` | live status, channels, ADI parameters and meter frames |
| GET | `/api/status` | combined ADI-2, TotalMix and server status |
| GET/PUT | `/api/config` | view or save `config.yaml` |
| GET | `/api/midi/ports` | MIDI ports with names, plus the last detection result |
| POST | `/api/adi/discover` | re-run ADI-2 detection |
| GET | `/api/adi/status` | current ADI-2 parameter values |
| GET | `/api/adi/parameters` | generated parameter metadata |
| POST | `/api/adi/set` | `{"channel":9,"param":12,"value":-100}` |
| GET | `/api/totalmix/status` | mode, ports, online state, device name |
| GET | `/api/totalmix/channels` | discovered channels with level, pan, mute, solo |
| GET | `/api/totalmix/meters` | latest level values, keyed `bus/index` |
| POST | `/api/totalmix/channel/:id/:action` | `level`, `pan`, `mute`, `solo` |
| POST | `/api/totalmix/control` | any mirrored OSC address, including sends |
| POST | `/api/totalmix/controls` | several mirrored addresses in one request, `{"writes":[{"address":"...","value":0}]}` |
| GET | `/api/totalmix/hidden` | open sends of channels that TotalMix does not show over OSC |
| GET | `/api/levels/history?seconds=300` | the last seconds of every channel, peak and average, one value a second |
| GET/POST | `/api/watches` | list the level watches, or save one: `{"name":"TV","channels":["in/0"],"kind":"silent","db":-60,"seconds":60}` |
| DELETE | `/api/watches/:id` | delete one |
| GET/POST | `/api/scenes` | list scenes, or save one: `{"name":"Evening","parts":["outputs","mix"]}` |
| GET | `/api/rew` | whether REW's API can be reached, and its measurements |
| GET | `/api/rew/measurements/:id/:kind` | a curve from REW: `measured`, `predicted` or `target` |
| POST | `/api/rew/measurements/:id/correct` | have REW work out filters: `{"from":30,"to":300,"boost":3}`, and optionally `"target"`: `flat`, or `rise` with `rise` (dB per octave) and `rise_below` (Hz). Writes nothing to the desk |
| GET | `/api/rew/audio` | REW's devices, and the calibration files found |
| POST/PUT/DELETE | `/api/rew/session` | route REW to one speaker, keep that, put it back |
| GET | `/api/rew/status` | REW's audio setup, sweep settings and last warning |
| GET | `/api/rew/room` | the response REW's room simulator calculates |
| POST | `/api/scenes/:id/recall` | write a scene back to the desk |
| DELETE | `/api/scenes/:id` | delete a scene |
| POST | `/api/totalmix/master/level` | main out level in dB |
| POST | `/api/totalmix/mix/:bus/:source/:destination` | one submix send |
| POST | `/api/totalmix/osc` | raw OSC |
| POST | `/mcp` | [MCP server](./SETUP.md#mcp) for assistants such as Claude |
| GET, POST | `/mcp/status`, `/mcp/command` and others | Older plain JSON endpoints, not MCP |

Channel ids are stable: inputs from `0`, software playback from `500`, hardware
outputs from `1000`, classic-mode submixes from `2000`.

Note that an OSC address sent with no arguments is rejected. TotalMix reads a
bare address as a write of `1.0`, not as a query, so "polling" that way would
slam faders to maximum and unmute channels.

See [SETUP.md](./SETUP.md) for worked examples.

## Integrations

- [`home_assistant_rmediy/`](./home_assistant_rmediy/) — a local-push Home Assistant
  integration: ADI-2 parameter entities, TotalMix faders, pans, mutes, solos,
  meter sensors and connectivity sensors.
- [`signalrgb/`](./signalrgb/) — a SignalRGB device plugin that makes an ADI-2's
  meter LEDs follow your lighting. Install it from the console in one click, or
  from its [standalone repo](https://github.com/n00bmax/rmediy-signalrgb),
  which `tools/export-signalrgb.sh` generates from this one.

[SETUP.md](./SETUP.md) is the full setup guide: TotalMix's OSC tab, the ADI-2,
authentication, Home Assistant, and a troubleshooting section organised by
symptom. [AGENTS.md](./AGENTS.md) records the design decisions, the protocol research
behind them and the development workflow.

See also [what RME users ask for most](./docs/feature-requests.md), and which of
it RMEdiy does.

## Credits

RMEdiy is built on other people's work, and on documentation RME and others
published without being obliged to.

### Protocol research

RME's
[Global OSC table](https://www.rme-audio.de/downloads/globalosc_protocol_b2.zip)
is the main reference for TotalMix. The rest came from these, and was confirmed
against a Fireface UFX+:

- [RME's own forum](https://forum.rme-audio.de/), in particular the
  [TotalMix FX OSC thread](https://www.forum.rme-audio.de/viewtopic.php?id=18177)
  for the classic address syntax and the navigation model, and
  [TotalMix OSC levels](https://forum.rme-audio.de/viewtopic.php?id=30695) for
  the meter addresses. RME staff answer questions there directly, which is where
  several of the awkward details came from.
- [bitfocus/companion-module-rme-totalmix](https://github.com/bitfocus/companion-module-rme-totalmix)
  — the clearest account anywhere of Global OSC versus classic mode, and of
  which ports belong to which remote-controller slot.
- [shells-dw/streamdeck-totalmix](https://shells-dw.github.io/streamdeck-totalmix/setup.html)
  — the exact OSC tab checkboxes, for both modes, with screenshots.
- [Gig Performer's community](https://community.gigperformer.com/t/rme-totalmix-fx-2-10-global-osc-and-widget-question/28507)
  for the fader range.
- [michaelforney/oscmix](https://github.com/michaelforney/oscmix) — a far larger
  reverse-engineering effort than this one, which talks to the interface
  directly over USB in class-compliant mode. RMEdiy does not use its code, but
  it is the better answer for a headless Linux host and
  [SETUP.md](./SETUP.md) says so.

The ADI-2 side is RME's own `MIDITable_ADI-2_261030.ods`, published by RME and
included in [`static/`](./static/) so the parameter tables can be checked
against it. Where this README or [AGENTS.md](./AGENTS.md) marks something
*inferred*, it has not been confirmed on hardware.

### Reference material for the meters

- The EQ curve uses the biquad formulas from Robert Bristow-Johnson's
  [Audio EQ Cookbook](https://www.w3.org/TR/audio-eq-cookbook/).
- The Dorrough face is modelled on
  Dorrough Electronics' loudness monitors, whose
  simultaneous peak-and-average display is the whole idea; the scale markings
  follow the 40-A.
- The surround scope is modelled on the one in RME's **DigiCheck**, which is
  what made it obvious that connecting the samples in channel order was wrong.
- The SignalRGB plugin is written against
  [SignalRGB's](https://signalrgb.com/) plugin API, documented by WhirlwindFX.

### Libraries

| | |
| --- | --- |
| [gomidi/midi](https://gitlab.com/gomidi/midi) (MIT) | MIDI, and with it the ADI-2 and the MADI converters |
| [RtMidi](https://github.com/thestk/rtmidi) by Gary P. Scavone (MIT) | the C++ layer under that, via `gomidi/rtmididrv` — the reason CGO is required |
| [rivo/tview](https://github.com/rivo/tview) (MIT) and [gdamore/tcell](https://github.com/gdamore/tcell) (Apache-2.0) | the terminal UI |
| [navidys/tvxwidgets](https://github.com/navidys/tvxwidgets) (MIT) | its gauges |
| [gorilla/websocket](https://github.com/gorilla/websocket) (BSD-3-Clause) | the state stream |
| [julienschmidt/httprouter](https://github.com/julienschmidt/httprouter) (BSD-3-Clause) | routing |
| [kbinani/screenshot](https://github.com/kbinani/screenshot) (MIT) | screen sampling, in the `screencapture` build only |
| [lucasb-eyer/go-colorful](https://github.com/lucasb-eyer/go-colorful) (MIT) | the HSV maths behind colour matching |
| [coreos/go-oidc](https://github.com/coreos/go-oidc) and [golang.org/x/oauth2](https://pkg.go.dev/golang.org/x/oauth2) (Apache-2.0 / BSD-3-Clause) | OIDC |
| [go-yaml/yaml](https://gopkg.in/yaml.v2) (Apache-2.0 / MIT) | `config.yaml` |
| [klog](https://github.com/kubernetes/klog) (Apache-2.0) | quietening a dependency's logging |

The OSC codec is written here rather than taken from a library, because
TotalMix uses a small enough subset of OSC 1.0 that a dependency was not worth
it — see [`internal/osc`](./internal/osc/osc.go).

RME, TotalMix FX, DigiCheck, ADI-2, Fireface and Micstasy are trademarks of
RME / Audio AG. This project is not affiliated with or endorsed by them, nor by
SignalRGB or Dorrough Electronics.
