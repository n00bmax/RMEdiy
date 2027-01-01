#!/usr/bin/env bash
# Produce the standalone SignalRGB plugin repo from this one.
#
#   ./tools/export-signalrgb.sh [outdir]      (default: ../rmediy-signalrgb)
#
# The plugin lives here because RMEdiy embeds it for one-click install and
# because tools/signalrgb-smoke.mjs tests it against the server it talks to.
# It is *published* separately because SignalRGB plugins are distributed on
# their own - a user installing lighting support should not clone a Go audio
# server, and SignalRGB's own plugin repo expects a standalone layout.
#
# Generated rather than maintained by hand, so the two copies cannot drift:
# re-run after changing the plugin, and commit the output in the other repo.
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT="${1:-$REPO/../rmediy-signalrgb}"

mkdir -p "$OUT/Plugins" "$OUT/Effects"
cp "$REPO/signalrgb/RMEdiy ADI-2.js"    "$OUT/Plugins/"
cp "$REPO/signalrgb/RMEdiy Meters.html" "$OUT/Effects/"
[ -f "$REPO/LICENSE" ] && cp "$REPO/LICENSE" "$OUT/"

cat > "$OUT/README.md" <<'MD'
# RMEdiy for SignalRGB

Two files that connect SignalRGB with [RMEdiy](https://github.com/n00bmax/RMEdiy):

- **`Plugins/RMEdiy ADI-2.js`** makes the meters of an RME ADI-2 follow your lighting.
- **`Effects/RMEdiy Meters.html`** does the reverse: your PC's lights follow the
  levels of an RME interface with TotalMix FX.

## The plugin

The **device plugin** pushes its canvas colour to RMEdiy, which maps it
to one of the ADI-2's six meter colours and writes it over MIDI. The mapping
lives in RMEdiy rather than here, so the colour table is not duplicated in
JavaScript.

## Requirements

- Windows (SignalRGB is Windows-only)
- RMEdiy 0.8.0 or later, running
- For the plugin: an RME ADI-2 (DAC, Pro, or 2/4 Pro SE) on USB MIDI, and
  `sync.rgb.source: signalrgb` in RMEdiy
- For the effect: an RME interface with TotalMix FX

## Install

**Easiest:** open RMEdiy's console, go to **Setup**, and press **Install** under
Integrations. RMEdiy carries a copy and knows where SignalRGB keeps its files.
Restart SignalRGB once afterwards, because it reads effects only when it starts.

**By hand:** copy `Plugins/` and `Effects/` into your SignalRGB user directory, then restart
SignalRGB and enable the **RMEdiy ADI-2** device. If RMEdiy asks for a login to
read, install the effect from Setup instead: that puts a pass for the levels into
the file.

That directory is a *setting*, so do not assume `Documents\WhirlwindFX` - a
OneDrive-redirected Documents moves it and it can be pointed anywhere. It is
`UserDirectory` under `HKCU\Software\WhirlwindFX\SignalRgb`, and SignalRGB's log under
`%LOCALAPPDATA%\WhirlwindFX\SignalRgb\Logs`, also prints the path it loaded
from:

```
Custom Plugin File Loaded for Path: C:/SRGB/WhirlwindFX/Plugins/....js
```

A plugin in the wrong folder is ignored in silence - no error, the device
simply never appears.

## Settings

On the device in SignalRGB:

| | |
| --- | --- |
| RMEdiy API key | only if RMEdiy requires one; sent as `X-RMEdiy-Key` |
| Min ms between writes | how often the ADI-2 is written at most |
| Boost dim colours | the ADI-2 has hue but no brightness |
| Answer identify pulses | reacts to SignalRGB's Pulse Device |
| Shutdown Color | sent when SignalRGB exits |
| Log every frame | off by default |

The effect has four looks: Meter Wall, Centre Out, Pools and One Colour. Its other
settings are the colours, which channels it shows, rows, held peaks, fall speed and
the floor, and RMEdiy's host and port. While it runs they can also be changed in RMEdiy.

## How the plugin behaves

`Render` runs at the canvas frame rate, which is far faster than a device with
six possible colours needs. So a *changed* colour is sent at most every
`minInterval`, and an *unchanged* one is re-sent every 5 seconds as a
heartbeat. The heartbeat is not redundant: it lets a restarted RMEdiy catch
up, and it is what lets RMEdiy's console show whether SignalRGB is connected,
since nothing is held open to check.

## Notes

A `Type() "network"` plugin has no USB VID/PID for SignalRGB to match, so the
`DiscoveryService` is what creates the device - it announces a controller
carrying `{id, name, ip, port}` through `service.addController` and
`service.announceController`. Without one the file is parsed and then nothing
happens.

## Development

This directory is generated from the RMEdiy repo by
`tools/export-signalrgb.sh`. Change the plugin there, where
`tools/signalrgb-smoke.mjs` runs the real lifecycle against a stubbed
SignalRGB and asserts a push reaches the right endpoint with the right header.

## Credits

Written against [SignalRGB's](https://signalrgb.com/) plugin API, documented by
WhirlwindFX. The colour mapping it drives lives in RMEdiy rather than here, so
the ADI-2's six-colour table is not maintained in two places.

RME and ADI-2 are trademarks of RME / Audio AG. Neither this plugin nor RMEdiy
is affiliated with or endorsed by RME or SignalRGB.

## Licence

MIT, the same as [RMEdiy](https://github.com/n00bmax/RMEdiy); see `LICENSE`.
MD

cat > "$OUT/.gitignore" <<'MD'
*.log
MD

echo "Exported to $OUT"
ls -R "$OUT" | head -20
