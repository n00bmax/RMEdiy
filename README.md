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

[**Download**](https://github.com/n00bmax/RMEdiy/releases) · [Quick start](#quick-start) · [Supported devices](#supported-devices) · [Meters](#meters-and-analysis) · [MCP](#one-mcp-server-for-all-of-it) · [Home Assistant](#home-assistant) · [Setup guide](./SETUP.md)

![The Overview](./docs/img/console-overview.png)

The device rail across the top is every piece of hardware RMEdiy has found: here an ADI-2 Pro
over MIDI, a Fireface UFX+ over OSC, and an ADI-8 QS and ADI-6432 over MIDI inside the MADI stream.

## Notable features

- **One place for all RME gear.** The ADI-2, TotalMix FX and the MADI converters each have a
  remote program of their own. Here they share one console, one API and one state.
- **An MCP server.** An assistant such as Claude can read and control all of it, see
  [below](#one-mcp-server-for-all-of-it).
- **TotalMix in a browser.** All three rows, the matrix, EQ, dynamics, Room EQ, reverb and
  echo, groups, snapshots and Trim, on any computer, tablet or phone.
- **Quick mix.** The few channels you use most on one card, with the mixer's own faders, meters and
  buttons, in any output's mix. Drag the names to put them in your order.
- **Meters worth looking at.** Digital, VU and Dorrough faces with TotalMix's own RMS, balance
  and phase on pairs, and a surround scope. The graphics card draws them, so even a large wall of meters stays smooth.
- **An analyser.** Spectrum, a detailed spectrum with cursors and named tones, a fine spectrogram, phase, LUFS and true peak on Windows, and the
  last 30 minutes of every channel.
- **Room correction with REW.** Measure, work out the filters and write them to TotalMix's
  Room EQ.
- **A studio report.** Units, clocks, speakers, channels in use and highest levels on a page to print or save as PDF.
- **Scenes, speaker sets and undo.** Save the whole desk, switch between sets of speakers, and
  take back what you changed.
- **Dashboards.** As many as you like, laid out by dragging, and embeddable elsewhere.
- **Home Assistant.** An integration with live updates, plus watches for a channel that went
  silent or is loud for too long.
- **Lighting both ways.** The ADI-2's meters follow SignalRGB or your screen, and with our effect
  the PC's lights follow the levels of your interface.
- **Help on everything.** Point at a control and read what it does, with a link to the
  paragraph in RME's manual.
- **A terminal view.** `rmediy tui` has meters, the mixer, speaker sets, an analyser, dashboards and the ADI-2, also over SSH.

## One MCP server for all of it

RMEdiy is an [MCP](https://modelcontextprotocol.io) server, and so a bridge between an AI
assistant and three kinds of RME hardware that know nothing of each other:

| Hardware | Reached over | What an assistant can do |
| --- | --- | --- |
| ADI-2 | MIDI SysEx | read and change every setting |
| Any interface with TotalMix FX | OSC | levels, mutes, routing, EQ, groups, snapshots, scenes, submix copies |
| Converters and preamps | MIDI, also inside the MADI stream, or the network | read settings and lock state, and levels where the unit sends them |

```sh
claude mcp add --transport http rmediy http://127.0.0.1:3333/mcp
```

Then ask in your own words, with the names your channels have in TotalMix:

| For | You could say | Tools it uses |
| --- | --- | --- |
| **Levels** | "Set Main to -20 dB." · "Turn Phones 1 down by 3 dB." · "Make Spotify 2 dB quieter in every mix." | `set_level`, `trim` |
| **Routing** | "Send Mic 9 to Phones 1 at -12 dB." · "Take Spotify out of the Phones 2 mix." · "What is routed into Main?" | `set_level`, `list_sends` |
| **Submixes** | "Give Phones 2 the same mix as Main." · "Pan the guitar a little to the left in Phones 1." · "Solo the vocals in Main." | `copy_submix`, `set_pan`, `set_solo` |
| **Mutes and groups** | "What is muted right now?" · "Mute group 1." · "Mute every output, and bring them back after the call." | `get_status`, `set_group`, `mute_all` |
| **EQ and inputs** | "Turn on the low cut at 80 Hz on Mic 9." · "Cut 3 dB at 250 Hz on Main." | `find_controls`, `set_controls` |
| **Speakers and scenes** | "Switch to the nearfields and dim them." · "Save this as Evening." · "Go back to the Evening scene." | `speaker_sets`, `save_scene`, `scenes` |
| **ADI-2** | "Turn the line output down by 3 dB." · "Show me the filter choices and pick the slow one." | `adi_settings`, `set_adi` |
| **Converters** | "Which converter has lost its lock?" · "What is the ADI-8 QS clocked from?" | `converters` |

**It is not limited to TotalMix.** One request can reach all of your units, whichever way each is connected:

| You could say | What it takes |
| --- | --- |
| "Turn everything down by 6 dB: the ADI-2 and the main output." | the ADI-2 over MIDI, and TotalMix over OSC |
| "Is the ADI-8 QS locked? If it is, send its channels to Phones 1." | the converter over MADI, then TotalMix |
| "I hear nothing from the ADI-2. Find out why." | its source, mute and volume, the mixer channel that feeds it, and the converters' clocks |
| "Get ready for a late evening: nearfields, dimmed, Loudness on, and the meters in red." | speaker sets, TotalMix and the ADI-2 |

It can also look things up. The guides, RME's MIDI table for the ADI-2 and the notes on every protocol
are built in, and so is the list of all of RMEdiy's own endpoints, which it can call when no tool fits.

One sentence can need several steps, such as "Give Phones 1 the main mix, but with the vocals
3 dB louder and without the click". A copied mix keeps the old one as a scene, so "put it back" works.

The tools are made from what is connected, so an assistant is only offered what your hardware
has. Anything risky, such as opening a send, a rise of more than 6 dB or 48 V, is not done until it is confirmed.
[SETUP.md](./SETUP.md#mcp) has the details, also for clients that start a program. Keep your
client's own approvals on as well, because an assistant can send that confirmation itself.

## What can I do with it?

| I want to… | Where to start |
| --- | --- |
| **Find out why a speaker is silent** | Select its output in the [mixer](#the-mixer) to see what feeds it. [Trace the signal](./SETUP.md#why-is-there-no-sound) through routing, mutes and levels. |
| **Put meters on a second screen** | Build a [dashboard](#dashboards) with digital, VU or Dorrough meters, a surround scope and the channels you care about. |
| **Switch between headphones and monitors** | Create [speaker sets](./SETUP.md#speaker-sets), copy a submix or recall a [scene](./SETUP.md#scenes) with selected outputs protected. |
| **Compare two EQ settings** | Import filters from REW, Equalizer APO or AutoEq. Preview which filters fit and [back up your ADI-2](./SETUP.md#the-adi-2s-eq-and-backups) before making changes. |
| **Check a converter across the room** | Inspect lock status, front-panel indicators and available socket levels on the [Hardware page](#your-hardware). |
| **Catch intermittent problems** | Review up to 30 minutes of channel history. Set a watch for silence or sustained high levels, even with the browser closed. |
| **Automate the studio** | Use [Home Assistant](#home-assistant), ask an [MCP assistant](#one-mcp-server-for-all-of-it) about the mix or write your own [API client](#api). |

## Quick start

1. [Download a release](https://github.com/n00bmax/RMEdiy/releases) for your platform and run the executable. Choose the standard build unless you want the ADI-2 meter colour to follow a region of your screen.
2. Open [**127.0.0.1:3333**](http://127.0.0.1:3333/) on the same computer. On first launch RMEdiy creates a local `config.yaml`.
3. Connect the gear you have.

| Gear | First connection |
| --- | --- |
| **Fireface, Babyface, Digiface or another TotalMix interface** | Enable [Global OSC in TotalMix FX](./SETUP.md#4-turn-on-totalmix), including **Send Peak Level Data**. In RMEdiy **Setup**, enable TotalMix and match the controller slot's ports. |
| **ADI-2** | Connect over USB and let RMEdiy [discover the MIDI ports](./SETUP.md#finding-the-hardware). You can use the ADI-2 page without TotalMix. |
| **Converter or preamp on MADI or MIDI** | Check the [MIDI-over-MADI connection](./SETUP.md#adding-an-adi-8-qs-to-a-madi-rig), or [select the MIDI port](./SETUP.md#converters-on-a-midi-cable) for a cabled unit. RMEdiy only reads these. |
| **Converter on the network** | Enter its address in **Setup**, under [Converters on the network](./SETUP.md#converters-on-the-network). |

For a tablet or another computer, configure [network access and permissions](./SETUP.md#access-control) first. The starter configuration listens on the local computer.

[Install at login](./SETUP.md#install-it-the-short-way) · [Build from source](#build) · [Troubleshooting](./SETUP.md#troubleshooting)

## The mixer

It is TotalMix's three rows — hardware in, software playback,
hardware out — each scrolling sideways rather than wrapping. A channel can be
narrowed, pinned, coloured or moved, and the Matrix view shows every send at once.

![The mixer in the Classic theme](./docs/img/classic-mixer.png)

Select an output, such as **Phones**, and the input and playback faders show what goes into that
mix. The sources that feed it are lit.

![A submix selected](./docs/img/console-submix.png)

**Trim** works as in TotalMix: press T on a channel, and its fader moves every output
the channel feeds. Those outputs are then marked.

<details>
<summary>The Neon theme, channel processing and the control room</summary>

![The mixer in the Neon theme](./docs/img/console-mixer.png)

EQ over a live curve, low cut, dynamics, auto level and, on an output, the nine-band Room EQ. A
control that TotalMix has not published for a channel is not drawn.

![A channel's EQ, dynamics and Room EQ](./docs/img/console-channel.png)

The control room, monitoring assignments, groups, reverb and echo, and the snapshots.

![The device page](./docs/img/console-device.png)

</details>

## Help on every control

Press **?** or H and point at anything: a card says in plain words what it does, with a
link to the paragraph of RME's manual that explains it. It knows the mixer, the effects, the
control room and every setting of the ADI-2.

![Help on the Trim button, with the outputs it moves marked](./docs/img/console-help.png)

![Help in the mixer, Classic theme](./docs/img/classic-mixer-help.png)

![Help on a setting of the ADI-2](./docs/img/classic-help.png)

## Meters and analysis

**You can see peak and RMS levels on hardware outputs without a DAW or TotalMix Loopback.** The signal source determines what else you can measure.

| Source | What it gives you | What to enable |
| --- | --- | --- |
| TotalMix OSC | Peak levels, peak hold, meter bridge and activity history | [OSC level feedback](./SETUP.md#totalmix-fx) |
| TotalMix Network Remote | TotalMix's own RMS alongside peaks, plus Pre FX and Post FX options | [Network Remote](./SETUP.md#totalmixs-own-rms) on the same computer as RMEdiy, with Global OSC |
| Audio samples | 31-band spectrum, a detailed spectrum with cursors, named tones and overtones, fine spectrogram, phase scope, correlation, LUFS and true peak | [Audio measurement](./SETUP.md#audio-measurement) on a supported Windows or macOS build |

Without Remote RMS, the VU needle and Dorrough average can follow smoothed peaks. Look for the **RMS** label when comparing average levels. In Dorrough settings, choose **Bar and peak dot** to see both readings.

The fine spectrogram displays **48 steps per octave**. It uses longer windows for bass and shorter ones for transients. Hover over a line to read the frequency and musical note.

**Check the measurement point.** What Windows plays is measured through WASAPI, which misses applications playing directly through ASIO. On a UFX+ the hardware inputs can be read through ASIO as well, all of them in one clock. Measuring the final hardware mix requires an existing TotalMix Loopback route or an explicitly selected substitute channel. A substitute can have different gain and EQ. RMEdiy does not enable TotalMix Loopback for you. Linux supports remote meters. The macOS audio path still needs hardware verification.

Digital bars, moving-coil needles and Dorrough meters are there for every channel, and all of them
read in dBFS, so a channel at -12 says -12 on each. A pair on needles is two dials side by side with
its balance and phase. An ADI-8 QS reports a band and not a level, so it keeps its own eight steps.

![VU meters in the Classic theme](./docs/img/classic-meters.png)

![Dorrough meters](./docs/img/console-meters-dorrough.png)

<details>
<summary>The surround scope and its speakers</summary>

![The surround scope](./docs/img/classic-surround.png)

Which output is which speaker is a setting, not a guess.

![The surround patch sheet](./docs/img/console-surround-patch.png)

</details>

## Three themes

Neon, Light, and Classic, with grey panels and meters from green to amber to red.

![The Overview in the Classic theme](./docs/img/classic-overview.png)

## Dashboards

Keep one layout for the whole desk and another for a listening position. For example, put eight surround returns beside the scope, add stereo balance and leave the other channels out. Drag cards to arrange them and use **Copy embed link** for a tablet or Home Assistant.

The Overview takes the same cards. Use **Customise** at its top. Two that are useful there:

- **Quick mix** has the channels you choose, or else your favourites, in the mix of one output. Drag a name to move a channel. A pair shows its stereo balance.
- **Hardware picture** is a live picture of a unit. An ADI-2 sends no levels, so you choose which channel feeds it, and its display then shows that channel's spectrum.

[Build a dashboard](./SETUP.md#dashboards-build-a-page-per-job)

![A dashboard in the Classic theme](./docs/img/classic-dash.png)

<details>
<summary>A dashboard in the Neon theme</summary>

![A dashboard in the Neon theme](./docs/img/console-dash.png)

</details>

## Your hardware

![The Hardware page](./docs/img/console-hardware.png)

**The Hardware page** draws every unit front and back from its own photograph, with
the front-panel lamps and the display driven by what the device reports rather
than by whatever RME's press shot had lit. Show sockets in use marks the sockets
RMEdiy has a reading for; click one to see what comes out of it. [Block diagrams](./SETUP.md#block-diagrams)
shows what is inside each unit, after the drawing in its manual, with its settings and levels on it.

![Block diagrams of an ADI-2 Pro and a Fireface UFX+](./docs/img/console-diagrams.png)

For room correction, [connect Room EQ Wizard](./SETUP.md#correcting-a-speaker-with-rew), measure a
speaker, look at the proposed filters and compare the response after writing them to TotalMix.

<details>
<summary>Every setting of the ADI-2</summary>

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
| 12Mic, 12Mic-D, AVB Tool, M-32 AD/DA Pro and Pro II | MIDI or MIDI over MADI | settings, lock state and levels | no |
| 12Mic, 12Mic-D, AVB Tool, M-32 AD/DA Pro, M-1610 Pro, M-1620 Pro | network | clock, lock, inputs, routing and power supplies, and the settings that are safe to change | no |

Over MIDI the converters are read only. Those marked "no" follow RME's manual for the
unit and have not been tried on the unit itself, so please open an
issue if something reads wrong. The ADI-8 DS Mk III, ADI-192 DD, ADI-4 DD,
OctaMic II, MADI Converter and MADI Router manuals describe no remote protocol,
so RMEdiy cannot see them.

A unit connected with an ordinary MIDI cable needs its port named in
`config.yaml`, see [Setup](SETUP.md#converters-on-a-midi-cable).

## Integrations

### Home Assistant

Use the [local integration](./home_assistant_rmediy/) to adjust volume, mute or solo channels, and trigger an automation when a signal drops out. For live meters, [embed a dashboard](./SETUP.md#meters-in-home-assistant-embed-the-console-do-not-make-them-entities) to keep frequent updates out of the recorder.

### SignalRGB

Make the ADI-2 meter LEDs follow your lighting with the [SignalRGB plugin](./signalrgb/). A dashboard card changes the effect and brightness, and shows SignalRGB's layout with all your devices, where you drag the ADI-2 to the part of the picture it should follow. Our own effect does the reverse: it puts the levels of your interface on every light of the PC. Install both in Setup under Integrations or use the [standalone plugin](https://github.com/n00bmax/rmediy-signalrgb).

![SignalRGB's layout in RMEdiy, with the colours the ADI-2's lights see](./docs/img/console-lighting.png)

### Terminal

Run `rmediy tui` alongside the server or `rmediy tui 192.0.2.10:3333` to view a remote instance. It has pages for the meters (as rows or as a bridge of upright meters), the mixer, your speaker sets (as a list or as they stand in the room), an analyser, your own dashboards and the ADI-2, and opens no second connection to the hardware.

| | |
| --- | --- |
| ![The terminal version: meters](docs/img/terminal-meters.png) | ![The terminal version: mixer](docs/img/terminal-mixer.png) |
| ![The terminal version: analyser](docs/img/terminal-analyser.png) | ![The terminal version: speaker sets](docs/img/terminal-speakers.png) |

## API

Read live state from [WebSocket `/ws`](./SETUP.md#websocket) and send controls through the [REST API](./SETUP.md#rest-api). Start with the read-only status endpoint.

```sh
curl http://127.0.0.1:3333/api/status
```

Open **Setup → API** or request `GET /api/docs` for the complete list. Changes need the key when one is set, as
`X-RMEdiy-Key` or `Authorization: Bearer <key>`; `X-API-Key` is not read. Reading is open unless
`auth.require_auth_for_reads` is on. See [access control](./SETUP.md#access-control) before you open the
server to a network. Running with `auth.mode: open` stays supported.

<details>
<summary>API routes and channel IDs</summary>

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
| GET/POST | `/api/watches` | list level watches or save a watch such as `{"name":"TV","channels":["in/0"],"kind":"silent","db":-60,"seconds":60}` |
| DELETE | `/api/watches/:id` | delete one |
| GET/POST | `/api/scenes` | list scenes or save a scene such as `{"name":"Evening","parts":["outputs","mix"]}` |
| GET | `/api/rew` | whether REW's API can be reached, and its measurements |
| GET | `/api/rew/measurements/:id/:kind` | request a `measured`, `predicted` or `target` curve from REW |
| POST | `/api/rew/measurements/:id/correct` | preview filters with settings such as `{"from":30,"to":300,"boost":3}`. Optional `target` values include `flat` and `rise`, with `rise` (dB per octave) and `rise_below` (Hz). Leaves the mixer unchanged |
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

Channel IDs start at `0` for inputs, `500` for software playback, `1000` for hardware
outputs and `2000` for classic-mode submixes.

**Never poll TotalMix by sending a bare OSC address.** TotalMix treats it as a write of `1.0`. RMEdiy rejects empty argument lists.

</details>

### Go packages

These can be used in other Go programs, without the rest of RMEdiy:

| Package | For |
| --- | --- |
| [`pkg/mcp`](pkg/mcp) | an MCP server of your own, over HTTP or standard input and output. Standard library only |
| [`pkg/osc`](pkg/osc) | OSC messages, and a link to a device that keeps what it reports |
| [`pkg/oscmcp`](pkg/oscmcp) | letting an assistant control any device that speaks OSC, with the safety rules for TotalMix. RMEdiy uses it too |
| [`pkg/converters`](pkg/converters), [`pkg/adi/model`](pkg/adi/model) | what the MIDI messages of RME's converters mean, and the ADI-2 models |
| [`pkg/measure`](pkg/measure) | spectrum, loudness, true peak and phase from samples |
| [`pkg/tmremote`](pkg/tmremote) | TotalMix's Network Remote |

[`cmd/osc-mcp`](cmd/osc-mcp) is `pkg/oscmcp` as a small program, for using an OSC device with an assistant
without RMEdiy. [SETUP.md](./SETUP.md#an-mcp-server-for-another-osc-device) shows how to start it.

## Install and build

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

### Run it yourself

[Download](https://github.com/n00bmax/RMEdiy/releases) the latest release for your
platform — Linux (amd64, arm64), macOS (Apple silicon, Intel) and Windows, each
in both variants (`rmediy-*` and `rmediy-screencapture-*`) — or from the repo
directory:

```sh
go run .
```

To use a running RMEdiy from a terminal, also over SSH, start `rmediy tui` or
`rmediy tui 192.0.2.10:3333`. Its pages are listed in
[SETUP.md](SETUP.md#the-terminal-version).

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

<details>
<summary>config.yaml and TotalMix's OSC settings</summary>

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
  enabled: true
  name: "Fireface"
  mode: "global" # global = TotalMix FX 2.1+, classic = 1.96-2.0
  host: "127.0.0.1"
  port: 7002        # TotalMix "Port incoming"
  listen_port: 9002 # TotalMix "Port outgoing"
  hold_listen_port: 0 # a second remote with Peak Hold on sends here; 0 = off
  rms_port: 7009      # TotalMix's own RMS from its Network Remote; 0 = off
  channel_base: 0
  meters: true
  meter_interval: 20   # ms between meter frames sent to clients
  offline_after: 15    # seconds of silence before the mixer reads offline
  faders_per_bank: 8   # classic mode only
  input_count: 0       # 0 = discover from TotalMix
  playback_count: 0
  output_count: 0
  submix_count: 0
  max_channels: 256
sync:
  interval: 10 # seconds between status messages
  rgb:
    enabled: false
    refreshRate: 500 # milliseconds
```

**TotalMix FX**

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

</details>

## Everything else it does

<details>
<summary>The full list</summary>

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
- **Runs without an ADI-2.** A machine that only has a Fireface still gets the
  mixer, the API and the console.
- **Takes more than one mixer.** Several TotalMix hosts can be configured at
  once; `?device=<id>` picks between them and the unqualified endpoints act on
  the first, so nothing that already worked has to change.
- **Can be locked down.** A shared key for machine clients, optional gating of
  reads, and OIDC against a provider like Authelia if you want real logins.
  Leaving it open is also a supported choice.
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
- **Uses your graphics card.** It draws a whole wall of meters at once. Without one the
  page draws as little as it can, and where that is not enough it draws less sharply. The readings stay the same.
- **Meter settings per browser.** Floor, orientation, columns, peak hold,
  paint rate, smoothing per face and all five ballistics constants, with Fast,
  Standard and Slow presets. Two people watching the same desk can each have it their way.
- **ADI-2 meter colour that follows your lighting.** From a region of the
  screen, or from SignalRGB through a device plugin the console installs for
  you, finding SignalRGB's plugin folder from its own log.
- **Survives a sleeping host.** When TotalMix stops answering, the console and Home
  Assistant say so instead of showing stale faders. The ADI-2's MIDI ports are reopened when the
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

</details>

[SETUP.md](./SETUP.md) is the full setup guide, with a troubleshooting section organised by symptom.
[AGENTS.md](./AGENTS.md) records the design decisions and the protocol research behind them. See also
[what RME users ask for most](./docs/feature-requests.md), and which of it RMEdiy does.

## Credits

RMEdiy is built on other people's work, and on documentation RME and others
published without being obliged to.

<details>
<summary>Protocol research, meter references and libraries</summary>

### Protocol research

RME's
[Global OSC table](https://www.rme-audio.de/downloads/globalosc_protocol_b2.zip)
is the main reference for TotalMix. These additional sources helped interpret
the feedback from a Fireface UFX+.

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
| [gdamore/tcell](https://github.com/gdamore/tcell) (Apache-2.0) | the terminal UI |
| [gorilla/websocket](https://github.com/gorilla/websocket) (BSD-3-Clause) | the state stream |
| [julienschmidt/httprouter](https://github.com/julienschmidt/httprouter) (BSD-3-Clause) | routing |
| [kbinani/screenshot](https://github.com/kbinani/screenshot) (MIT) | screen sampling, in the `screencapture` build only |
| [coreos/go-oidc](https://github.com/coreos/go-oidc) and [golang.org/x/oauth2](https://pkg.go.dev/golang.org/x/oauth2) (Apache-2.0 / BSD-3-Clause) | OIDC |
| [go-yaml/yaml](https://gopkg.in/yaml.v2) (Apache-2.0 / MIT) | `config.yaml` |
| [klog](https://github.com/kubernetes/klog) (Apache-2.0) | the log |

RMEdiy implements the subset of OSC 1.0 used by TotalMix in [`pkg/osc`](./pkg/osc/osc.go).

</details>

[MIT licence](./LICENSE) · Independent project. RME, TotalMix FX, DIGICheck, ADI-2, Fireface and Micstasy are trademarks of RME / Audio AG. RMEdiy is unaffiliated with RME / Audio AG, SignalRGB or Dorrough Electronics.
