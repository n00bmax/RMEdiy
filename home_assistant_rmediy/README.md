# RMEdiY Home Assistant Integration

Connects Home Assistant to a local RMEdiy server. It is a **local push**
integration: it holds RMEdiy's websocket open and only polls once a minute as a
fallback, so a fader moved in TotalMix, on the ADI-2 itself or in the web
console shows up in Home Assistant straight away.

Entities are built from the server's own parameter model at `/api/adi/model`,
so units, ranges and scaling always match the console. Nothing is duplicated
here — a fix on the server reaches Home Assistant on the next restart.

## Entities

**RME ADI-2**

| Platform | What |
| --- | --- |
| `number` | every numeric parameter, in real units — volume in dB, EQ gain in dB, band frequency in Hz, Q |
| `select` | every enumerated parameter — source, ref level, filters, clock, sample rate |
| `switch` | every toggle — mute, dim, loudness, EQ enable, auto ref level |
| `select` | **Meter Colour** |
| `switch` | **Meter Colour Sync**, with the detected screen colour and what it mapped to in its attributes |
| `sensor` | **Clock** — sample rate, with the clock source as an attribute |
| `sensor` | **MADI Devices** — RME Premium Line units found over MIDI (disabled by default) |
| `binary_sensor` | **Synced** — whether RMEdiy has a current picture of the device |

**RME TotalMix** (only when `totalmix.enabled` is set)

| Platform | What |
| --- | --- |
| `number` | Level and Pan per channel (Pan disabled by default) |
| `switch` | Mute and Solo per channel |
| `number` | Main Out Level |
| `sensor` | Level Meter per channel in dBFS (disabled by default) |
| `sensor` | **OSC Mode** — dialect, host, channel/send counts, mirrored address count, DSP |
| `binary_sensor` | **Online** — whether TotalMix is answering over OSC |
| `binary_sensor` | One for every watch made on the Meters page, on while the channel is silent, or loud on average, or two channels are out of balance. Unavailable when the watch is deleted or cannot be judged |

Channels are whatever RMEdiy discovered, so this works with any RME interface
rather than a fixed model list.

### Which entities are enabled by default

An ADI-2 publishes a few hundred parameters once every EQ band on every channel
is counted. Creating all of them as enabled entities would bury everything
else, so only the monitoring controls (volume, routing, display) start enabled.
Everything else exists and can be enabled from the entity registry, or driven
by the `rmediy.set_parameter` service without enabling anything.

## Services

Addresses and matrices do not belong as entities — a UFX+ submix matrix is tens
of thousands of cells. These are for scripts and automations:

| Service | Purpose |
| --- | --- |
| `rmediy.set_parameter` | any ADI-2 parameter by address and index, in display units |
| `rmediy.set_send` | one submix send: source, destination, dB |
| `rmediy.set_control` | write any OSC address RMEdiy has mirrored from the device |
| `rmediy.send_osc` | raw OSC with explicit arguments |
| `rmediy.scan_madi` | look for Premium Line devices over MIDI, including MIDI over MADI |
| `rmediy.sample_meter_color` | read the screen colour once without changing the device |

```yaml
# Dim the monitors and close a headphone send at night
- action: rmediy.set_parameter
  data: { address: 3, index: 12, value: -30 }   # Line Out volume, dB
- action: rmediy.set_send
  data: { bus: in, source: 0, destination: 52, level: -300 }
```

## Dashboard examples

Paste these with **Edit dashboard › Add card › Manual**. Entity ids come from the
names of your devices. These are for an ADI-2 and a Fireface UFX+, so check yours
under Settings › Devices & services › RMEdiY.

Volume and mute of the ADI-2:

```yaml
type: vertical-stack
cards:
  - type: tile
    entity: number.rme_adi_2_line_out_volume
    features:
      - type: numeric-input
        style: slider
  - type: tile
    entity: switch.rme_adi_2_line_out_mute
```

The mixer, shown only while TotalMix answers, with a button for snapshot 1. A
snapshot changes the whole desk, so the button asks first:

```yaml
type: conditional
conditions:
  - condition: state
    entity: binary_sensor.fireface_ufx_online
    state: "on"
card:
  type: vertical-stack
  cards:
    - type: tile
      entity: number.fireface_ufx_main_out_level
      features:
        - type: numeric-input
          style: slider
    - type: button
      name: Snapshot 1
      icon: mdi:numeric-1-box
      tap_action:
        action: perform-action
        perform_action: rmediy.set_control
        data: { address: /snapshot/load/1, value: 1 }
        confirmation: true
```

Meters belong in a Webpage card, not in entities:

```yaml
type: iframe
url: http://192.168.1.50:3333/?panels=scope,faces&embed=1#dash
aspect_ratio: 75%
```

## Install

Copy this directory to:

```text
<home-assistant-config>/custom_components/rmediy
```

Restart Home Assistant, then add **RMEdiY** from Settings › Devices & services.

## Configure

- **Host** — the machine running RMEdiy
- **Port** — the RMEdiator HTTP port, default `3333`
- **API key** — the same string as `device.server.api_key` in `config.yaml`

Reads work without a key; anything that changes a device needs it. The API key
stays an admin credential whatever `auth.mode` the server uses, because Home
Assistant cannot complete an interactive OIDC login. If the server is in
`forward` or `oidc` mode, give Home Assistant the API key rather than trying to
route it through the proxy.

## RMEdiy side

```yaml
device:
  server:
    ip: "0.0.0.0"   # reachable from the Home Assistant host
    port: 3333
    api_key: "change-me"

totalmix:
  enabled: true
  mode: "global"
  meters: true
```

See the repository's [SETUP.md](../SETUP.md) for the TotalMix FX OSC settings.

## The sleeping host

If the machine running TotalMix sleeps, the mixer stops answering. RMEdiy
notices after `offline_after` seconds, **TotalMix Online** turns off, and every
TotalMix entity reports unavailable — rather than showing a fader position that
is no longer true.

```yaml
automation:
  - alias: Evening monitor level
    triggers:
      - trigger: time
        at: "22:00:00"
    conditions:
      - condition: state
        entity_id: binary_sensor.rme_totalmix_online
        state: "on"
    actions:
      - action: number.set_value
        target:
          entity_id: number.rme_totalmix_main_out_level
        data:
          value: -24
```

To control a sleeping host instead of skipping, send Wake-on-LAN first and wait
for `binary_sensor.rme_totalmix_online` to turn on.

## Meter sensors

Disabled by default on purpose. RMEdiy streams level data up to twenty times a
second; the coordinator throttles Home Assistant updates to once a second, but
the recorder still keeps every one of those. Enable only the few channels worth
logging, and consider excluding them from the recorder.
