# RMEdiy

Remote control and metering for RME hardware, in one web console: ADI-2 DACs, any interface with
TotalMix FX, and RME's converters and preamps, also those at the far end of a MADI cable.

One program talks to the ADI-2 over MIDI and to TotalMix over OSC, and offers all of it to
browsers, phones, Home Assistant, SignalRGB, AI assistants and your own scripts.

Still experimental. Tested with an ADI-2 Pro, a Fireface UFX+, an ADI-8 QS and an ADI-6432.

[**Download**](https://github.com/n00bmax/RMEdiy/releases) · [Quick start](#quick-start) · [Supported devices](#supported-devices) · [Meters](#meters-and-analysis) · [MCP](#one-mcp-server-for-all-of-it) · [Home Assistant](#home-assistant) · [Setup guide](./SETUP.md)

![The Overview](./docs/img/console-overview.png)

## Features

- **TotalMix in a browser.** All three rows, the matrix, EQ, dynamics, Room EQ, reverb and
  echo, groups, snapshots and Trim. [Quick mix](#dashboards) puts your favourite channels on one card.
- **Meters.** Digital, VU and Dorrough faces with TotalMix's own RMS, balance and phase on
  pairs, and a surround scope.
- **An analyser.** Spectrum, spectrogram, phase, LUFS and true peak, and the last 30 minutes of
  every channel.
- **Room correction.** [REW](./SETUP.md#correcting-a-speaker-with-rew) measures and works out the
  filters, RMEdiy writes them to TotalMix's Room EQ and shows before, target and result on one graph.
- **EQ import and ADI-2 backups.** Filters from REW, Equalizer APO or AutoEq, with a
  [preview of what fits](./SETUP.md#the-adi-2s-eq-and-backups). A backup shows what differs and writes only that.
- **[Scenes](./SETUP.md#scenes), [speaker sets](./SETUP.md#speaker-sets) and undo.** A recall can
  leave chosen outputs alone, and keeps what it replaced.
- **[Why is there no sound?](./SETUP.md#why-is-there-no-sound)** Traces a signal from source to
  output and names the first thing in the way.
- **Watches.** A message, and a sensor in Home Assistant, when a channel goes silent or stays
  too loud. They work with no page open.
- **Dashboards**, to embed in Home Assistant or show on a second screen.
- **An MCP server**, so an assistant such as Claude can read and control all of it.
- **Lighting both ways.** The ADI-2's meters follow SignalRGB or your screen, and the PC's lights
  can follow the levels of your interface.
- **Help on everything**, with a link to the paragraph in RME's manual.
- **A terminal version**, also over SSH.
- **A studio report** to print: units, clocks, speakers, channels in use and highest levels.

## One MCP server for all of it

RMEdiy is an [MCP](https://modelcontextprotocol.io) server for three kinds of RME hardware that
know nothing of each other:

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

One request can reach several units:

| You could say | What it takes |
| --- | --- |
| "Turn everything down by 6 dB: the ADI-2 and the main output." | the ADI-2 over MIDI, and TotalMix over OSC |
| "Is the ADI-8 QS locked? If it is, send its channels to Phones 1." | the converter over MADI, then TotalMix |
| "I hear nothing from the ADI-2. Find out why." | its source, mute and volume, the mixer channel that feeds it, and the converters' clocks |
| "Get ready for a late evening: nearfields, dimmed, Loudness on, and the meters in red." | speaker sets, TotalMix and the ADI-2 |

It can also look things up in the guides and RME's MIDI table, which are built in. A copied mix
keeps the old one as a scene, so "put it back" works.

The tools are made from what is connected, so an assistant is only offered what your hardware
has. Anything risky, such as opening a send, a rise of more than 6 dB or 48 V, is not done until it is confirmed.
[SETUP.md](./SETUP.md#mcp) has the details, also for clients that start a program. Keep your
client's own approvals on as well, because an assistant can send that confirmation itself.

## Quick start

1. [Download a release](https://github.com/n00bmax/RMEdiy/releases) and run it. The `screencapture` build is only needed for an ADI-2 meter colour that follows a region of your screen.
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

TotalMix's three rows. A channel can be narrowed, pinned, coloured or moved, and the Matrix view
shows every send at once.

![The mixer in the Classic theme](./docs/img/classic-mixer.png)

Select an output, and the faders above show what goes into its mix. The sources that feed it are lit.

![A submix selected](./docs/img/console-submix.png)

**Trim** works as in TotalMix: press T on a channel, and its fader moves every output
the channel feeds.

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

Press **?** or H and point at anything in the mixer or at any setting of the ADI-2.

![Help on the Trim button, with the outputs it moves marked](./docs/img/console-help.png)

![Help in the mixer, Classic theme](./docs/img/classic-mixer-help.png)

![Help on a setting of the ADI-2](./docs/img/classic-help.png)

## Meters and analysis

**You can see peak and RMS levels on hardware outputs without a DAW or TotalMix Loopback.** What else can be measured depends on the source.

| Source | What it gives you | What to enable |
| --- | --- | --- |
| TotalMix OSC | Peak levels, peak hold, meter bridge and activity history | [OSC level feedback](./SETUP.md#totalmix-fx) |
| TotalMix Network Remote | TotalMix's own RMS alongside peaks, plus Pre FX and Post FX options | [Network Remote](./SETUP.md#totalmixs-own-rms) on the same computer as RMEdiy, with Global OSC |
| Audio samples | 31-band spectrum, a detailed spectrum with cursors, named tones and overtones, fine spectrogram, phase scope, correlation, LUFS and true peak | [Audio measurement](./SETUP.md#audio-measurement) on a supported Windows or macOS build |

Without Remote RMS, the VU needle and Dorrough average can follow smoothed peaks. Look for the **RMS** label when comparing average levels. In Dorrough settings, choose **Bar and peak dot** to see both readings.

**Check the measurement point.** What Windows plays is measured through WASAPI, which misses applications playing directly through ASIO. On a UFX+ the hardware inputs can be read through ASIO as well, all of them in one clock. Measuring the final hardware mix requires an existing TotalMix Loopback route or an explicitly selected substitute channel. A substitute can have different gain and EQ. RMEdiy does not enable TotalMix Loopback for you. Linux supports remote meters. The macOS audio path still needs hardware verification.

Every face reads in dBFS. An ADI-8 QS reports a band and not a level, so it keeps its own eight steps.

![VU meters in the Classic theme](./docs/img/classic-meters.png)

![Dorrough meters](./docs/img/console-meters-dorrough.png)

<details>
<summary>The surround scope and its speakers</summary>

![The surround scope](./docs/img/classic-surround.png)

Which output is which speaker:

![The surround patch sheet](./docs/img/console-surround-patch.png)

</details>

## Three themes

Neon, Light, and Classic, with grey panels and meters from green to amber to red.

![The Overview in the Classic theme](./docs/img/classic-overview.png)

## Dashboards

One page for each job, such as eight surround returns beside the scope. Cards are arranged by
dragging, and **Copy embed link** opens a page on a tablet or in Home Assistant. The Overview takes
the same cards. Two examples:

- **Quick mix** has the channels you choose, or else your favourites, in the mix of one output.
- **Hardware picture** is a live picture of a unit. An ADI-2 sends no levels, so you choose which channel feeds it, and its display then shows that channel's spectrum.

[Build a dashboard](./SETUP.md#dashboards-build-a-page-per-job)

![A dashboard for analysing what plays, in the Classic theme](./docs/img/classic-dash.png)

<details>
<summary>A dashboard for a home theatre, in the Neon theme</summary>

![A dashboard for a home theatre, in the Neon theme](./docs/img/console-dash.png)

</details>

## Your hardware

![The Hardware page](./docs/img/console-hardware.png)

Every unit front and back, with the lamps and displays as the unit reports them. The marked sockets
are those RMEdiy has a reading for; click one to see it. [Block diagrams](./SETUP.md#block-diagrams)
show what is inside, after the drawing in the unit's manual, with its settings and levels.

![Block diagrams of an ADI-2 Pro and a Fireface UFX+](./docs/img/console-diagrams.png)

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

## Integrations

### Home Assistant

Use the [local integration](./home_assistant_rmediy/) to adjust volume, mute or solo channels, and trigger an automation when a signal drops out. For live meters, [embed a dashboard](./SETUP.md#meters-in-home-assistant-embed-the-console-do-not-make-them-entities) to keep frequent updates out of the recorder.

### SignalRGB

Make the ADI-2 meter LEDs follow your lighting with the [SignalRGB plugin](./signalrgb/). On SignalRGB's layout in RMEdiy, drag the ADI-2 to the part of the picture it should follow. Our own effect does the reverse and puts the levels of your interface on the PC's lights. Install both in Setup under Integrations or use the [standalone plugin](https://github.com/n00bmax/rmediy-signalrgb).

![SignalRGB's layout in RMEdiy, with a colour for each kind of device](./docs/img/console-lighting.png)

### Terminal

`rmediy tui` shows a running RMEdiy, also one on another computer: `rmediy tui 192.0.2.10:3333`.
[All pages and keys](./SETUP.md#the-terminal-version)

| | |
| --- | --- |
| ![The terminal version: meters](docs/img/terminal-meters.png) | ![The terminal version: mixer](docs/img/terminal-mixer.png) |
| ![The terminal version: analyser](docs/img/terminal-analyser.png) | ![The terminal version: speaker sets](docs/img/terminal-speakers.png) |

## API

Read live state from [WebSocket `/ws`](./SETUP.md#websocket) and send controls through the [REST API](./SETUP.md#rest-api). Start with the read-only status endpoint.

```sh
curl http://127.0.0.1:3333/api/status
```

**Setup → API** in the console and `GET /api/docs` list every endpoint. Changes need the key when one is set, as
`X-RMEdiy-Key` or `Authorization: Bearer <key>`. Read [access control](./SETUP.md#access-control) before you open the
server to a network.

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

The installer starts RMEdiy when you log in. Run it again to update; it leaves your `config.yaml` alone.

```powershell
# Windows
powershell -ExecutionPolicy Bypass -File tools/install.ps1
```

```sh
# macOS (launchd) and Linux (systemd)
./tools/install.sh
```

[SETUP.md](./SETUP.md#options) has the options, also for starting before anyone logs in. For a
server or a Raspberry Pi, `-headless` leaves out the terminal version.

### Build

```sh
make build         # native
make build-capture # native, plus screen-region colour sampling
make build-win     # windows
make release       # both variants for this platform, into dist/
```

Windows Defender flags the build with screen capture, which is why there are
[two](./SETUP.md#two-builds-and-which-one-you-want).

The MIDI driver needs CGO, so `CGO_ENABLED=1` and a C toolchain. `go.mod` asks for Go 1.26.12, which a
recent Go fetches by itself.

## Config

The console's Setup page writes `config.yaml`, and the first start creates one that detects the
hardware. The settings are explained in [`config-example.yaml`](./config-example.yaml). TotalMix needs
[its OSC settings](./SETUP.md#totalmix-fx) once.

## Good to know

- **Any TotalMix interface works.** Channels come from what TotalMix reports, not from a table of models.
- **Several TotalMix hosts** can be [configured at once](./SETUP.md#several-totalmix-hosts).
- **Converters are found by themselves**, at the start and every five minutes.
- **A sleeping computer is shown as offline**, in the console and in Home Assistant, instead of old
  levels. The MIDI ports are opened again when it wakes.
- **Access** can be open, by key, or by login through a provider such as Authelia, for changes only or for reading too.
- **Meter settings are kept per browser**, so two people can each have their own.
- **When meters look frozen**, it is nearly always [one of two TotalMix settings](./SETUP.md#two-totalmix-settings-decide-how-the-meters-feel).

[SETUP.md](./SETUP.md) is the full guide, with [troubleshooting](./SETUP.md#troubleshooting) by symptom.
[AGENTS.md](./AGENTS.md) records the design and the protocol research. See also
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
