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

mkdir -p "$OUT/Plugins"
cp "$REPO/signalrgb/RMEdiy ADI-2.js"    "$OUT/Plugins/"
cp "$REPO/signalrgb/RMEdiy Meters.html" "$OUT/Plugins/"
[ -f "$REPO/LICENSE" ] && cp "$REPO/LICENSE" "$OUT/"

cat > "$OUT/README.md" <<'MD'
# RMEdiy for SignalRGB

Makes an RME ADI-2 DAC's meter LEDs follow your SignalRGB lighting.

SignalRGB has no API for *setting* a colour from outside - query parameters are
ignored, PATCH no-ops, `/parameters` 404s - so this works the only way it can:
a SignalRGB **device plugin** pushes its canvas colour to RMEdiy, which maps it
to one of the ADI-2's six meter colours and writes it over MIDI. The mapping
lives in RMEdiy rather than here, so the colour table is not duplicated in
JavaScript.

## Requirements

- Windows (SignalRGB is Windows-only)
- An RME ADI-2 (DAC, Pro, or Pro SE) on USB MIDI
- [RMEdiy](https://github.com/n00bmax/RMEdiy) running, with
  `sync.rgb.source: signalrgb`

## Install

**Easiest:** open RMEdiy's console, go to the ADI-2 meter colour panel, choose
the **SignalRGB** source, and press **Install plugin**. RMEdiy carries a copy
and knows where SignalRGB keeps its plugins.

**By hand:** copy `Plugins/` into your SignalRGB user directory, then restart
SignalRGB and enable the **RMEdiy ADI-2** device.

That directory is a *setting*, so do not assume `Documents\WhirlwindFX` - a
OneDrive-redirected Documents moves it and it can be pointed anywhere. The
only reliable answer is SignalRGB's own log under
`%LOCALAPPDATA%\WhirlwindFX\SignalRgb\Logs`, which prints the path it loaded
from:

```
Custom Plugin File Loaded for Path: C:/SRGB/WhirlwindFX/Plugins/....js
```

A plugin in the wrong folder is ignored in silence - no error, the device
simply never appears. And `GET /api/v1/lighting/effects` is not a test of
whether a local plugin loaded: it returns the cloud library only.

## Settings

Set these on the device in SignalRGB:

| | |
| --- | --- |
| `endpoint` | RMEdiy's host and port, default `127.0.0.1:3333` |
| `apiKey` | only if RMEdiy requires one; sent as `X-RMEdiy-Key` |
| `minInterval` | floor on how often the DAC is written, default 250 ms |
| `shutdownColor` | colour to send when SignalRGB exits |
| `verbose` | log each canvas colour |

## How it behaves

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
