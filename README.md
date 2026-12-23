# RMEdiy

Remote control for RME ADI-2 series DACs and for any RME interface that TotalMix FX drives.

The ADI-2 side speaks MIDI SysEx, using RME's own [MIDI table](./static/MIDITable_ADI-2_230930.ods).
The TotalMix side speaks OSC, so a Fireface, Babyface, Digiface or UFX is controlled through
the same server, the same web console and the same Home Assistant integration.

It started as an attempt to emulate the ADI-2 Remote app in a terminal.
__RMEdiator__, aka __RME MIDI mediator__, adds the network layer: a REST API, a
live websocket and a web console. That is what opens the door to Home
Assistant, SignalRGB, MCP clients and anything else you want to automate.

There is also a __Meter Colour Sync__ option, which drives the ADI-2's meter
LEDs from a region of your screen or from SignalRGB's lighting.

Still experimental, but the OSC, meter, discovery and auth paths have all been
exercised end to end against real hardware: an ADI-2 Pro and a Fireface UFX+.

![The RMEdiy console](./docs/img/console-overview.png)

The device rail across the top is every piece of hardware RMEdiy has found: an
ADI-2 Pro over MIDI, a Fireface UFX+ over OSC, and an ADI-6432 reached over
MIDI embedded in the MADI stream.

### More of the console

<details>
<summary>Mixer, submixes, meter faces and the surround scope</summary>

**The mixer is TotalMix's three rows** — hardware in, software playback,
hardware out — each scrolling sideways rather than wrapping, with one shared
scale per row instead of the same ruler printed on every strip.

![The mixer](./docs/img/console-mixer.png)

**Click an output to see what feeds it.** The chosen output is marked in a
different colour from the sources lit behind it, so the submix cannot be
confused with the channels feeding it, and an output the matrix never names as
a destination is not clickable at all. Here the Subwoofer bus is selected and
only the sends that are genuinely open are lit — a fader parked at the bottom
of its travel counts as closed.

![A submix selected](./docs/img/console-submix.png)

**Three meter faces**, each with its own ballistics and all of them driven by
the same settings for floor, 0 VU reference and peak hold. Digital ladders,
true VU with the authentic 300 ms integration, and a Dorrough showing average
and peak together — the gap between the two being the entire point of that
display.

![VU meters](./docs/img/console-meters-vu.png)

![Dorrough meters](./docs/img/console-meters-dorrough.png)

**The surround view** plots the speakers on a scope with the outline
interpolated over angle, so it is star-shaped about the centre by construction
and cannot knot however lopsided the mix is. The LFE carries a band rather
than a full-range mix, so it gets its own display trim.

![The surround scope](./docs/img/console-surround.png)

</details>

## What it does

- **Detects your gear.** The ADI-2 model and its MIDI ports are found from the
  port names, with a SysEx probe as a fallback. No port numbers to guess.
- **Works with any TotalMix device.** Channels are discovered from whatever
  TotalMix reports rather than from a per-model table, so the same build drives
  a UCX II, a UFX+ or a Babyface.
- **Live meters.** Level data streams in over OSC and out to the console and to
  Home Assistant over one websocket, with peak hold and a full meter bridge.
  Three faces — digital, true VU and Dorrough — with the floor, reference,
  peak hold and all five ballistics constants as settings. Note that TotalMix
  updates each channel about 2.5 times a second and that is the ceiling;
  [SETUP.md](./SETUP.md#meter-responsiveness-and-what-to-expect) explains what
  to expect and which settings help.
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
platform, or from the repo directory:

```sh
go run .
```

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
`go.mod` asks for Go 1.26.8; with the default `GOTOOLCHAIN=auto` the Go command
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
  channel_base: 0
  meters: true
  meter_source: "peak" # peak | rms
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
   `7002` incoming / `9002` outgoing, and untick **Submix linked to OSC Controller**.
4. Tick **Send changes**, **Send status** and **Send Level Messages** — the last
   one is what makes the meters move.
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
- **Meters** — a full meter bridge with peak hold, a selectable floor and
  configurable ballistics.
- **Surround** — a polar scope and a per-speaker grid, with layout detection.
- **ADI-2** — every generated parameter, searchable, with live values.
- **EQ** — the ADI-2's bands, with the real frequency and gain scaling.
- **OSC** — send arbitrary OSC or SysEx and watch the feed, with a diagnostics
  ring that tags what RMEdiy made of each inbound address.
- **Device** — the device rail, discovery and per-device state.
- **Setup** — edit `config.yaml`, pick MIDI ports by name, re-run detection.

State arrives over one websocket; control goes back over the REST API.

## API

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
| POST | `/api/totalmix/master/level` | main out level in dB |
| POST | `/api/totalmix/mix/:bus/:source/:destination` | one submix send |
| POST | `/api/totalmix/osc` | raw OSC |
| GET | `/mcp/status`, `/mcp/unified/status` | MCP-compatible status |
| POST | `/mcp/command`, `/mcp/totalmix/command` | MCP-compatible control |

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
- [`mcp/`](./mcp/) — a small MCP-style proxy. The Go server already serves the
  same endpoints, so this is an example rather than a requirement.

[SETUP.md](./SETUP.md) is the full setup guide: TotalMix's OSC tab, the ADI-2,
authentication, Home Assistant, and a troubleshooting section organised by
symptom. [AGENTS.md](./AGENTS.md) records the design decisions, the protocol research
behind them and the development workflow.
