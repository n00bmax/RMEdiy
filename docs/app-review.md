# RMEdiy application review

Reviewed on 29 December 2026 against the working tree based on `da421ba`. This review covers the Go service, embedded console, terminal UI, Home Assistant, SignalRGB, and MCP. The browser checks used simulated devices. Hardware behavior and external integrations still need a live test.

## What matters most

RMEdiy's strongest workflow is following a signal from a source through a submix to a physical output. Preserve the fast path from Overview to a channel, keep meters moving independently of control requests, and make it obvious when a reading is old. The most important remaining usability risk is a plausible value attached to the wrong unit or left over from an earlier connection.

## Remaining findings, in priority order

These findings come from the code paths listed below. The verification steps describe how to confirm a future fix.

### High · Home Assistant can show controls for an offline ADI-2

The [coordinator](../home_assistant_rmediy/coordinator.py) uses the device name for `adi_available`. [Parameter entities](../home_assistant_rmediy/entity.py) use that flag for availability. The [Synced sensor](../home_assistant_rmediy/binary_sensor.py) checks `online` with a fallback to `status_loaded`. A previously identified unit can keep its name when it stops answering. The sensor can say disconnected while volume and EQ still look current.

Keep entity discovery separate from availability. Use the reported connection state for availability and preserve compatibility with older servers. Test an online → offline → online sequence with the same name and cached parameter values. Controls should become unavailable and recover without recreating entities. Keep the connectivity sensor readable throughout.

### High · Matching converters can display the same socket information

[Hardware rendering](../web_static/js/hardware.js) uses `rigDeviceFor(slug)` to find the first matching photograph for some live updates. Two converters of one model share a photograph. The [MADI registry](../madi.go) already has separate unit keys. A second converter's socket information can therefore describe the first unit.

Carry the device ID through each mounted panel, screen and socket refresh. Use the slug only to find the artwork. Test two identical models with opposite signal states on separate ports, reverse their order, then disconnect the first one. The remaining display should still match its own readings.

### High · Invalid settings can survive a successful save

[APIConfig](../rmediator.go) checks JSON types, preserves secrets and saves the result. It does not validate the whole proposed configuration before persistence. [Startup defaults](../config.go) and service startup handle some issues later. For example, a nonnumeric HTTP port is a valid JSON string. A bad setting can leave the user unable to reopen the console after restarting.

Validate the proposed configuration on the server before writing the file or replacing the running configuration. Cover port ranges, conflicting listeners, duplicate device IDs, and enabled volume limits. Preserve existing auto-detect and disabled values. Test that a rejected request names the field and leaves both disk and memory unchanged. The new browser draft checks address conflicting edits. Simultaneous saves still need a server-side revision check.

### Medium · A browser API key can work for REST while live updates fail

[REST requests](../web_static/js/api.js) send the key from the header field. The [browser socket](../web_static/js/connection.js) opens with no equivalent credential. The [router](../rmediator.go) applies the read gate to `/ws`. With authenticated reads enabled, a remote key-only browser without a trusted address, proxy identity or session can load REST data and keep reconnecting.

Give the user a specific explanation when authenticated reads succeed over REST but repeated socket attempts fail. Provide a supported authenticated browser session for that configuration. Keep keys out of URLs. Test the combination from an untrusted client and compare it with a signed-in browser.

### Medium · Other optimistic controls need the same failure checks as send levels

[Strip pan](../web_static/js/mixer-wire.js) changes the local send before posting. [The generic write queue](../web_static/js/api.js) shows an error and clears the pending flag on failure. A pan value can stay changed until replaced by feedback. The new level handling covers submix level writes only.

Test a refused pan change, an interrupted drag and a newer incoming pan while the final request is pending. Also test moving pan and level on the same strip during one request. The two controls currently share a queue key even though their actions differ.

### Medium · Full mixer state follows the first TotalMix service

[The registry](../devices.go) supports multiple services. [The hub](../hub.go) sends main monitor pairs for secondary hosts, while full channel, send and control snapshots use the primary service. [Setup](../web_static/js/setup.js) edits the first configured entry, which can differ from the first running service if an earlier entry is disabled or failed to start.

Label the configured host and the active mixer by ID in Setup. A full mixer selector needs device-specific snapshots, patches, pending writes and undo. Test two hosts with identical channel numbers and different names before exposing that selector.

## Feature review

| Area | What works well | Next check or improvement |
| --- | --- | --- |
| Overview and monitor control | Custom controls, main and headphone outputs, knob and fader faces, explicit ADI-2 meter sources | Make the selected output easier to find in a long phone carousel. Test a saved channel that disappears and returns. |
| Mixer and routing | Strip and matrix views share routing data. Pinning, favourites, filtering, submix highlights and channel processing help on large desks. | Keep the chosen destination visible during horizontal scrolling. Check that a change in destination mid-edit invalidates the previous action. |
| Scenes, groups, speakers and undo | Protected outputs, scoped recall, undo steps, level limits and rise confirmation reduce accidental changes. | Test partial recalls and group failures. Show which writes completed and what can still be undone. A device snapshot can change levels outside the server's output limits. |
| Meters, surround and dashboards | Coalesced feedback, multiple faces, session alerts, per-channel settings and shareable layouts suit both desktop and wall displays. | Check a full channel count at high display scaling. Keep intentional scrolling inside meter and strip rows. Test shared dashboards on a second browser with different channel names. |
| ADI-2 and EQ | Model-specific parameters, A/B comparison, import, backups and separate confirmation handling for curves | Test reconnecting a different model and verify that unavailable parameters disappear. Review import differences before applying them. |
| Room correction | [Measurement sessions](../rew_session.go) save routing before changes and include recovery for abandoned sessions. | Verify preparation, sweep, cancellation, browser closure and service restart against REW. Compare the original routing, mute, EQ enable and REW audio settings after each case. |
| Hardware, MADI and cables | Device pictures, mapped sockets, lamps and wiring notes help locate physical connections. | Distinguish measured state from inferred indicators and user notes. Test duplicate devices as described above. |
| Setup, OSC, diagnostics and history | Connection checks, events, signal tracing and the OSC mirror expose useful troubleshooting data. | Add server validation and distinguish a missing data dump from an inactive source. Keep diagnostic reads separate from hardware commands. |
| Lighting and SignalRGB | Source selection, rate limiting, heartbeat detection and plugin discovery are useful for diagnosing missing updates. | Check the installed plugin and an idle canvas against a live instance. Verify source changes with both screen-capture build variants. |
| REST, WebSocket and MCP | State and control use separate paths. The hub coalesces updates and tracks stale clients. MCP checks reported controls and confirms consequential operations. | Test reconnects during batch changes, slow subscribers and the authenticated-read case above. Keep names and units consistent across surfaces. |
| Home Assistant | Push updates, fallback polling and separate meter listeners limit unnecessary entity writes. | Replace removed channels on full snapshots. Check a host restart with a smaller channel set and an omitted main destination. |
| Terminal UI, startup and distribution | Headless mode keeps polling independent of the terminal. Embedded assets use versioned URLs. | Check sleep and wake, physical MIDI port renumbering and the installed build's asset version. Rebuilding the repo alone does not update an installed service. |

## Changes made in this pass

- Improved panel contrast, type hierarchy, focus indicators, device cards and header controls. Kept the local font stack, semantic meter colours and existing rendering model.
- Gave phones a stable bottom bar and moved related pages above the content. Below 500 px, Dashboards is available through More. Preserved the existing shortcuts, hashes and embedded dashboards.
- Replaced the timed setup redirect with contextual guidance. Added direct access to connection checks, a stale-feedback warning, and clearer explanations for absent hardware, disabled meters and configured access modes.
- Made monitor readouts keyboard-operable and restored focus after typed level edits. Kept the existing large-rise confirmation.
- Kept pending send levels separate from accepted values across Overview, the routing matrix and mixer strips. Verified a simulated HTTP refusal restored the original displayed level. A successful HTTP response confirms server acceptance only.
- Preserved Setup drafts across page switches, separated form edits from raw JSON changes and exposed save conflicts. Reload asks before discarding a draft.
- Reflowed the small-screen connection check and fitted the empty Room correction graph message to the canvas.

## Verification and limits

The Go suite covered both build variants. The main package also ran with the race detector. The default test run measured 58.0% statement coverage in the main package. The offline JavaScript harnesses include the mixer, layout, meter ballistics, soak, EQ, scenes, setup and integration checks. The Home Assistant harness uses stand-ins for the Home Assistant runtime.

Headless Chrome exercised the console against an isolated local simulation. The layout checks covered widths from 320 to 1920 px, both themes, large text and touch emulation. Interaction checks covered navigation, connection help, monitor entry, refusal recovery, draft persistence and conflicting saves. The regression checks are in [diagnostics-check](../tools/diagnostics-check.mjs), [config-path-smoke](../tools/config-path-smoke.mjs) and [reliability-check](../tools/reliability-check.mjs).

No live mixer writes, listening tests, physical cable changes, real REW measurements, identity-provider logins, Home Assistant installation or SignalRGB deployment were performed. Chrome emulation leaves Safari, Firefox, physical touch behavior and screen-reader operation to verify.
