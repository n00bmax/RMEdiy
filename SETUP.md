# RMEdiy Setup and Usage

RMEdiy controls RME ADI-2 devices over MIDI SysEx and any TotalMix FX device over
OSC. One RMEdiator HTTP server serves the web console, the REST API, the live
websocket and the MCP server.

## Install it (the short way)

One script per platform. It builds, installs, registers a start-at-login
service and waits until the server answers. **Run the same command again to
update** - the binary is replaced and your `config.yaml` is left alone.

**Windows**

```powershell
powershell -ExecutionPolicy Bypass -File tools\install.ps1
```

**macOS and Linux**

```bash
./tools/install.sh
```

That is the whole thing. RMEdiy starts on `http://127.0.0.1:3333`, writes
itself a starter `config.yaml` if there is none, finds an ADI-2 if one is
attached, and carries on without one if not.

### Options

| | Windows | macOS / Linux |
| --- | --- | --- |
| Default (login, your session) | `install.ps1` | `install.sh` |
| With the display sampler | `install.ps1 -ScreenCapture` | `install.sh --screen-capture` |
| Start at boot, no sign-in | `install.ps1 -AtStartup` *(admin)* | `install.sh --system` *(sudo)* |
| Remove | `install.ps1 -Uninstall` | `install.sh --uninstall` |

### Login or boot - and why you cannot have both with screen capture

**At login** is the default. RMEdiy runs in your desktop session, which is the
only place a screen exists, so this is the only mode where
`sync.rgb.source: screen` can work.

**At boot** starts RMEdiy before anyone signs in - useful on a machine that
reboots unattended. It runs as SYSTEM on Windows, as a LaunchDaemon on macOS
and as a system systemd unit on Linux, none of which have a desktop session.

The installers **refuse** to combine boot-start with screen capture rather
than installing something that cannot work. A sampler with no session does not
error; it returns nothing for ever, which looks like a broken feature rather
than an impossible configuration.

Everything else - ADI-2 over MIDI, TotalMix over OSC, the console, the API,
the websocket - works identically in both modes.

### Where things land

| | Windows | macOS | Linux |
| --- | --- | --- | --- |
| Binary and config | `%LOCALAPPDATA%\Programs\RMEdiy` | `~/Library/Application Support/RMEdiy` | `~/.local/share/rmediy` |
| Boot-start install | same | `/opt/rmediy` | `/opt/rmediy` |
| Service definition | Task Scheduler, task `RMEdiy` | `~/Library/LaunchAgents/io.rmediy.server.plist` | `~/.config/systemd/user/rmediy.service` |
| Log | Task Scheduler history | `<install>/rmediy.log` | `journalctl --user -u rmediy` |

`config.yaml` lives **beside the binary**, because RMEdiy reads it from the
working directory and rewrites it when you save from the console. The copy in
the repo is not the one running.

On Linux, `loginctl enable-linger $USER` keeps a user unit running after you
log out.

### A note on Windows "service"

RMEdiy does not speak the Service Control Manager protocol, so it cannot be
registered with `sc.exe` - the SCM would stop it for never reporting that it
started. `-AtStartup` registers a SYSTEM task that triggers at boot, which
behaves the same way for every practical purpose: it starts without a sign-in,
restarts on failure, and survives logout.

---

## Step by step (the manual way)

Five minutes, in order. Each step is checkable before you move on.

### 1. Build it

```powershell
go build -o rmediy.exe .
```

Needs CGO and a C toolchain (the MIDI driver is rtmidi). `go.mod` asks for Go
1.26.12; with the default `GOTOOLCHAIN=auto` the Go command fetches that itself.

### 2. Start it, with nothing configured

```powershell
./rmediy.exe -headless
```

There is no `config.yaml` in a fresh checkout - RMEdiy writes a starter one
(127.0.0.1, no authentication) the first time it runs, and `config-example.yaml`
shows every option with the secrets blank. It will find an ADI-2 if one
is attached and carry on without one if not. Open <http://127.0.0.1:3333>.

**Check:** the Overview shows a device rail, and the link chip in the top right
reads `live`.

### Installing it as an app that starts with Windows

For day-to-day use, rather than running it from the repo:

```powershell
powershell -ExecutionPolicy Bypass -File tools\install.ps1
```

That installs to `%LOCALAPPDATA%\Programs\RMEdiy`, seeds a `config.yaml`
there if one is not already present, and registers a **logon Scheduled Task**
that starts it headless in your session. **Run the same script again to
update** - the binary is replaced, your `config.yaml` is left alone.
`tools\install.ps1 -Uninstall` removes the task.

It is a logon task rather than a Windows Service on purpose. RMEdiy samples
the screen to drive the ADI-2 meter colour, and a service runs in session 0
where there is no desktop to sample - the colour sync would return black for
ever with no error to explain it. A logon task also needs no administrator
rights.

Two things to know:

- `config.yaml` is read from the **working directory**, which is why the task
  sets one. The copy in the install folder is the live one; the repo's copy is
  only a template.
### Two builds, and which one you want

Every release ships two binaries:

| | Screen capture | Use it when |
| --- | --- | --- |
| `rmediy` | no | the default. Colour comes from SignalRGB or is set by hand |
| `rmediy-screencapture` | yes | you want `sync.rgb.source: screen`, where RMEdiy samples a display region itself |

They are otherwise identical: both have the full ADI-2 and TotalMix control,
the console, the API and the websocket. The only difference is one of the
three `sync.rgb.source` modes.

The split exists because Windows Defender's ML model scores a binary that
captures the screen, opens network listeners and drives devices as an
infostealer (`Trojan:Win32/Bearfoos.A!ml`) and quarantines it as it is
written, so the build fails outright. Measured on this project: stubbing the
four capture calls is the whole difference between a build that is accepted
and one that is not - MIDI, OSC, the HTTP server and the websocket contribute
nothing. SignalRGB does all the same things and is not flagged because it
carries an EV certificate issued to a registered company and has millions of
installs behind it.

So the default download installs without frightening anyone, and the capture
build is there for whoever wants it and is willing to allow it. If the capture
build is quarantined, in Windows Security go to Protection history and choose
Allow, or exclude the install folder. That is a change to your security
settings, so make it yourself rather than having it scripted.

Build both with `make release`; they land in `dist/`. `tools\install.ps1
-ScreenCapture` installs the capture variant.

A build without capture reports `capture_available: false` from
`GET /api/displays`, logs a warning at start if `sync.rgb.source` resolves to
`screen`, and fails any capture call with an error naming the build tag -
rather than quietly returning a black frame.

### 3. Decide how writes are protected

Reads are open unless `auth.require_auth_for_reads` is on. Writes need *something* — pick one and see
[Access control](#access-control) below:

| You want | Set |
| --- | --- |
| Just use it on this machine, no login | `auth.mode: "open"` |
| One shared secret for scripts and Home Assistant | `device.server.api_key` |
| The studio PC free, everyone else authenticated | `auth.trusted_networks` |
| Authelia in front, admins vs viewers | `auth.mode: "forward"` or `"oidc"` |

**Check:** `curl http://127.0.0.1:3333/api/auth/me` reports `can_write: true`
once you can make changes.

### 4. Turn on TotalMix

In `config.yaml` set `totalmix.enabled: true`, then configure TotalMix FX
itself — see [TotalMix FX](#totalmix-fx). The short version: Options › Settings
› OSC, tick **In Use**, point **Remote Controller Address** at this machine,
note the two port numbers, tick **Send Peak Level Data**, and enable **OSC
Control** in the Options menu.

Restart RMEdiy.

**Check:** the TotalMix card reads `online`, and the Meters tab moves when audio
plays. If the card reads `no reply`, RMEdiy is not receiving — recheck the
address and the outgoing port.

### 5. Connect Home Assistant

In RMEdiy's console, **Setup** has a command under **Integrations** that downloads the
integration from RMEdiy into `config/custom_components/rmediy`. Paste it in Home
Assistant's Terminal app. Or copy the folder `home_assistant_rmediy` there yourself. Then restart Home
Assistant, add **RMEdiY** from Settings › Devices & services, and give it the
host, port and API key.

**Check:** two devices appear, RME ADI-2 and RME TotalMix.

### If something does not work

| Symptom | Where to look |
| --- | --- |
| No ADI-2 found | `GET /api/midi/ports` shows every port and what detection made of it |
| TotalMix says `no reply` | `GET /api/totalmix/osc/log` shows what actually arrived |
| A control does nothing | the same log tags unknown addresses `unmatched` |
| Meters stuck at full scale | **Send Peak Level Data** is on but the mode is wrong; check the OSC tab |
| Writes refused | `GET /api/auth/me` says who the server thinks you are |

Run headless and watch the log: warnings go to stderr in `-headless` mode.

## Build and run

```powershell
go test ./...
go run .
```

```sh
go run . -headless   # no terminal UI; web console and API only
go run . tui         # the terminal version of a running RMEdiy; add its address if it is on another computer
```

`config.yaml` must be in the working directory. The console is at:

```text
http://127.0.0.1:3333/
```

The MIDI driver is rtmidi, so a C toolchain and `CGO_ENABLED=1` are required.
`go.mod` requires Go 1.26.12; with `GOTOOLCHAIN=auto` (the default) the Go command
downloads that toolchain on first build.

### The terminal version

`rmediy` without `-headless` shows it for its own server. If RMEdiy already runs on this computer, `rmediy` opens no device and shows the running one. `rmediy tui` connects to one that is
already running, and `rmediy tui 192.0.2.10:3333` to one on another computer. If that server
asks for a key, put it in the environment variable `RMEDIY_KEY`.

| Page | What it does | Keys |
| --- | --- | --- |
| Meters | every channel with its RMS and peak, converters too | left and right for the row |
| Analyser | spectrum, loudness, phase and balance of one channel | up and down for the channel, with a list that closes by itself; left and right for a cursor, Space to freeze, `p` to keep the peaks, `v` for the spectrum alone |
| Mixer | levels, mutes, solo and cue, for the output you choose | `+` `-` 1 dB, Enter to type a level, `m`, `s`, `o` for the output, `a` for all, active or routed channels, `i` to look at the channel in the analyser |
| Speakers | your speaker sets, and each speaker of one with its level and meter | Enter to play a set, `+` `-` for its level, `l` to type it, `m`, `d` dim, `s` sub, `v` to see the speakers as they stand in the room |
| ADI-2 | every setting the unit has reported | Enter to change, `+` `-` one step |
| Dashboards | your own pages of meters and analysers | `a` add, `c` channel, `w` `t` size, `n` new dashboard |
| Log | the server's messages, only without `tui` | |

On Meters and Mixer, press `v` to switch between compact and detailed layouts. Meters has a third one,
a bridge of upright meters with all channels side by side.
Detail needs at least 60 columns and 8 rows. It stacks left and right on the same
scale, with separate RMS, incoming peak and held peak values in dBFS. The bar
shows RMS when available and otherwise follows the peak. The white mark shows
the held peak. On Mixer, the send in dB goes to the output named at the top.
The meters show the channel signal, which can still be active with a send turned off.

`?` lists the keys of the page. The number keys or Tab change the page, `/` searches a channel on
Meters and Mixer, `f` changes the scale, `r` resets the held peaks, `R` starts the loudness again and `q` quits.
The main output's level, with DIM and MUTE, stays at the top. Over SSH it draws 8 pictures a second in
place of 30, and `z` switches between the two.

The mouse works too. The wheel scrolls and a click selects. On the selected channel the wheel
over its level is 1 dB a step, and a click there lets you type one. `M` and `S` can be clicked on
any channel. A second click plays a speaker set or changes an ADI-2 setting. To select text for
copying, hold Shift, as in other programs that use the mouse.

A typed level that raises a channel by more than 12 dB needs a second Enter. Dashboards are kept
in `rmediy/terminal.json` in your user's settings folder and are separate from those of the web console.

## Finding the hardware

Nothing needs to be configured by hand. On start, RMEdiy:

1. Lists the MIDI ports and looks for an ADI-2 by name
   (`ADI-2 Pro`, `ADI-2 DAC`, `ADI-2/4 Pro SE`), which gives both the port pair
   and the SysEx device id.
2. Falls back to a SysEx probe: a status request is addressed to each known
   device id, and whichever reply arrives names the device.
3. Pairs the input and output ports by name. There is no positional fallback on
   purpose — on Windows the output list usually starts with "Microsoft GS
   Wavetable Synth", and guessing by index would aim SysEx at a software synth.

Check what it found:

```bash
curl http://localhost:3333/api/midi/ports
```

```json
{
  "discovery": {
    "found": true, "model": "ADI-2 PRO", "method": "port name",
    "midi_port_in": 4, "midi_in_name": "ADI-2 Pro Midi Port 1 4",
    "midi_port_out": 5, "midi_out_name": "ADI-2 Pro Midi Port 1 5"
  }
}
```

Re-run detection at any time (it writes to the MIDI bus, so it needs the API key):

```bash
curl -X POST http://localhost:3333/api/adi/discover -H "X-RMEdiy-Key: change-me"
```

To pin the values instead, set `device.id`, `device.midi_port_in` and
`device.midi_port_out`. Set `device.auto: true` to re-detect on every start,
which helps when port numbers move between reboots.

**No ADI-2 is not an error.** RMEdiy logs a warning and carries on with TotalMix,
the API and the console. A box with only a Fireface works fine.

## Configuration

```yaml
device:
  id: 0
  midi_port_out: -1
  midi_port_in: -1
  auto: false
  server:
    ip: "127.0.0.1"
    port: 3333
    disabled: false
    api_key: "change-me"

totalmix:
  enabled: true
  name: "Fireface UFX+"
  mode: "global"
  host: "127.0.0.1"
  port: 7001
  listen_port: 9001
  hold_listen_port: 0   # optional, see "TotalMix's own held peaks"
  rms_port: 7009        # 0 is off, see "TotalMix's own RMS"
  channel_base: 0
  meters: true
  meter_interval: 20
  offline_after: 15
  input_count: 0
  playback_count: 0
  output_count: 0
```

`device.server.ip` binds the HTTP server. Use `0.0.0.0` to reach the console from
another machine, and set an API key when you do.

## Access control

Four modes. The API key keeps working in all of them, because Home Assistant
and MCP clients cannot complete an interactive login.

### No authentication at all

```yaml
auth:
  mode: "open"
```

Every request may change every device. No key, no login, nothing to configure.
This is the right answer for a machine on your own desk that is bound to
`127.0.0.1`, and the wrong answer for anything reachable from elsewhere.
RMEdiy logs a warning on every start in this mode, and a louder one if
`device.server.ip` is not localhost.

**This mode is supported and is not going away.** Not everyone wants an
identity provider in front of a mixer on their own desk, and RMEdiy should not
make that choice for them. Adding OIDC or forward auth does not deprecate
`open`, and nothing in RMEdiy requires authentication to be configured before
it will run. The warnings exist so the risk is stated once at every start,
not to nag you out of a decision you have already made.

The one thing `open` cannot do is protect you from the rest of your network:
it is write access by *reachability*, so if the server is bound to `0.0.0.0`,
every host on the LAN is an admin. If you want the convenience without that,
`auth.trusted_networks` below is the same thing scoped to addresses you name.

### Local machines only

```yaml
auth:
  trusted_networks: ["127.0.0.1", "192.168.1.0/24"]
```

Full write access by source address, with no credentials, while everyone else
still has to authenticate. Use this when the studio machine should not have to
log in but the rest of the house should. Accepts plain IPs and CIDRs, and
works alongside any other mode.

This applies when the console is opened by address, by a single-word name, or by
a name ending in `.local`, `.lan`, `.home`, `.internal` or `.ts.net`. If you open
it by a name under a public domain, list that name:

```yaml
auth:
  trusted_hosts: ["rmediy.example.com"]
```

Without that check, a website could point its own domain at your machine and
control the desk from a browser on a trusted address.

### The API key

Reads are open; anything that changes a device needs a key. There is no default
and no built-in user account — one shared secret, checked on every write.

**1. Set it.** Put any string in `config.yaml`:

```yaml
device:
  server:
    api_key: "pick-something-long"
```

Generate one rather than inventing it:

```powershell
-join ((48..57) + (65..90) + (97..122) | Get-Random -Count 40 | ForEach-Object {[char]$_})
```

```bash
openssl rand -hex 24
```

Restart RMEdiy. `GET /api/status` will then report `"auth": true`, and the
console's Server tile reads `keyed` instead of `open`.

**2. Use it.** Send it as a header on every write:

```bash
-H "X-RMEdiy-Key: pick-something-long"
# or
-H "Authorization: Bearer pick-something-long"
```

**3. In the console.** Type it into the API KEY box in the top right. It is kept
in that browser's local storage, so it survives a reload and never leaves the
machine. Until it is entered, the console shows live state but every control
returns "device.server.api_key must be configured for this operation".

**4. In Home Assistant.** Enter the same string in the integration's config
flow.

Notes:

- `GET /api/config` never returns the key; it reads `"configured"`. Sending that
  value back in a `PUT` preserves the existing key, so saving from the console
  cannot wipe it.
- An empty `api_key` does not mean "no auth" — it means every write is refused
  with 403. Set one before you expect to control anything remotely.
- The websocket is read-only. It needs a sign-in only with `auth.require_auth_for_reads`.
- The key is stored in plain text in `config.yaml`. Keep the file readable only
  by the account running RMEdiy, and do not commit it.

### Authelia in front of RMEdiy (forward auth)

The usual Authelia deployment. A reverse proxy authenticates, then passes the
identity to RMEdiy in headers. Least code, and you inherit Authelia's 2FA,
sessions and access rules.

**1.** In `config.yaml`:

```yaml
auth:
  mode: "forward"
  admin_groups: ["rmediy-admins"]
  forward:
    trusted_proxies: ["172.18.0.5"]   # the proxy's address, not Authelia's
```

`trusted_proxies` is the security boundary. RMEdiy believes `Remote-User` only
from these addresses; from anywhere else the headers are ignored, because
otherwise anyone on the network could claim to be an admin by setting one.

**2.** Bind RMEdiy where only the proxy can reach it, and give the proxy the
port:

```yaml
device:
  server:
    ip: "0.0.0.0"
```

**3.** In Authelia's access control, require a group:

```yaml
access_control:
  rules:
    - domain: rmediy.example.com
      policy: two_factor
      subject: ["group:rmediy-users", "group:rmediy-admins"]
```

**4.** In nginx, pass the identity through:

```nginx
location / {
    include /config/nginx/auth.conf;       # Authelia's forward-auth snippet
    proxy_set_header Remote-User   $user;
    proxy_set_header Remote-Groups $groups;
    proxy_set_header Remote-Email  $email;
    proxy_set_header Remote-Name   $name;

    proxy_pass http://rmediy:3333;

    # The console keeps a websocket open for meters.
    proxy_http_version 1.1;
    proxy_set_header Upgrade    $http_upgrade;
    proxy_set_header Connection "upgrade";
}
```

Traefik: use the `authelia@docker` forward-auth middleware with
`authResponseHeaders=Remote-User,Remote-Groups,Remote-Email,Remote-Name`.

**Check:** `curl` the console through the proxy and read `/api/auth/me`. A user
in `rmediy-admins` gets `"role": "admin"`; anyone else authenticated gets
`"role": "viewer"` and a read-only console.

### RMEdiy as an OIDC client

Use this when there is no reverse proxy to do it for you.

**1.** Register a client in Authelia's `identity_providers.oidc.clients`:

```yaml
- client_id: rmediy
  client_name: RMEdiy
  client_secret: '$pbkdf2-sha512$...'      # hash; give RMEdiy the plaintext
  public: false
  authorization_policy: two_factor
  redirect_uris:
    - https://rmediy.example.com/auth/callback
  scopes: [openid, profile, email, groups]
  userinfo_signed_response_alg: none
```

**2.** In `config.yaml`:

```yaml
auth:
  mode: "oidc"
  admin_groups: ["rmediy-admins"]
  oidc:
    issuer: "https://auth.example.com"
    client_id: "rmediy"
    client_secret: "the-plaintext-secret"
    redirect_url: "https://rmediy.example.com/auth/callback"
    scopes: ["openid", "profile", "email", "groups"]
    groups_claim: "groups"
    cookie_secret: "a-long-random-string"
    session_hours: 12
    insecure: false        # true only if serving over plain HTTP on a LAN
```

`redirect_url` must match Authelia exactly, character for character. Set
`cookie_secret` or sessions will not survive a restart. Leave `insecure: false`
whenever there is TLS, so the session cookie is marked Secure.

**3.** Restart. RMEdiy fetches the discovery document at startup; if the issuer
is unreachable it logs the error, falls back to the API key rather than
locking you out, and keeps trying until the issuer answers.

**4.** Open the console. A **Sign in** button appears in the top right;
authorization code flow with PKCE, then a signed session cookie.

**Check:** the identity chip shows your username and role. A user outside
`admin_groups` sees every meter and value but the controls are inert — that is
the read-only fallback working as intended.

### How the modes combine

- The **API key** is always an admin credential, in every mode. Home Assistant
  and MCP clients use it because they cannot complete an interactive login.
- **`trusted_networks`** is checked before the mode, so the studio machine can
  be exempt while everyone else authenticates.
- With **no** `admin_groups` or `admin_users` set, any authenticated user is an
  admin. Otherwise turning on OIDC would lock you out of your own mixer.
- Reads are open unless `auth.require_auth_for_reads: true`. A wall display
  showing meters should not need to log in.
- The websocket is read-only and follows the same setting. A browser cannot send
  a key with it, so in API key mode **Sign in** asks for the key once and keeps a
  cookie for 30 days. Changing the key ends it.

## TotalMix FX

Options › Settings › OSC. Pick a Remote Controller slot and tick **In Use**, then:

| | Global OSC (2.1+) | Classic (1.96–2.0) |
| --- | --- | --- |
| RMEdiy `mode` | `global` | `classic` |
| Port incoming (`port`) | 7001 | 7001 |
| Port outgoing (`listen_port`) | 9001 | 9001 |
| Submix linked to OSC Controller | off | on |
| Number of faders per bank | n/a | must match `faders_per_bank` |

The ports belong to the Remote Controller, not to the mode. Remote Controller 1
has 7001 and 9001 by default, 2 has 7002 and 9002, up to 4. The table is for
Remote Controller 1. If RMEdiy's configuration names no ports, it uses 7002 and
9002 in Global OSC, which is Remote Controller 2.

Then, for both:

- **Remote Controller Address**: the machine running RMEdiy.
- Tick **Send changes**, **Send all data on start**, **Send status cyclic** and **Send Peak Level
  Data**. Without the last one the meters stay empty.
- Leave **Peak Hold** off and the bandwidth limitation at none, or the
  [meters stall](#two-totalmix-settings-decide-how-the-meters-feel).
- Tick **Enable OSC Control** in the Options menu.

Global OSC meters every channel. Classic only meters the bank in view.

### Several TotalMix hosts

`totalmix` can also be a list, each entry with an `id` of its own:

```yaml
totalmix:
  - id: "studio"
    host: "127.0.0.1"
    port: 7002
    listen_port: 9002
  - id: "booth"
    host: "192.0.2.20"
    port: 7003
    listen_port: 9003
```

The console shows the first one. In the API, `?device=booth` chooses another.

### TotalMix's own held peaks (optional, Global OSC)

Peak Hold is set per Remote Controller slot, so a second slot can send
TotalMix's held peaks while the first stays fast. Leave Peak Hold **off** on
the slot above - with it on, levels drop to 2-3 updates a second. Then pick a
second slot, tick **In Use** and **Peak Hold**, give it a free Port outgoing
(Remote Controller 2 has 9002), set its Remote Controller Address to the machine running
RMEdiy, and in Details keep **Send status cyclic** ticked and Bandwidth
limitation at **None**. Set `hold_listen_port` to that port and restart.

The held marks on every meter then come from TotalMix and match its own
window. If that slot is off or goes quiet for three seconds, RMEdiy holds
peaks itself again; the meter settings say which is in use.

TotalMix sends only peak levels over OSC, so without the feed below the
Dorrough's bar is a smoothed peak and not an average.

#### TotalMix's own RMS

TotalMix sends its RMS levels to RME's TotalMix Remote app. RMEdiy can read them
too, for inputs, playback and hardware outputs, without Loopback.

1. RMEdiy has to run on the same computer as TotalMix, with Global OSC and host
   `127.0.0.1`. In TotalMix, Network Remote has to be on.
2. In Setup, enter `7009` as **Network Remote port**, save and restart. A Mac has only the
   local address 127.0.0.1, which TotalMix uses itself, so there RMEdiy also needs
   `sudo ifconfig lo0 alias 127.0.0.2` and the same for `127.0.0.3`, after every start of
   the Mac. Nobody has tried this on one yet.
   `0` turns it off.
3. For the Dorrough, choose **Bar and peak dot** in the meter settings. The VU
   needs no setting.

4. In TotalMix press F2 and set **Peak Hold Time** to `0.1` s. The peaks of this feed
   are then live, and RMEdiy takes all TotalMix levels from it: twenty evenly spaced
   readings a second, from the same moment as the RMS. **Levels from** in the connection
   check says which one is in use. With a longer time the levels stay OSC's.

The hold time also applies to TotalMix's own window, and to the held peaks of a second
OSC slot. When it is short RMEdiy holds peaks itself, for the **Hold time** in its meter
settings.

Channels that have it are marked **RMS**. When the feed stops, the levels come from OSC
again, the meters go back to smoothed peaks and the mark disappears.

The surround balance and the dot on the scope use these averages too, when
every speaker shown has one. Otherwise all of them are compared by peaks.

**The RMS and the dot are both taken after the channel's low cut, EQ and dynamics.**
RMEdiy asks TotalMix for that on its own connection, so it does not matter whether
**post fx** is on in TotalMix's window. If TotalMix does not agree, the RMS is the one
before them, and the distance between the two can be off by a few dB. **RMS levels** in
the connection check says which one it is.

**Before or after the effects.** The meters can also show the levels from before low
cut, EQ and dynamics. **Stereo balance** on the Mixer page puts a small bar under the two
figures of each pair: from the centre to the louder side, full at 6 dB. It shows the levels,
while the knob above shows the setting. The mixer has its own **Pre FX / Post FX** beside its **Meters**
choice, and all other meters share **Measured** in the meter settings. RMEdiy opens a
second connection for it while a page shows it. A meter that needs moving peaks can do
this only with the short Peak Hold Time above. The mixer on **RMS** does it with any: its
line is then the peak TotalMix itself holds before the effects.
Overloads, watches, history and loudness always count after the effects.

**Meters** on the mixer chooses Peak, RMS or both. The line is the held peak in all three.
With both, the solid bar is the RMS
and the faint part above it the peak.

The same connection gives more, and follows changes made in TotalMix:

- the names you gave the snapshots, layouts and presets in TotalMix. They appear on the
  snapshot buttons, in the lists behind **Presets** and **Layouts**, and for an assistant
  over MCP. A slot you never named has only its number.
- a check that the faders and volumes here are TotalMix's. **Faders and volumes** in the
  connection check says how many agree. When some differ, RMEdiy asks TotalMix for
  everything again and compares once more. Pans, mutes and EQ are not compared.
- **Open sends that OSC does not show**, a list in Setup. A channel hidden in
  TotalMix keeps its routing and still plays, but OSC and so the mixer here leave it
  out. The list is only for reading.

RME does not document this protocol, so an update of TotalMix can break it.
RMEdiy only reads: it sends nothing that changes the mixer. Tested with TotalMix FX
2.1 and a Fireface UFX+ on Windows; details are in
[docs/ufx-metering.md](docs/ufx-metering.md). It works for the first TotalMix host.

#### Audio measurement

On Windows and macOS, RMEdiy can listen to what the computer plays to the interface and
to its hardware inputs. Five elements for dashboards use it, and the EQ curve of a channel
that can be measured shows its spectrum behind the curve:

- **Spectrum**: 31 bands from 20 Hz to 20 kHz, with a line for the average since you
  pressed Start again. These are real band-pass filters, as in RME's DIGICheck for Windows
  and the ADI-2, and not an FFT, so the bass is resolved as well as the treble. A pair shows
  the louder side of each band. Bars rise at once and fall fast, as on an ADI-2. The card's options
  have slower speeds. **Keep as reference** saves that average, and a second line then
  compares whatever plays with it, moved to the same loudness.
- **Spectrum analyser**: the same fine measurement as the Spectrogram, as a curve to look into.
  It names the strongest tones with their frequency, note and level. Click for a cursor and again
  for a second one, which shows the difference between them. Drag to look closer, and double click
  for all of it. **Freeze** stops the picture, **Keep highest** draws the highest level of each
  tone, and **Keep curve** leaves the present one behind what comes next. Options has left and
  right apart with their difference, the resolution from 1/3 to 1/48 octave, and the speed. When a
  single test tone plays, it says how strong the overtones are and everything else together. That
  is measured on digital audio with about half a dB of accuracy per step, so it is a check and not
  a laboratory figure.
- **Spectrogram**: the sound over the last minutes, in 48 steps an octave, so two bass notes beside each other stay two lines. Bass is listened to for longer and comes 0.7 s after the treble at the right edge. The mouse shows the frequency and the note. Options has the 31 bands instead. It starts empty, and four channels can have one or a Spectrum analyser at a time.
- **Phase**: a picture of both sides of a pair, mono upright, and their correlation. Options has X/Y instead, with left across and right up.
  Below 0, one side is turned round and mono loses sound.
- **Loudness**: LUFS (0.4 s, 3 s and whole), loudness range after EBU Tech 3342 and true peak after ITU-R BS.1770, beside the average and the
  dynamics that come from TotalMix's own RMS. The card works with either source. The
  difference between channels is by LUFS, or by the average when one of them is measured
  on another channel.

**Phase dots** in the meter settings puts the same correlation on every VU and Dorrough
meter of a stereo pair or of two mono channels that belong together by name, such as
AN 1 and AN 2 or Front L and Front R. It also stands beside the level balance of the
speaker pairs on the Surround page and the Channel difference card. The dot is at the right
when both sides are the same, in the middle when they have nothing in common or only one
plays, and on the left when one side is turned round. It turns red below -0.1, where the
sides work against each other. A pair that cannot be measured has no dot, nor has a meter that is too
narrow for it.

A short bar joins two mono meters that are linked this way, and one further away names its
other side. Press the bar or the dot, or **Channels linked for the phase** in the meter
settings, to unlink two channels, link them again, or link any two others. Only channels of
one audio device can be linked, because two devices do not start at the same moment. The
links are kept in this browser and change nothing in TotalMix.

1. Use a build that has it. The Windows and macOS downloads have it from the release after
   0.6.0. From the repo it is `tools\install.ps1 -AudioCapture`, or
   `tools/install.sh --audio-capture` on a Mac. On Linux there is none.
2. In Setup, under Audio measurement, choose Yes and save. It works at once.

What to know about it:

- **A hardware output needs Loopback on** in TotalMix. Outputs are mixed inside the
  interface, and Loopback sends one back in place of the input with the same number.
  RMEdiy uses the ones that are on, shows them as outputs, and never switches it.
- **Any output can be measured on another channel** that carries the
  same mix, such as a front speaker on an ADAT output with Loopback on. In Setup, under
  Audio measurement, press **Outputs measured on another channel**. RMEdiy compares
  the sends, hidden channels included when it has the Network Remote port, and offers
  the channel that fits. Anything else can be chosen by hand. The window lists every
  output. One whose Loopback the computer records is measured itself. Where Loopback is on and
  Windows has no recording device for the channel, the window says so: add the device in RME's
  driver settings under WDM Devices, or choose another channel. Only the spectrum, phase and loudness come from there, with that channel's
  volume and EQ, and the cards say so. If the mix of one is changed later, the
  window says that they differ. The list is kept in `rmediy-loopbacks.json` beside the state file.
- Playback is measured before TotalMix's faders and EQ. Programs that play
  through ASIO do not pass through Windows and are not seen.
- **The inputs can be read through ASIO** on a UFX+: in Setup, set How it listens to Both.
  Playback then still comes through Windows (WASAPI), and Setup says what is in use now.
  It has every input, also those without a recording device in Windows, so an output with
  Loopback on needs none either. RMEdiy uses the rate and buffer size that are set. While it
  measures inputs this way, other programs cannot change the sample rate. If the driver does
  not open, Windows' devices are used. What the computer plays always comes from Windows.
- Windows can offer the same channels twice, as eight together and as pairs. RMEdiy measures
  the device that plays. When programs play to both at once, it measures one of them.
- Up to 8 channels can have a spectrum, 16 a loudness and 4 pairs a phase picture at the same
  time, over all open pages. A card for which there is no room says so.
- If audio was lost, the Loudness card counts the gaps under its table.
- On Windows, only channels that have a Windows device, switched on in the RME driver's settings
  under WDM Devices, are offered. That goes for the recording device of a Loopback too.
- RMEdiy listens only while an open page shows one of these elements or a phase dot. An open audio
  stream can keep Windows from sleeping. Nothing is recorded. A page gets the figures it
  shows, and for the Phase card also about 160 samples of each side, twenty times a second,
  to draw. To keep readings from others on your network, see `require_auth_for_reads`.
- **On a Mac** it needs macOS 14.2 or later for playback, and nobody has tried it on one yet.
  The interface is a single device there with all its channels, so any two can be compared
  and nothing has to be switched on in the driver. macOS asks for permission the first
  time, for playback and for the inputs, and after each update of RMEdiy again. Without it all
  is silence and no error is reported: look under System Settings, Privacy & Security, at
  Screen & System Audio Recording and at Microphone. RMEdiy has to run in your
  session for that, so `--audio-capture` cannot be combined with `--system`.
- It knows the channel layout of the Fireface UFX+ up to 48 kHz. Other interfaces
  are left out rather than guessed at.

**To compare the same music before and after a change**, such as a setting in the
player, play a passage, press **Remember and compare** on the Loudness card, make the
change and play the passage again. The last column shows the change, so the louder of
the two does not win only for being louder.

Prefer Global OSC. It addresses channels absolutely and meters all of them;
the classic layout has to navigate bus and bank first and only meters the bank
currently in view.

### The addresses RMEdiy uses

Global OSC:

| Purpose | Address | Value |
| --- | --- | --- |
| Channel fader | `/mix/{in\|pb}/{source}/{destination}/fader` | dB, −300…+6 |
| Output fader | `/output/{n}/volume` | dB |
| Mute | `/input/{n}/mute`, `/playback/{n}/mute`, `/output/{n}/mute` | 0 or 1 |
| Solo | `/mix/{in\|pb}/{source}/{destination}/solo` | 0 or 1 |
| Pan | `/input/{n}/balpan` | −1…+1 |
| Stereo | `/input\|playback\|output/{n}/stereo` | 0 or 1 |
| Groups | `/{input\|playback\|output}/{n}/groupflags` | bitmask, see below |
| Loopback | `/output/{n}/loopback` | 0 or 1 |
| Cue | `/controlroom/cuechan` | output index, −1 for none |
| Submix send | `/mix/{in\|pb}/{source}/{destination}/fader` | dB |
| Main out | `/controlroom/mainout` | number of the output, from 0. Its level is `/output/{n}/volume` |
| Meters | `/level/{in\|pb\|out}/{n}` | dBFS, inbound only |
| Group switch | `/{mute\|solo\|fader}group/{1..4}` | 0 or 1 |
| Device name | `/status/device` | string, inbound |

Some of those contradict what third-party documentation says, and each
was checked on a live UFX+ rather than inferred:

- **There is no channel fader and no channel solo.** A fader is a *send* -
  the level of one source into one submix - which is why `/input/{n}/fader`
  never appears; the same goes for solo, where the only addresses are the
  4205 `/mix/{in|pb}/{src}/{dst}/solo`, one per matrix cell. An output is
  the exception: it has `/output/{n}/volume`, and no solo at all, because
  on the hardware outputs row TotalMix shows CUE in that position.
- **Pan is `balpan` and runs −1…+1**, not `pan` over ±100.
- **An output's `groupflags` says which groups it is in.** Bit 0 is the global mute,
  bits 1–4 are mute groups 1–4, bits 6–9 solo groups 1–4, bits 12–15 fader groups 1–4, and bit 16 the free
  shift-click group. A source has one per submix instead, at
  `/mix/{in|pb}/{source}/{destination}/groupflags`.
- **`/mutegroup/{n}`, `/sologroup/{n}` and `/fadergroup/{n}` are the groups'
  own switches.** Turning one on does not change its members' own mute or solo.

Classic layout: `/1/busInput`, `/1/busPlayback`, `/1/busOutput` and `/setBankStart`
to navigate, then `/1/volume{slot}`, `/1/mute/1/{slot}`, `/1/solo/1/{slot}` and
`/1/pan{slot}` for the eight (or however many) faders in view, with
`/1/level{slot}Left` and `/1/level{slot}Right` coming back as meters.

RME's own table is in
[globalosc_protocol_b2.zip](https://www.rme-audio.de/downloads/globalosc_protocol_b2.zip).
If a control does not respond, watch the real traffic with an OSC monitor such as Protokol, then use
`POST /api/totalmix/osc` or the console's Raw tab to try the address. The
`channel_base` setting exists for builds that number channels from 1 rather
than 0.

### Never poll by sending a bare address

TotalMix treats an address with no arguments as a write of `1.0`, not as a query.
RMEdiy refuses to send one. Current values come from the feedback stream instead:
tick **Send changes** and **Send status**, and state fills in as TotalMix reports
it. RMEdiy also sends `/sendall` when it connects, which makes TotalMix send
everything, so it does not matter which of the two started first.

### Offline detection

If no OSC feedback arrives for `offline_after` seconds, the mixer reads as
offline — which is how a sleeping TotalMix host shows up. The console switches
the TotalMix tile to "no reply" and the Home Assistant connectivity sensor turns
off, so automations can wake the host (or hold off) instead of writing into the
void.

## Meter responsiveness, and what to expect

The short version: **two settings in TotalMix decide this, and both ship in
the wrong position.** Get them right and a channel updates about twenty times
a second; leave either one alone and it is nearer three, which is what makes
a meter sit still and then jump. Nothing in RMEdiy is the bottleneck either
way.

### Where the time goes

Measured on a Fireface UFX+ over Global OSC with music playing, with Peak
Hold off and the bandwidth limiter at none:

| | |
| --- | --- |
| Inbound `/level` messages | **736 a second** across the desk |
| **Per channel** | **~21 Hz — one update every ~48 ms** |
| Time with no level arriving | **0%** |
| Hub flush to the browser | every 50 ms (`meter_interval`) |
| Browser paint | 52-54 fps, 0.2-1 ms a frame, no long frames |

With either setting left on, the same rig gives 2.7-3.3 Hz per channel and
the stream is absent about 68% of the time, in stalls of roughly two seconds.

You can watch this yourself: `GET /api/totalmix/status` reports
`level_messages` and `messages`, and `GET /api/console/stats` reports what the
open pages are actually doing - frame rate, paint cost, dropped frames and
data age. If paint cost is low and `frames_dropped` is 0, the client is not
your problem.

### Two TotalMix settings decide how the meters feel

Both are in **Options -> Settings -> OSC**, and each one throttles the meters
on its own, so both have to be right:

- **Peak Hold** — untick it.
- **Bandwidth limitation** — set it to *none*.

Measured on one output with music playing, every combination:

| | limiter at 500 kB/s | limiter at none |
| --- | --- | --- |
| **Peak Hold on** | - | 2.7 Hz, decay 2.2 dB/s |
| **Peak Hold off** | 3.3 Hz | **20.8 Hz, decay 16.2 dB/s** |

Either one left on holds the rate near 3 Hz, and no client setting can
recover from that. With both off a UFX+ sends about 20 updates a second per
channel and 736 messages a second across the whole desk, with no gaps at all;
with either on, the stream stops for about two seconds at a time, which is
what makes a meter look frozen and then jump.

Peak Hold also changes what the number means, not just how often it arrives.
With it on the level falls at about 2 dB/s - 20 dB takes nearly nine seconds,
so the bar barely moves. With it off the same signal falls 20 dB in 1.2 s,
which is an ordinary peak-meter ballistic.

One neighbouring setting, so you do not have to try it: **Send Peak Level
Data** is not a peak-versus-average choice. It is the master switch for level
messages - unticked, the meters stop completely.

**"Responsive for a few seconds, then it lags" is the connect burst.**
TotalMix dumps its entire state when the remote controller is enabled, which
feels immediate, and then settles to its normal rate. Nothing is degrading.

**Running several OSC remote slots does not help.** TotalMix allows four, and
feeding RMEdiy from more than one is a natural idea. Every slot receives an
identical stream - measured at exactly the same message count and the same
gaps on three slots at once - and running three instead of one dropped the
total from 90 to 68 messages a second.

### What the settings do

Everything below is in the gear on the Signal panel and is stored per browser,
so two people watching the same RMEdiy can disagree about how their meters
behave. None of it touches the hardware.

**Ballistics** — the five numbers that decide how a bar moves between updates.
There are Fast, Standard and Slow presets if you do not want to think about
them. Two more fall like a broadcaster's peak meter after IEC 60268-10: DIN, 20 dB in
1.7 s, and BBC and EBU, 24 dB in 2.8 s. Only the fall is copied. Those meters rise slowly and
so do not show the shortest peaks, and here you see them.

The two settings "without RMS" do nothing while TotalMix sends its own, averaged over 200 ms.
The sheet says which of the two you have now.

| Setting | What it does |
| --- | --- |
| Peak attack | How fast the bar rises. Deliberately not instant: an instant rise makes the bar sit still for five frames and then jump, which reads as lag even though the paint loop is healthy |
| Peak release | How fast it falls, in dB per second |
| Dorrough smoothing without RMS | Smoothing of the Dorrough's bar, in the dB domain |
| Needle speed without RMS | The needle's time constant, for two thirds of a step. A hardware VU shows 99% of a tone after 300 ms, which is 65 ms here |
| VU dial | Studio, in dBFS: a lit yellow face with the scale from your floor to 0. Studio, hardware VU scale: -20 to +3, where 0 VU is the reference level. Music mastered loud sits at its right stop. Theme colours: the plain dial. The figure under each is in dBFS |
| Peak fall rate | How fast a held peak slides once its hold expires |

**Scale and readout**

| Setting | What it does |
| --- | --- |
| Floor | Bottom of the scale: -40, -60 or -90 dB. All three faces agree on it |
| Auto scale | Picks the floor from the signal, re-choosing twice a second with a 3 dB deadband so it does not flicker |
| 0 VU reference | Alignment in dBFS: -14, -18 (EBU) or -20 (SMPTE) |
| Peak hold, and hold time | Whether a peak is held, and for how long |
| Numeric readout | The dB figure beside each meter |
| LFE trim | Added to the LFE for display only, default +10 dB, because it carries a band rather than a full-range mix and otherwise reads as nearly silent |

**Layout**

| Setting | What it does |
| --- | --- |
| Face | Digital ladder, true VU, or Dorrough |
| Dorrough peak gap | With Bar and peak dot, or Fine: how many LEDs stay dark under the peak dot, 0 to 12. The preview shows a steady signal. With the bar alone there is no dot, and one LED under the held peak stays dark |
| Stereo balance | On the VU and the Dorrough: a bar from the centre to the louder side, full at 6 dB. It compares the levels of left and right and needs no audio measurement |
| Phase dots | Off at first. The correlation of each pair whose audio is [measured](#audio-measurement), on the VU, on the Dorrough and beside the level balance |
| Orientation | Upright or horizontal, for the digital and Dorrough faces |
| Columns | 0 fits them to the width |

### If it still feels slow

In order of how often it is the answer:

1. **Check you are not looking at a stale page.** A browser running an old
   copy of the renderer is indistinguishable from a slow one. `GET
   /api/console/stats` returns `asset_version`, `stale_pages` and
   `cached_pages` — **both counts must be 0** before anything else it says
   means much. A hard reload (ctrl-shift-R) is the fix.
2. **Check the bandwidth limiter is off**, per above. It is the usual answer.
3. **Try the Fast ballistics preset.** It will not make data arrive sooner,
   but it will stop the display lagging behind data that has already arrived.
4. **Read `/api/console/stats`.** If the frame rate is near 60 and paint cost
   is around a millisecond, the renderer is not the constraint and no amount
   of CPU will change it.

## Converters on a MIDI cable

RME's interfaces carry MIDI inside MADI, so a converter on a MADI cable is found
without any settings. One connected with MIDI cables is on some other MIDI
port, and RMEdiy sends nothing to ports that are not RME's until you name them:

```yaml
madi:
  ports: ["UM-ONE"]   # part of the port's name is enough
```

Restart RMEdiy, then press Rescan MADI on the Hardware page. The unit's own remote
setting has to be on MIDI, or on the MADI or option card when it is reached that
way.

## Converters on the network

The 12Mic, 12Mic-D, AVB Tool, M-32 AD and DA Pro, M-1610 Pro and M-1620 Pro can be read
over the network. Write their addresses under **Converters on the network** in Setup, or
in `config.yaml`, and restart RMEdiy:

```yaml
network:
  units: ["avbtool.local", "172.20.0.1"]
```

The unit shows its address under Info, and its HTTP remote has to be on. Connected with
USB it is always 172.20.0.1. Its page shows clock, lock, inputs, routing and power
supplies, and has the settings that are safe to change from here: gain is shown only,
and presets, streams and routing stay in RME's own web remote. RME's protocol has no
password, so anyone on that network can change the unit without RMEdiy too.

This follows RME's manuals. It has not been tried on a unit yet.

## Adding an ADI-8 QS to a MADI rig

Everything below is from RME's own manuals: the ADI-8 QS guide (version 1.6,
chapters 9.5-9.8 and 12.3) and the ADI-6432 guide (version 1.7, chapters
12.1 and 13.4). Where something is deduced rather than stated, it says so.

### The one thing that decides the cabling

**The ADI-8 QS passes MADI through. The ADI-6432 does not.**

With the optional I64 MADI Card the ADI-8 QS has a *through input*: it takes
64 channels in, replaces one block of eight with its own converters, and
sends all 64 out again. That is what lets several of them sit in series -
RME allow up to eight, and "all 64 combined channels are available at the
last device's output".

The ADI-6432 is a converter, not a repeater. Its MADI output carries its 32
AES inputs; whatever arrived at its MADI input left through the AES outputs
and does not come back. So you cannot put an ADI-6432 in the middle of a
chain of ADI-8 QS and expect the chain to survive it.

The ADI-6432 manual also says *"The MIDI input signal will never be
transferred directly from MADI to MADI."* **Do not build an argument on that
sentence without testing it.** A whole section of this guide used to, and the
rig contradicts it: with the ring closed through the 6432, a request sent from
the UFX+ comes back round and both converters answer. Whatever the sentence
describes, it is not "a 6432 in the ring makes the far side unreachable".

### The cabling for a UFX+, an ADI-6432 and an ADI-8 QS

MADI is point to point and one direction per cable, so three units is a
ring, not a line. Put the ADI-8 QS on the leg that returns to the UFX+:

```
UFX+ MADI OUT ───────────► ADI-6432 MADI IN     (TotalMix out to 32 AES outputs)
ADI-6432 MADI OUT ───────► ADI-8 QS MADI IN     (the 6432's 32 AES inputs)
ADI-8 QS MADI OUT ───────► UFX+ MADI IN         (the same 64, with 8 replaced)
```

The UFX+ then records the 6432's AES inputs *and* the ADI-8 QS's eight
analog inputs, and the ADI-8 QS is the last unit before the UFX+, so its
remote control works.

The cost is the point of the design and is worth being clear about: the
ADI-8 QS **replaces** its eight channels rather than adding them. Eight of
the 6432's AES inputs do not reach the UFX+. Pick the block you are not
using - see the ID table below.

### What actually stops the converters answering

This is the part that cost a long session, so it is worth reading before
touching cables. Two things stop a MADI converter answering, and **neither of
them is the order of the ring**.

**The model id has to be right.** RMEdiy had the ADI-8 QS at `0x65`, guessed
from the Premium Line block the ADI-6432 (`0x63`) and ADI-648 (`0x64`) sit in.
Its real id is **`0x41`**, published in chapter 19.1 of its own manual. A
request addressed to a model nothing recognises produces no error and no
reply - it is indistinguishable from an unplugged cable, a dead port or a
converter that is switched off. Three sweeps found nothing and the cabling got
the blame.

**The ADI-8 QS REMOTE setting has to be OPTN alone.** The front-panel REMOTE
button selects where the unit listens for remote control: AES, MIDI or OPTN
(the Option slot - the I64 MADI card on this rig). With more than one selected
the unit does not answer over MADI. Setting it to OPTN only is what finally
brought it up. The unit does not report this key, so the OPTN lamp on the
Hardware page is lit when the unit answers over MADI. Nothing on the panel suggests the combination is a problem.

Once both were right, a single scan found both converters on `UFX+ MIDI Port
3`: the ADI-6432 at model `0x63` device 0, and the ADI-8 QS at model `0x41`
device 4.

### The order of the ring, as measured

The working arrangement on this rig is:

```
UFX+ MADI OUT ───────────► ADI-8 QS MADI IN
ADI-8 QS MADI OUT ───────► ADI-6432 MADI IN
ADI-6432 MADI OUT ───────► UFX+ MADI IN
```

Both converters answer remote requests this way round. An earlier version of
this guide said this order could not work and recommended the reverse; that
was reasoning from the manual sentence above rather than from a measurement,
and it was wrong.

What does still follow from the hardware, and is worth keeping in mind:

- The ADI-8 QS **replaces** its eight channels rather than adding them, so
  eight of whatever passes through it does not reach the far end. Pick a
  block you are not using - see the ID table below.
- The ADI-6432 is a converter, not a repeater: its MADI output carries its
  own 32 AES inputs. What the UFX+ receives on the return leg is the 6432's
  AES inputs, not the 8 QS's analog inputs.
- So **healthy meters prove nothing about the remote-control path.** Audio
  arriving at the UFX+ and converters answering MIDI are two separate
  questions, which is most of why this was hard to place.
- If you want the ADI-8 QS's AD inputs in TotalMix as well, the ADI-6432
  manual's AES Inserter (chapter 13.4) is the answer: loop that block of the
  6432's AES outputs back into its AES inputs with ordinary XLR cables.

### ID is the channel block, and it is not just an address

On every other RME unit the ID only separates one device from another for
remote control. With the I64 card fitted it also decides which eight MADI
channels the unit occupies:

| ID | channels | ID | channels |
| --- | --- | --- | --- |
| 1 | 1-8 | 5 | 33-40 |
| 2 | 9-16 | 6 | 41-48 |
| 3 | 17-24 | 7 | 49-56 |
| 4 | 25-32 | 8 | 57-64 |

**Avoid ID 7 unless you have tested it.** Channels 49-56 include channel 56,
and channel 56's user bit is where both the ADI-6432 and the ADI-8 QS carry
MIDI inside MADI (channel 28 in 96k frame mode). Neither manual says what
happens to that user bit when the ADI-8 QS replaces the block, so whether ID
7 disturbs remote control is **unverified** - this is deduced from the two
manuals agreeing on the channel, not stated by either. ID 8 avoids the
question.

With several ADI-8 QS, **Auto ID** does the assignment: set it to On at the
first device in the chain and the rest become slaves with consecutive IDs.

### Three settings people miss

**Delay Compensation has to be switched on in every unit, by hand.** Each
ADI-8 QS's MADI I/O costs 3 samples, 6 at Double Speed and 12 at Quad, so
without it the earlier units in a chain arrive late. The manual's own
warning: *"Delay Compensation has to be activated manually in each unit!"*

**Channel format follows the input.** The I64 card defaults to 56-channel
and switches to 64 as soon as it sees a 64-channel input or is set to ID 8.
96k frame also follows the input automatically and cannot be forced, so the
card is not a 48k/96k converter.

**There are fewer slots at high rates.** At Double Speed no more than four
ADI-8 QS can run in series, at Quad Speed no more than two.

### Clock

One master, everything else following the stream. The usual arrangement here
is the UFX+ as master, the ADI-6432 set to MADI in its clock section, and
the ADI-8 QS taking its clock from the MADI input (Clock section, OPTN -
the manual notes the MADI input "will operate as an optional clock source
... as well as a through input"). RME do not name a recommended master for a
mixed chain, so this follows the general rule that the unit feeding the ring
holds the clock.

### What RMEdiy does with it

Nothing needs configuring. The ADI-8 QS is model `0x41`, and the startup pass
asks every known model, so once the unit is on the MADI line with its remote set
to OPTN it turns up on the Hardware page by itself, with its settings, lock lamps and
meters.

## A worked example

This is the rig RMEdiy is developed against, given as a concrete case rather
than an ideal one. Everything hangs off a single Windows PC over USB.

```
  ADI-2 Pro FS R BE ──USB──┐
                           │          ┌─ web console          :3333
   Fireface UFX+ ────USB────┤          ├─ REST + /ws
         │                 │          │
         │          Windows PC ───────┼─ Home Assistant   (local push)
         │        driver, TotalMix FX │
         │        RMEdiy, SignalRGB   └─ SignalRGB ──► meter colour
         │                 │
   MADI optical            │
         │                 │
    ADI-6432 ──────────────┘
    (MIDI embedded in the MADI stream,
     surfacing on UFX+ MIDI Port 3)
```

Three devices, three transports, one server:

| Device | Reached by | Shows up as |
| --- | --- | --- |
| ADI-2 Pro FS R Black Edition | MIDI SysEx, device id `0x72` | `adi2` |
| Fireface UFX+ | TotalMix FX Global OSC, 196 channels | `totalmix-1` |
| ADI-6432 | MIDI over MADI, model `0x63` on UFX+ Port 3 | `madi-99-0` |

All three appear in the device rail along the top of the console. Nothing
about this is configured by hand: the ADI-2 is found from its MIDI port name,
TotalMix channels are discovered from the OSC traffic, and the MADI converter
is found by a broadcast at startup.

**The ADI-2 Pro variant does not matter.** Pro, FS, FS R and FS R Black
Edition all answer on device id `0x72` and share one MIDI implementation, and
RME's driver names the port "ADI-2 Pro Midi Port 1" for all of them. The DAC
and the 2/4 Pro SE are the models that genuinely differ.

**The ADI-6432 needs the MADI cable carrying MIDI**, which RME embed in the
MADI stream as channel 56 user data. On a UFX+ that arrives on MIDI Port 3
(optical) or Port 4 (coaxial). Nothing has to be enabled in TotalMix for this;
if `GET /api/midi/madi` reports nothing, press Scan in the console for the
full device-id sweep, which covers a unit whose MIDI Remote offset has been
moved off its default.

A note on the config here: `device.server.ip` is `0.0.0.0` so Home Assistant
on another host can reach the API, and an API key is set because of that.
TotalMix and RMEdiy are on the same machine, so `totalmix.host` is loopback —
the next section covers splitting them.

## Running RMEdiy away from the machine the hardware is plugged into

RMEdiy does not have to run on the PC the ADI-2 and the interface are
connected to. It can live on a Linux box or a VM and reach both across the
network. This is worth doing: the console and the Home Assistant entities then
survive a desktop reboot, and nothing about RMEdiy depends on anyone being
logged in.

What it does **not** do is make the PC optional. Read the limits below before
building around it.

```
      ADI-2 ──USB──┐                                   ┌── web console
                   │                                   │
   interface ──USB─┤   Windows PC   ═══ network ═══   RMEdiy ──┼── REST + /ws
                   │   (driver,                       (Linux    │
                   │    TotalMix FX,                   box/VM)  └── Home Assistant
                   └─   RTP-MIDI relay)
```

### TotalMix: nothing to add, it already works

TotalMix FX speaks OSC over UDP, so it is network-transparent by nature.
RMEdiy's listener binds every interface, and the host it sends to is a config
value, so the two only have to be able to reach each other.

On the Linux box, point RMEdiy at the PC:

```yaml
totalmix:
  enabled: true
  host: 192.168.1.50       # the Windows PC
  port: 7001            # the port TotalMix listens on
  listen_port: 9001     # the port RMEdiy listens on, on this box
```

In TotalMix's OSC settings, set the remote controller's *Remote Address* to the
Linux box and its port to the `listen_port` above, then tick *In Use*. Nothing
else changes; this is the same configuration as a local setup with a different
address in it.

Open `listen_port/udp` on the Linux box's firewall. Note that the OSC listener
cannot authenticate — TotalMix does not offer a way — so anything that can
reach that port can write to RMEdiy's state. Keep it on a trusted segment, and
see `max_controls` in the configuration section for the bound on what a hostile
sender can make RMEdiy retain.

### ADI-2: needs MIDI across the network, which means RTP-MIDI

The ADI-2's control surface is MIDI SysEx, and the only thing holding that port
is the PC it is plugged into. There is no network MIDI inside the unit, so
something on the PC has to relay it:

- **Windows:** Tobias Erichsen's rtpMIDI, which exposes the ADI-2's port as an
  RTP-MIDI session.
- **Linux:** `rtpmidid`, which joins that session and presents it as an ALSA
  sequencer port.

RMEdiy then opens the ALSA port like any other. One wrinkle: port auto-detection
matches the model name in the port's title, and an RTP session is named after
the session, not after "ADI-2 Pro". So either pin the ports by number —

```yaml
adi:
  midi_port_in: 2
  midi_port_out: 1
```

— or leave them at `-1` and let the SysEx probe find it, which sweeps the known
device ids and matches on the reply rather than on the name.

Use `GET /api/adi/discover` to see what ports RMEdiy can see, and confirm the
numbers before pinning them; they can move between reboots, which is what the
`auto` flag is for.

### What this does not solve

**The PC is still the USB host, and both paths die when it sleeps.** TotalMix
*is* a Windows application, so there is no OSC without it; and the RTP-MIDI
relay runs on the same machine, so the MIDI bridge goes with it. Moving RMEdiy
off the PC makes RMEdiy independent of the desktop session. It does not make it
independent of the desktop.

If what you want is state while the PC is asleep, the options are the ones in
AGENTS.md §2, and they involve giving something up:

| | What you get | What it costs |
| --- | --- | --- |
| This topology | Full control and state while the PC is awake; RMEdiy survives reboots and logouts | Nothing works while the PC sleeps |
| Linux box as USB host, via oscmix | Full state at all times | Windows loses the RME driver and TotalMix for that unit |
| Add a DIN MIDI cable to the Linux box | Main volume may survive the PC sleeping | Volume only, and whether a sleeping USB host counts as "offline" is still unverified |

**Screen-capture colour sync will not work**, because a headless box has no
screen to sample. This is expected rather than broken: the default build does
not contain the capture code at all. SignalRGB still works — it runs on the PC
and pushes a colour to RMEdiy over HTTP, which is happy to cross hosts; set the
device's address to the Linux box and give it the API key.

**Latency is not a concern.** OSC over a LAN adds well under a millisecond
against a source that updates each channel 1.5–4 times a second, and RTP-MIDI
adds a few milliseconds to a parameter write nobody can perceive. Measurements
are in AGENTS.md if you want the numbers.

## Web console

- **Overview** — ADI-2, TotalMix, meter and server tiles, main out fader, ADI-2
  meter colours, and a signal panel. The gear on that panel opens the meter
  settings: orientation, columns, auto scale, floor, 0 VU reference, peak hold
  and its hold time, the numeric readout, and the five ballistics constants with
  Fast/Standard/Slow presets. These are display choices and live in the browser
  under `localStorage` key `rmediy.meterOpts`, not in `config.yaml`, so two
  people watching the same RMEdiy can disagree about them.
  **Devices** chooses which units the panel shows. An ADI-8 QS sends a band, not a
  level, so its channels always show its eight steps: as a row with the Digital face, as a dial among needles, as a ladder among Dorroughs. An ADI-2 and an ADI-6432 send no level.
- **Mixer** — TotalMix's three rows: hardware in, software playback, hardware
  out. A row folds from its header. Click an output to
  choose its submix; the two rows above then light the channels that feed it,
  and the chosen output is marked distinctly from the sources. An output the
  matrix never names as a destination is marked unselectable rather than
  offering a click that does nothing. The EQ button beside a fader opens that
  channel's processing: three EQ bands over a live curve whose points can be dragged, a low cut, a
  compressor and expander, auto level, and on an output a nine-band room EQ.
  A control TotalMix has not published for that channel is not drawn, so a
  playback channel shows the handful it really has rather than a page of
  disabled boxes. The ⤢ button there, or "All settings" in the channel's ⋯ menu,
  shows everything on one sheet. "Pin to the start of the row" in the same menu
  keeps a channel in view while the rest of the row scrolls.
  The blocks in the right-hand column can be dragged by their headings into the
  order you want, or moved with Alt and an arrow key. "Usual order" puts them back.
- **Search** (Ctrl+K, on every page) — finds pages, channels, devices, dashboards
  and settings, and shows what each is set to. It knows other words, so
  "phantom" finds 48V, and answers for the desk as it is: "muted", "soloed",
  "clipping", "playing", "48V", "EQ on" or "feeds main". It goes to things and
  never changes them.
- **Meters** — a meter bridge over every channel, with a selectable floor and
  peak hold. Beside it the session: the highest level of each channel, every time
  one reached full scale, and every time one passed a level you choose, as a list,
  a message or a browser notification. Click a channel to give it its own level
  and label and to see its peaks over up to an hour. All of this is counted from
  when the page was opened, and only while it is open. **Report** puts the units and what
  they report, the chosen speakers, the channels in use and these levels on a page to print or
  save as PDF. **Watched** is different:
  RMEdiy keeps it with no page open. It tells you when a channel has been silent for a
  time, when its average has been over a level for a time, or when two channels have
  drifted apart by a number of dB. The last two need TotalMix's RMS. Each is a sensor in Home Assistant, and Setup lists when it began and ended.
  Three faces: digital ladder, true VU, and Dorrough, a bar with a floating peak.
- **Surround** — a polar scope and a per-speaker meter grid. The dot shows
  where the levels lean: in the centre when all speakers are equal, with a trail of
  the last six seconds. With TotalMix's RMS the filled area is the average and the
  line the peaks. The scale follows the level, and the rings carry their dB. The
  meter settings can turn off the dot, the trail and the moving scale, and turn on a red
  circle for the level of all speakers together, without the sub. Stereo and mono are
  told apart from how TotalMix addresses the channel in the send matrix, not from
  its name; each channel carries an ST badge that overrides the guess. The LFE has
  its own display offset, since it carries a band rather than a full-range mix.
- **ADI-2** — generated parameters with live values, filterable by address.
- **Presets** in the heading of a channel's EQ, dynamics and Room EQ, and of the reverb
  and echo, load a preset stored in TotalMix. **Layouts** under Whole desk loads one of
  its channel layouts. Undo here does not cover either.
- **EQ** — the ADI-2's bands, with real frequency and gain scaling.
- **OSC** — arbitrary OSC and SysEx, with a feed of what was sent and a
  diagnostics ring tagging what RMEdiy made of each inbound address. Anything
  tagged `unmatched` is an address this build ignores.
- **Dash** — a layout editor, and as many named dashboards as you want. See
  [Dashboards](#dashboards-build-a-page-per-job) below.
- **Device** — the device rail and per-device state. For a TotalMix host that is
  the control room (dim, mono, speaker B, talkback and the rest), the monitoring
  assignments, the global mute and solo, the four fader/mute/solo groups, the
  reverb and echo, the eight snapshots and DURec.
- **Setup** — the config form, MIDI ports by name, a Detect button, and a
  TotalMix checklist. Saving writes `config.yaml`; restart for MIDI, OSC, host
  or port changes.

The console keeps one websocket open for state and uses REST for control, so a
dropped socket costs live updates but never control. The API key is remembered in
the browser's local storage.

### Correcting a speaker with REW

You need [REW](https://www.roomeqwizard.com/) 5.40 or later, a measurement
microphone, and REW on the same computer as RMEdiy, because REW's API only
answers there. The free version is enough.

1. Plug in the microphone, then start REW. In its Preferences, API, start the
   server.
2. Open **Room correction** and choose the speaker. **Measure with REW** under an
   output's Room EQ on the mixer opens the same page. *REW* shows what REW reports
   about itself, and *Ready to measure* lists what would spoil a sweep.
3. Press **Prepare**. It chooses the microphone and its calibration file in REW,
   switches the Room EQ off, and has REW play through a free playback pair that is
   sent to this speaker only. Calibration files are looked for in Downloads,
   Documents and Desktop. Use the 90deg file if the microphone points at the
   ceiling.
4. Stop any music and press **Measure** in REW. The filters are worked out as soon
   as the measurement is there. To change the range or the highest boost, edit
   them and press **Calculate**. The range starts at the output's low cut if that
   is on. Correction is most useful below about 300 Hz, where the room decides
   what you hear. The target is the one set in REW unless you choose flat or a
   bass that rises below a frequency.
5. Look at the filters and the predicted curve, then press **Write to Room EQ**.
6. Measure again without moving the microphone or changing the volume. The new
   curve and its distance from the target appear beside the first.

A pair is refused while either of its sides plays, and so is a speaker whose routing
TotalMix has not sent completely. Only one page can measure at a time. Another one is
told so, and can take over.

Leaving the page, or closing it, puts the routing and REW's output back. If the
browser crashes, RMEdiy does it after two and a half minutes. Outputs linked in
TotalMix play the sweep too, and the page names them.

REW's own sweep level can only be changed in REW, so the level you choose is made
by lowering the send in TotalMix. The free pair is an analogue one of a Fireface
whose Windows device and TotalMix name agree, such as "Analog (11+12)" and
"PH 11/12". Without one, route REW's sound to the speaker yourself.

**Undo** puts back the bands and the Room EQ switch as they were before the first
write, also after leaving the page. A narrow dip usually stays: it comes from
reflections that cancel, and boosting there mostly costs headroom.

*Measurements in REW* lists every measurement. Tick up to four to lay them over the
graph, for example the same speaker from other seats. Point at the graph to read
the levels, and choose *Bass* for a closer look below 500 Hz. The speaker's Room EQ
is at the foot of the page, with the same controls as in the mixer.

The room simulator's curve uses the room size and positions entered in REW. It is
moved to the measured level, so compare its shape and not its height.

### On a phone

The pages are in a bar at the bottom; **More** lists the rest, and every channel.
The Overview begins with one large volume, with mute, dim and 1 dB steps. Swipe it
sideways for the next one, and choose which ones there are under Choose controls.
A swipe along a mixer row stops on a whole channel.

Use the browser's **Add to Home Screen** to open RMEdiy like an app. On Android a
full app install needs https; over plain http you get a shortcut. **Setup, This
browser, Keep the screen on** also needs https, or the computer RMEdiy runs on.

## Dashboards: build a page per job

The **Dash** tab is a layout editor, not a fixed page. You can keep several
named dashboards and switch between them from the toolbar — one watching an
AV receiver's eight surround returns with the scope beside them, another
watching the two main outputs, a third with nothing but an EQ curve.

**New**, **Rename**, **Duplicate** and **Delete** manage the dashboards
themselves. **Add element** puts something on the current one:

| Element | What it shows |
| --- | --- |
| Meter wall | the channels you pick, in the order you pick them |
| Signal wall | whatever is above the floor, or one bus |
| Main Out | the main output pair |
| Surround scope | the radial outline |
| Volume and mute | one volume with mute, dim and 1 dB steps, for any output, input or playback |
| Quick mix | a few channels with meter, fader, mute and solo, in the mix you choose. The line under a source names that mix. Without a choice it shows your favourites, or what is playing into that mix. Drag a name to move a channel, or use the arrows in Options. A pair shows its stereo balance under its two figures; Options turns that off |
| Hardware picture | a unit's front, back or both, with its lamps and displays live. An ADI-2 sends no levels, so its display shows the channel that feeds it, which you choose under the picture |
| Control room | mute all, dim, mono, speaker B, talkback, external in and mute FX, as far as TotalMix reports them |
| Snapshots and scenes | loads a TotalMix snapshot or recalls a saved scene |
| PC lighting | Also on the Overview under Lighting, and in Setup. SignalRGB: effect, brightness, on and off, and its layout. Drag ADI-2 to choose which part of the picture colours its meters. The other devices, with their fans and strips, are shown to aim by, in a colour for each kind. Tick Move other devices too and the keyboard, mouse, memory and coolers can be dragged as well. Fans and strips are moved in SignalRGB, which takes no new place for them from outside. The dots are the lights. Those of the ADI-2 have the colours they get now; SignalRGB reports none of the others. Needs SignalRGB on the same computer, and its local API, which needs a Pro account |
| Equipment | which devices answer, and what dropped out or came back |
| Surround meters | the surround bed as meter faces |
| EQ curve | one channel's EQ |
| Loudness | average, dynamics, and where measured LUFS and true peak, and how channels differ |
| Analyser | one channel or pair: peaks and average over time, balance, highest level, headroom and dynamics |
| Stereo balance | how far apart two sides are, now and over time. **Watch it** makes a watch of it |
| Activity | every channel's level over the last minutes, as colours. Hold it, point at it, or save it as CSV |
| Global level meter | every channel of the desk at once |
| Highest levels | the highest level of each channel since the page was opened |
| Signal path | the way from a source to an output as a block diagram |
| Block diagram | what is inside one of your units, with its settings and levels |
| Spectrum, Spectrum analyser, Spectrogram, Phase | from the [audio measurement](#audio-measurement) |
| ADI-2 status | clock, settings read, last reply and last change |
| Note | a heading and a line of text |

**Monitor control** has three layouts. Compact puts an output's volume, mute, meter and figures in
one column, Grouped has all controls beside all meters, and By output gives each a large card.

All of these can go on the Overview too. **Customise** at the top of that page opens
the same **Add element**, dragging and Options, and hides the parts you do not use, such
as the lighting. These cards are not one of the dashboards.

The server keeps the levels of the last 30 minutes in memory, one value a second, so
Analyser, Stereo balance and Activity show the past as soon as they are opened. A
restart of RMEdiy clears it. The averages need TotalMix's RMS.

**Edit layout** lets you drag a card by its title, drag its corner to resize it,
remove it, and open its **Options**. There you can give the card a name. A
surround card can have its own layout and channels: choose hardware inputs,
playback or outputs and the first channel, or a channel for each speaker. So one
scope can show the inputs and another the outputs; a card left alone follows the
Surround page. Surround meters and Channel
difference can take their speakers from a scope on the same dashboard, so each
group is set up once. Options is also where a meter wall is told
*which* meters — a filter box over a tick list of every channel the device
reports, numbered in the order they will be drawn, plus the meter face and the
column count for that card alone.

Dashboards live in this browser under `localStorage` key `rmediy.dashboards`,
because they are display choices — two people watching the same RMEdiy should
be able to build different pages. An existing single-page layout under the old
`rmediy.dash` key is migrated on first load.

**Copy link** puts the whole dashboard in the URL, so you can open it on
another machine or send it to someone. **Copy embed link** is the same with
`embed=1`, which drops the header and the tabs; that is the one to point a Home
Assistant Webpage card at. The link carries the layout itself rather than a
reference to it, because a dashboard id means nothing in somebody else's
browser.

A link wins over what is saved locally, so a shared dashboard opens as the
sender built it. The moment you change anything, the link's query is dropped
from the address bar — otherwise the next reload would read it again and throw
away the edit.

The older `?panels=scope,faces` form still works and loads as a single
dashboard.

## REST API

Reads:

```bash
curl http://localhost:3333/api/status
curl http://localhost:3333/api/config
curl http://localhost:3333/api/midi/ports
curl http://localhost:3333/api/adi/status
curl http://localhost:3333/api/adi/parameters
curl http://localhost:3333/api/totalmix/status
curl http://localhost:3333/api/totalmix/channels
curl http://localhost:3333/api/totalmix/meters
curl http://localhost:3333/api/totalmix/sends      # the routing matrix
curl http://localhost:3333/api/totalmix/controls   # every address the device reports
curl http://localhost:3333/api/totalmix/osc/log    # what arrived, and how it was read
curl http://localhost:3333/api/adi/model           # units, scale, options, EQ band grouping
curl http://localhost:3333/api/adi/metercolor      # meter colour and screen-sync state
```

`/api/totalmix/controls` is the one to reach for when something has no named
endpoint. RMEdiy mirrors every OSC address TotalMix reports, so whatever the
mixer sends can be read there and written back through `/api/totalmix/control`
— that is what makes the whole mixer reachable over the network rather than
only the parts with a dedicated route.

Writes in real units (API key required):

```bash
# Any mirrored OSC address, typed from what the device last reported
curl -X POST http://localhost:3333/api/totalmix/control \
  -H "Content-Type: application/json" -H "X-RMEdiy-Key: change-me" \
  -d '{"address":"/mix/in/0/52/fader","value":-6}'

# An ADI-2 parameter in dB or Hz instead of raw wire values
curl -X POST http://localhost:3333/api/adi/value \
  -H "Content-Type: application/json" -H "X-RMEdiy-Key: change-me" \
  -d '{"address":7,"index":5,"value":120}'

# Meter colour screen sync
curl -X POST http://localhost:3333/api/adi/metercolor/sync \
  -H "Content-Type: application/json" -H "X-RMEdiy-Key: change-me" \
  -d '{"enabled":true}'
```

Writes (API key required):

```bash
curl -X POST http://localhost:3333/api/adi/set \
  -H "Content-Type: application/json" -H "X-RMEdiy-Key: change-me" \
  -d '{"channel":9,"param":12,"value":-100}'

curl -X POST http://localhost:3333/api/totalmix/channel/0/level \
  -H "Content-Type: application/json" -H "X-RMEdiy-Key: change-me" \
  -d '{"value":-12}'

curl -X POST http://localhost:3333/api/totalmix/channel/0/mute \
  -H "Content-Type: application/json" -H "X-RMEdiy-Key: change-me" \
  -d '{"value":true}'

curl -X POST http://localhost:3333/api/totalmix/master/level \
  -H "Content-Type: application/json" -H "X-RMEdiy-Key: change-me" \
  -d '{"value":-3}'

# Route input 1 to hardware output 3 at -6 dB
curl -X POST http://localhost:3333/api/totalmix/mix/in/0/2 \
  -H "Content-Type: application/json" -H "X-RMEdiy-Key: change-me" \
  -d '{"value":-6}'

curl -X POST http://localhost:3333/api/totalmix/osc \
  -H "Content-Type: application/json" -H "X-RMEdiy-Key: change-me" \
  -d '{"address":"/controlroom/dim","args":[1.0]}'
```

Raw OSC JSON numbers are sent as floats. For integers, use a typed argument:

```json
{"address":"/input/0/mute","args":[{"type":"int","value":1}]}
```

Channel ids: inputs from `0`, software playback from `500`, hardware outputs from
`1000`, classic-mode submixes from `2000`. Each channel also carries a `key` like
`in/3`, which is what meter values are keyed by.

Legacy endpoints still work:

```bash
curl http://localhost:3333/status
curl http://localhost:3333/settings/all
curl http://localhost:3333/metercolor/1
curl -X POST http://localhost:3333/set/9/12/-100
```

## Websocket

```text
ws://localhost:3333/ws
```

A snapshot is sent on connect, then updates as they happen. Frames are JSON:

```json
{"type":"meters","data":{"in/0":-22.5,"in/1":-6,"out/0":-0.1},"ts":1766246400000}
```

`type` is one of:

- `status` — the same payload as `/api/status`
- `channels` — the full channel list
- `adi` — ADI-2 parameter values
- `meters` — level values in dBFS, keyed `bus/index`
- `sends` — the submix matrix
- `controls` — every mirrored OSC address and its value

Meter frames are coalesced server side and flushed every `meter_interval`
milliseconds, so a busy mixer costs roughly 20 messages a second rather than one
per OSC packet. Clients that cannot keep up drop frames instead of stalling the
mixer. Writes do not go over the socket; use the REST endpoints.

Connect to `/ws?delta=1` to receive only what changed in the two large topics.
The first `sends` and `controls` frames are complete; after that they arrive as
`sends_patch` and `controls_patch`, holding just the changed entries, and are
merged by `bus/source/destination` and by `address`. A complete frame replaces
what you hold whenever one arrives. Without the parameter, changes to those two
topics are sent whole, at most every two seconds.

## Block diagrams

**Block diagrams** on the Hardware page shows what is inside each unit, after the
drawing in its manual. Each box says what the unit reports about it, and a socket shows
its level where there is one. A lit line has a signal in it. What no unit reports says
"not reported". The colours say what a box is for: analog, digital, computer, effects,
level, routing, or clock and control. A socket's outline is its meter, from -60 to 0 dBFS: the
loudest left channel over the top and the loudest right one along the bottom.

Press a socket for its meters and readings, or a part for its setting in the mixer, the
EQ or the ADI-2 page. An ADI-2 Pro is joined differently in each Basic Mode, so there is
a drawing for each; signals are shown only in the one that is set. An interface has one
drawing for its sockets and one for the way through TotalMix, with the effects in their
order, EQ+D for Record and Loopback.

There are drawings for the ADI-2 Pro, DAC and 2/4 Pro SE, the Fireface UFX+, UFX II, UCX,
UCX II and 802, the ADI-8 QS, ADI-6432, ADI-642, ADI-648, Micstasy, OctaMic XTC, DMC-842
and the M-16 and M-32. Other interfaces show TotalMix's. Only the ADI-2 Pro, UFX+, ADI-8 QS
and ADI-6432 were compared with a real unit. **Block diagram** is also a card for the dashboards.

## Connections and cables

**Connections** on the Hardware page draws what RMEdiy found, and says under each
link how it knows: detected, measured, or set by you. Pointing at a unit lights the
path from the computer to it.

No unit reports what is plugged into its sockets. Under the map you can note a cable
yourself, from a socket to another socket or to anything with a name, such as a
speaker. It is then marked on the rear panels in a colour of its own, and beside it
stands what the receiving unit reports, such as a lock. The list is kept in
`rmediy-cables.json` beside the state file.

## Named groups

Beside TotalMix's own groups, RMEdiy keeps named ones in `rmediy-groups.json`. Make
one in the mixer's right-hand column and add channels from the ⋯ menu on a channel.

```bash
curl http://localhost:3333/api/groups
curl -X POST http://localhost:3333/api/groups/<id>/act \
  -H "Content-Type: application/json" -H "X-RMEdiy-Key: change-me" -d '{"mute":true}'
```

`{"db":-1,"submix":6}` moves the levels instead, by up to 6 dB at a time. Outputs move
their own level. Inputs and playbacks move their send into the output numbered in
`submix`, counted from 0, and stay where they are without it. When one member
reaches the top the others stop with it, so the balance is kept.

## The ADI-2's EQ and backups

On the EQ page, **A** and **B** hold two versions of an EQ. The one that is not
playing is drawn as a thin line behind the other. **Bypass** switches the bands and
Bass/Treble off together, and pressing it again puts back what was on. **Import
filters** first lists the bands this EQ has, then shows the curve before and after.

**Backups** on the ADI-2 page keeps the unit's settings under a name, in
`rmediy-adi-backups.json` beside the state file, or saves them to a file. **Compare**
shows what a backup would change. Nothing is written until you press Restore, and
volume, mute and dim are left alone unless you include them. A backup only goes back
to the same model.

## Why is there no sound?

Open it from a channel's menu in the mixer, from the connection check on Setup, or
with Ctrl+K. Choose a source and an output. It goes through the signal, mutes, the
send, solo, the output's level, the control room and, where you noted what feeds it,
the ADI-2. They are drawn as a block diagram, with what else feeds the same output
below it. The first thing in the way is named, and pressing a box goes to it. It changes
nothing. It cannot see past the last output, so cables and amplifiers are yours to check.

## Help while you point

Press **?** at the top right, or the H key, and rest the pointer on any part of the page.
A card says in plain words what it does, with a link to the paragraph of RME's manual that
explains it in full. Chrome, Edge and Firefox go to that paragraph and mark it. Other browsers may only
open the page. The controls keep working meanwhile. On a touch screen a tap explains
instead of pressing. Press H again to switch it off.

The pages are those of the Fireface UFX+ manual, and for an ADI-2 those of the connected
model. Other interfaces with TotalMix work the same way, but their manuals have other pages.

## Mouse and keys in the mixer

They work as in TotalMix. **?** shows them on the page.

| | |
| --- | --- |
| Double click or Ctrl+click on a fader | 0 dB, and from 0 dB off. On Trim only 0 dB |
| Double click or Ctrl+click on a pan or gain knob | the middle |
| Double click on another knob, such as a frequency | type the value |
| Shift+click on a pan, with Ctrl as well | hard left, hard right |
| Mouse wheel on a fader, pan or a knob in a channel's panel | moves it, by 0.5 dB on a level |
| Double click or Ctrl+click on a name in the matrix | mutes that whole line |
| Shift+click on a name in the matrix | turns its phase |
| Shift while dragging or turning the wheel | fine steps |
| Shift+click on faders | a temporary group. Moving one moves all by the same number of dB, until **Clear** |
| Ctrl+click on channel names | selects them. Shift+click selects all between two, Esc none. The menu of one then acts on all: favourite, pin, colour, width, mute, groups |
| **Control room** above the outputs | the block at their right, which stays in view. It holds the outputs TotalMix has assigned to its control room, until you tick or drag in others. **As in TotalMix** goes back to those. The button beside it narrows this block only |
| **Always in view** above the inputs and playback | channels that stay at the left of their row while the others scroll |
| Drag a channel by its name | moves it: in its row, into the control room, or among the ones always in view. Selected channels move together |
| Right click on a channel | its menu, with copy, paste and clear for its mix, and copy and paste for its effects |
| Ctrl+click on − or + | narrows or widens this channel and all to its right |
| X | channels or matrix |

In the matrix a click types a level, dragging up or down changes it, and a double click or
Ctrl+click switches a cell between 0 dB and off.

- A step up of more than 12 dB, such as from off to 0 dB, asks for the same click again.
- The wheel moves a fader only when it starts there. Passing over one while scrolling does not.
- The wheel and the double click can be turned off under **This browser** in Setup.

The small **FX** on an input or playback is its send to reverb and echo. The bar under it
is the level. Drag it, or double-click to type. In a low window it shows only while it is open.

One output is always selected, and its mix is what the faders above it show. The mixer opens
with the one you chose last, or with TotalMix's main output.

A narrow channel shows its name, mute, solo and the meter at full size. The fader comes
back with **+**. A small loop beside the + means that loopback is on.

## Trim

A channel has its own level into every output, so making it quieter everywhere takes many
faders. With **T** on an input or playback channel, one fader moves all its open sends by
the same number of dB, as in TotalMix. Closed sends stay closed.

- The fader stands at the highest send. Orange triangles beside it show the others, the
  white one is the output on screen.
- The outputs it moves are marked in the bottom row, and its heading counts them. With
  several channels on Trim these are the ones of the channel you used last.
- **Trim on all channels**, in the mixer's right-hand column, does it for every channel.
- **T** is to the right of the fader. The T key does the same for the channel that has the
  focus.
- Outputs set to **No Trim** in TotalMix are left alone by TotalMix.
- Undo puts every send back where it was, a whole drag at a time.

TotalMix does the moving, over its Network Remote, so this needs the port in Setup and
RMEdiy on the same computer. Which channels are on Trim is kept in your browser. The T
buttons in TotalMix's own window are separate, and TotalMix does not report them.

```bash
curl -X POST http://localhost:3333/api/totalmix/trim -H "X-RMEdiy-Key: change-me" -d '{"channel":"pb/0","by":-3}'
```

## Mute all

**Mute all** in the mixer's control room mutes every output that is not muted yet.
Pressing it again opens those outputs, and leaves the ones you had muted before. It
survives a restart of RMEdiy. Loading a snapshot ends it, because a snapshot sets the
mutes itself.

TotalMix's own **Global Mute** is something else: a master switch for mutes that are
set already. With no mute set it does nothing. It is shown as **TM mute**. While it is off
no mute has an effect, in TotalMix either. The mixer then says so, with a button that
turns it on, and speaker sets are not switched, because they work with mutes. With no mute
set, choosing a speaker set turns it on by itself.

```bash
curl -X POST http://localhost:3333/api/totalmix/mute-all -H "X-RMEdiy-Key: change-me" -d '{"on":true}'
```

## Speaker sets

A speaker set is the outputs that play together: a pair, or a whole surround system.
They can be outputs of TotalMix and of the ADI-2. Make them with **Speaker sets** on
the Overview. Choosing one mutes the outputs that only the other sets use, then opens
its own. Outputs in no set are not written. If TotalMix does not answer, or has not
said which outputs are muted, nothing is switched. An ADI-2 that does not answer is
left out, and the page says so.

- **Follow the chosen speakers**, beside the mixer, makes it show the mix of the set you switch to.
- **Trim** evens out how loud the outputs are.
- **Same listening level on every set** carries the level over, with the trims. Without
  it every set keeps the level it had. A rise of more than 12 dB asks for a second press.
- **Dim** lowers the set by the amount you choose. **Sub** mutes its subwoofer.
  **Ref** goes to the reference level you gave it.
- **Follow this set** shows the volume and meter of each output of the chosen set.

On a phone the mixer has **Mix to** at the top, which chooses the output whose mix you set, and
**Filters** holds the other settings. It counts how many are switched on.

**The volume moves every speaker of the set by the same number of dB**, so the balance you
hear stays. The set stops where its first speaker reaches the top or the bottom. A speaker at
its lowest level counts as switched off and is left alone. A fader group in TotalMix can stay
on. The panel says so ("Group 1 linked"), because the group also moves its members in no set.

If the outputs do not stand where the saved trims put them, the panel shows how many. Press
that for a table of each output now and with its trims. **Save this balance** makes it the new
trims and changes no level. **Restore saved trims** moves the outputs, after it has said by how
much. A fader group would not let them move apart, so it has to be turned off for that. A dim or
a switch to another set is refused too if a group would keep its outputs from their levels.

A stereo output is chosen once and drives the left and the right speaker. **Swap L/R** is for
speakers wired the other way round. It changes what is shown and metered, not the sound:
TotalMix can swap the sides of an input or a playback only, with a Width of -1.00. **Use on
the Surround page** makes that page meter each speaker on the output chosen here. The sets
are also a dashboard card, and `rmediy-speakers.json` holds them.

```bash
curl http://localhost:3333/api/speakers
curl -X POST http://localhost:3333/api/speakers/act -H "X-RMEdiy-Key: change-me" \
  -d '{"select":true,"set":"<id>"}'
curl -X POST http://localhost:3333/api/speakers/act -H "X-RMEdiy-Key: change-me" -d '{"dim":true}'
```

## Scenes

A scene is a copy of the desk's settings held by RMEdiy, in
`rmediy-scenes.json` beside its state file. TotalMix's own snapshots are
separate: RMEdiy can load those but not store them.

```bash
curl -X POST http://localhost:3333/api/scenes \
  -H "Content-Type: application/json" -H "X-RMEdiy-Key: change-me" \
  -d '{"name":"Evening","parts":["outputs"]}'
curl http://localhost:3333/api/scenes
curl -X POST http://localhost:3333/api/scenes/<id>/recall -H "X-RMEdiy-Key: change-me"
```

`outputs` covers each output's level, balance, mute, phase, delay, crossfeed,
FX return, EQ, Room EQ, low cut, dynamics and auto level. `mix` adds every send
in the matrix. Preamp gain, 48 V and the control room are never saved, so a
recall cannot change them. A recall first stores what it is about to replace as
"Before ...", which can be recalled in turn.

The recall window lists what would change. Take ticks off to leave out a kind of
setting or an output, and tick "Use this choice every time" to keep that for the
scene. **Protect** beside an output keeps every scene away from it, also from the
dashboard, MCP and the API. If a fader group that is on in TotalMix would move a
protected output along, the recall is refused.

```bash
curl -X POST http://localhost:3333/api/scenes/<id>/recall -H "X-RMEdiy-Key: change-me" \
  -d '{"skip":{"kinds":["level","mute"],"outputs":[6]}}'
```

A scene remembers which submix was on screen. "Save as a file" in the recall window
keeps it outside RMEdiy, and "From a file" in the mixer adds it again.

## MCP

RMEdiy is an MCP server, so an assistant such as Claude can be told "mute group
1", "turn the phones down 3 dB" or "what is muted?".

Claude Code connects to it directly:

```bash
claude mcp add --transport http rmediy http://127.0.0.1:3333/mcp
```

From another machine, use this one's address and add
`--header "X-RMEdiy-Key: change-me"`. A program that can only start a command,
such as Claude Desktop, runs RMEdiy itself as the connection. That does not
open any device; it passes messages to the RMEdiy that is already running:

```json
{
  "mcpServers": {
    "rmediy": {
      "command": "C:\\path\\to\\rmediy.exe",
      "args": ["mcp", "http://127.0.0.1:3333/mcp"],
      "env": { "RMEDIY_KEY": "change-me" }
    }
  }
}
```

The key can be left out on a machine in `auth.trusted_networks`. Do not use an
address behind a login page: an MCP client cannot sign in to one.

The tools depend on what is connected and what it reports:

| Tool | Does | Offered when |
| --- | --- | --- |
| `get_status` | what is connected, main volume, what is muted or on | always |
| `list_channels`, `list_sends` | names, levels, groups, signal, routing | TotalMix |
| `set_level`, `set_pan`, `set_mute`, `set_solo` | one channel by name; an input or playback per output | TotalMix |
| `set_group` | mute, solo and fader groups 1 to 4 | the groups TotalMix reports |
| `set_switch` | dim, mono, speaker B, link A/B, talkback, external in, mute FX, global mute and solo, reverb, echo | the switches TotalMix reports |
| `mute_all` | mutes every output, and brings back only the ones it muted | the outputs TotalMix reports |
| `assign_output` | which channel is main, main B, phones, cue, talkback or external in | the assignments TotalMix reports |
| `rename_channel` | a channel's name in TotalMix | TotalMix |
| `copy_submix` | give one output the same mix as another; the old mix is kept as a scene | TotalMix |
| `load_snapshot` | TotalMix's snapshots | snapshots if reported |
| `speaker_sets` | says what your speaker sets do, switches between them, and sets their level, dim, mute and subwoofer | you made sets on the Overview |
| `trim` | one channel louder or quieter in every mix | Network Remote is connected |
| `scenes`, `save_scene`, `delete_scene` | RMEdiy's own scenes | TotalMix |
| `load_preset`, `load_layout` | TotalMix's EQ, dynamics, Room EQ, reverb, echo and layout presets, by number | TotalMix |
| `desk_action` | undo, redo, recall volume, save the active snapshot, refresh, show or hide TotalMix | TotalMix |
| `find_controls`, `set_control`, `set_controls` | any other mixer setting, such as EQ, delay or gain, one or many at once | TotalMix |
| `adi_settings`, `set_adi`, `set_adi_many` | every setting of the connected ADI-2 model, with its own choices and ranges | ADI-2 |
| `meter_colour` | the ADI-2's meter colour and what drives it | ADI-2 |
| `converters` | settings, lock state and levels of converters on MADI, read only | a converter answered |
| `detect_devices` | look for an ADI-2 and converters again | always |
| `read_docs` | search and read these guides, the protocol notes and the ADI-2's MIDI table | always |
| `list_endpoints`, `call_endpoint` | every endpoint of the [API](#finding-out-what-is-wrong), for what no other tool does | always |

The guides are also there as MCP resources, for clients that let you attach them.

It asks before raising a level by more than 6 dB or above 0 dB, raising a
preamp, switching 48 V on, changing the main output, and anything that replaces
settings: snapshots, scenes, presets, undo or copying a mix. The first call only
says what would happen, and the assistant has to repeat it with `confirm`. That
is a guard against mistakes, not a lock: an assistant could confirm by itself,
so leave your client's own approval of tool calls on.

`call_endpoint` asks before every call that changes something. It does not know names
or check levels as the other tools do, so those come first.

It cannot put channels into groups, because TotalMix does not accept that over
OSC here, and it does not control DURec or change converter settings. It can read
RMEdiy's configuration, without the key, but not change it, and the login and the
picture of your screen are closed to it.

### An MCP server for another OSC device

`osc-mcp` is a program of its own for people who do not run RMEdiy, or who have another device that
speaks OSC and reports its state. With Go and a clone of this repository:

```bash
go build -o osc-mcp ./cmd/osc-mcp
claude mcp add my-desk -- /path/to/osc-mcp -send 127.0.0.1:7004 -listen 127.0.0.1:9004 -totalmix
```

| Option | Means |
| --- | --- |
| `-send`, `-listen` | where the device listens, and where it sends to |
| `-totalmix` | the device is TotalMix FX in Global OSC mode. It is asked for its whole state, and loud changes, 48 V and snapshots need confirmation |
| `-read-only` | look, change nothing |
| `-any-address` | allow addresses the device has not reported. Without it an invented one is refused |

In TotalMix it needs a remote controller slot of its own: two programs cannot listen on one port.
Without `-totalmix` it knows nothing about the device, so it does not ask before loud changes.

## Finding out what is wrong

The Setup page has what is needed:

- **Connection check** tests each link and names the one that failed: TotalMix, your devices,
  the audio measurement, this screen and RMEdiy itself. Under This screen it says whether the
  graphics card draws the page, which one it is, and how many pictures a second it manages.
- **Step by step** goes through the first setup. Each step is marked when it
  works. When no device answers, Overview offers a link to the guide.
- **Events** lists changes to the desk, devices that stopped or came back, and
  levels that passed an alert. The search needs every word you type.
- **This browser** chooses the theme and which parts the Overview shows. The themes are
  Neon, Light and Classic, which has grey panels and meters from green to amber to red. The
  half-filled circle in the header goes through them.
- **Undo** and **Redo** in the header, or Ctrl+Z and Ctrl+Shift+Z, work on every page.
  They cover what was changed in this browser: the mixer, the control room, the ADI-2,
  EQ and Room EQ. A drag is one step, and so is a scene, a copied submix, a loaded EQ,
  an import or a restored backup. The small arrow beside them lists the last steps.
  - RMEdiy asks first when the setting has changed since, when 48 V would come on, and
    after a TotalMix snapshot. A level that would rise by more than 12 dB needs a second press.
  - Not covered: TotalMix snapshots, ADI-2 EQ presets, names, and changes made in
    TotalMix, on a unit or in Home Assistant. **Last changes** in the Mixer has a
    **Put back** button for single mixer settings, whoever changed them.
  - The steps survive a reload of the page, and end when RMEdiy restarts. They need
    Global OSC. **TM undo** in the Mixer is TotalMix's own undo.
- **Advanced settings** shows the fields that rarely need changing.
- **API** lists every call. Readings can be run there. Changes are only shown as
  a command to copy.

Under the meters on the Meters page, **Levels as text** has the same levels as a
table, for a screen reader or for copying.

## Home Assistant

In RMEdiy's console, **Setup** has a command under **Integrations** that downloads the
integration from RMEdiy into `config/custom_components/rmediy`. Paste it in Home
Assistant's Terminal app. Or copy the folder `home_assistant_rmediy` there yourself. Then restart Home
Assistant and add RMEdiY from Settings › Devices & services. Enter the host,
the RMEdiator port and the same API key as `device.server.api_key`.

The integration is local push: it keeps the RMEdiy websocket open and only polls
once a minute as a fallback. It creates two devices, the ADI-2 and the mixer,
with:

- ADI-2 parameter entities (switch, select, number, sensor) from `parameters.json`
- TotalMix level and pan numbers, mute and solo switches, per channel
- A main out level number
- Per-channel peak level sensors, **disabled by default** — meter data is far too
  fast to record for every channel
- Connectivity sensors: "TotalMix Online" and "ADI-2 Synced"

TotalMix entities report unavailable while the mixer is offline, so an
automation can check "TotalMix Online" before trying to set a fader on a
sleeping host.

Cards to paste are in the
[integration's README](./home_assistant_rmediy/README.md#dashboard-examples).

### Meters in Home Assistant: embed the console, do not make them entities

Entities are the wrong shape for a meter and no amount of tuning fixes it.
Every update goes through the state machine and into the recorder, so a
channel updating 20 times a second is 20 database rows a second for a number
nobody will ever query historically. That is why the per-channel level
sensors are disabled by default and throttled to 1 Hz when you do enable
them: the throttle is there to stop the integration being a problem, not
because 1 Hz is a useful meter.

Point a **Webpage** card at RMEdiy's dashboard instead. It renders the real
console at 60 fps over RMEdiy's own websocket and writes nothing to the
database:

```yaml
type: iframe
url: http://192.168.1.50:3333/?panels=scope,faces&embed=1#dash
aspect_ratio: 75%
```

Build the page you want on the **Dash** tab and press **Copy embed link**;
that gives you the URL with your whole dashboard in it, `embed=1` already set
so the card shows meters rather than chrome. The short `?panels=` form above
still works for the four original panels, but it cannot carry a meter wall's
channel list, so a card showing specific channels has to come from Copy embed
link. See [Dashboards](#dashboards-build-a-page-per-job).

Which URL to use depends on how you reach Home Assistant, and the two cases
need different things.

**Both on plain HTTP on the LAN.** Nothing to configure. Point the card at
`http://<rmediy-host>:3333/...` and add the addresses the dashboard is viewed
from to `auth.trusted_networks`, so the frame is not asked to log in.

**Home Assistant over HTTPS.** A page served over HTTPS will not load an HTTP
iframe - the browser blocks the mixed content silently and the card is simply
blank - so RMEdiy has to be behind TLS too, on its own hostname. That makes
the frame *cross-site*, and a session cookie is `SameSite=Lax` by default
precisely so that it is not sent in someone else's frame. The card then shows
a login it cannot complete.

Two settings fix it, and they are interlocked on purpose:

```yaml
auth:
  frame_ancestors:
    - https://ha.example.net      # who may frame the console
  oidc:
    cross_site_cookie: true       # send the session in their frame
```

`cross_site_cookie` is ignored unless `frame_ancestors` is set, because
`SameSite` is the browser's own CSRF defence and turning it off without
naming who may frame you is a clickjacking hole rather than a convenience.
It is also ignored alongside `oidc.insecure`, since a browser rejects
`SameSite=None` without `Secure` and the session cookie would be dropped
entirely. Either mistake is logged at startup rather than failing quietly.

One more thing if RMEdiy sits behind a forward-auth proxy: **the console's
own hostname must not be behind it.** The card is loaded by your browser, so
an Authelia login would appear inside the iframe - and most providers refuse
to be framed at all. Let RMEdiy do its own OIDC on that hostname.

A frame that is not signed in does not redirect. The flow would leave for the
provider, the provider would refuse to be framed, and the card would go blank
with the real reason buried in the browser console - which is
indistinguishable from a card that is broken. RMEdiy detects the frame from
`Sec-Fetch-Dest` and says so instead, with a sign-in link that opens in its
own tab. Sign in once per browser; the session then covers the frame.

The entities remain the right tool for everything that is not a meter -
volume, mute, dim, snapshots, parameters - because those are states you want
recorded, automated on, and visible in history.

## Testing

```powershell
go test ./...
go vet ./...
gofmt -l .
python -m compileall home_assistant_rmediy
```

The authoritative ADI-2 SysEx table is `static/MIDITable_ADI-2_261030.ods`, with
parsed CSV sheets under `static/ods_sheets/`.

To exercise the OSC path without TotalMix running, send OSC to the listen port
and read the state back:

```bash
# see AGENTS.md for a ready-made injection script
curl http://localhost:3333/api/totalmix/meters
```

---

## Troubleshooting

Each of these has been hit for real. They are listed by what you *see*,
because every one of them presents as something other than its cause.

### The build fails: "the file contains a virus or potentially unwanted software"

Windows Defender quarantining the binary as `Trojan:Win32/Bearfoos.A!ml`. A
false positive: screen capture plus network listeners plus device I/O is an
infostealer's shape to a behavioural model. Note that `go test` keeps working,
so the whole suite stays green while nothing runnable can be produced.

The **default build does not link the capture library and is not flagged** -
if you do not need the display sampler, just do not pass `-ScreenCapture`. If
you do need it, allow the file in Windows Security (Protection history ->
Allow, or exclude the install folder). Do not change build flags to alter the
signature; that is evading your own antivirus, not fixing anything.

### The console loads but every control does nothing

Almost always a stale page. `GET /api/console/stats` reports `asset_version`,
`stale_pages` and `cached_pages` - **check both counts are 0 before believing
anything else it says.** A page cached from before the self-healing code
existed reports nothing at all and shows up only as `cached_pages`; it needs
one hard reload (ctrl-shift-R).

### "No displays are available to capture"

Either you are on the default build - `GET /api/displays` returns
`capture_available: false`, and the console greys the region controls out and
says so - or you are running at boot with no desktop session. See the login
versus boot section above.

### Home Assistant shows every entity as unavailable

Check RMEdiy is reachable from the HA host, then check authentication.
If `auth.require_auth_for_reads` is on, the integration needs the API key
configured, otherwise **reads** fail and the entry goes to `setup_error` -
which presents as "cannot connect", not as an auth problem. Set the key with
**Settings -> Devices & Services -> RMEdiy -> Reconfigure**.

A deployed fix to the integration's Python needs a **full Home Assistant
restart**: reloading the config entry does not reimport a cached module.

### Signed in, but the console says VIEWER

The provider did not send a groups claim, so nothing could match
`auth.admin_groups`. The login itself worked, which is why it reads as a
permissions decision. The identity chip appends "(no groups)" when this
happens, and hovering it shows what did arrive. RMEdiy reads the UserInfo
endpoint as well as the id_token to avoid this; if UserInfo cannot be reached
it logs a warning saying to expect exactly this.

If the username shows as a UUID, that is the same cause: `sub` is the fallback
when `preferred_username` is absent.

### SignalRGB is not changing the meter colour

The console shows the push source's liveness directly: **connected**, **silent
for N**, or **never pushed**. The plugin re-sends even an unchanged colour
every 5 seconds, so "silent" genuinely means it is not running.

- *Never pushed* - the "RMEdiy ADI-2" device is not enabled in SignalRGB, or
  the plugin is not installed. **Setup** has **Install** or **Update** for it under
  Integrations. Restart SignalRGB once afterwards, because it reads new effects only when
  it starts, and enable the device there. RMEdiy reads the folder from SignalRGB's settings,
  because it can be anywhere. If it finds none, run SignalRGB once, or copy the files
  in by hand from the plugin repo: the `.js` into `Plugins`, the `.html` into `Effects`.
- **Our lighting effect has four looks.** Meter Wall repeats rows of whole meters, so that a
  keyboard along the bottom shows some from end to end. Centre Out has a pair in each row, from
  the middle outwards. Pools suits fans and strips. One Colour follows the loudest channel. The
  settings stand beside the effect in RMEdiy while it runs, and in SignalRGB. For the ADI-2
  choose Colour by: Level. Channels far quieter than the loudest are left out.
- **The lights do not follow the meters.** Press **Update** or **Install** in Setup and restart
  SignalRGB. Where reading RMEdiy needs a login, the effect gets in with a pass that Install
  writes into it. It opens the levels only, and a new API key needs a new install. A copy put
  there by hand has no pass, and there is none without an API key.

  A plugin in the wrong folder is ignored in silence - no error, the device
  simply never appears.
- *Refused* counts rising - `sync.rgb.source` is not `signalrgb`, so pushes
  are rejected with 409. Only one source may own the colour.

### Writes return 401

`GET /api/auth/me` says what RMEdiy thinks you are. Machine clients send the
key as **`X-RMEdiy-Key`** or `Authorization: Bearer` - `X-API-Key` is *not*
read and fails silently in the sense that it simply does not authenticate.

### The process keeps growing

`GET /api/totalmix/status` reports `controls` and `controls_dropped`. The OSC
listener binds all interfaces and cannot authenticate, because TotalMix does
not, so anything on your network that can reach `listen_port` can put
addresses into RMEdiy's mirror. `max_controls` bounds that at 50000 by
default; `controls_dropped` above zero means the cap was reached, which is
either a genuinely enormous device or someone sending junk. Meter indices
outside `max_channels` are refused outright.

If you do not need the listener reachable from outside the machine, firewall
`listen_port` to the host running TotalMix.

### A change I made is not showing up

Two things can serve port 3333: the installed copy under
`%LOCALAPPDATA%\Programs\RMEdiy` and anything started from the repo. The
second one to start cannot bind the port, so it quietly exits while the first
keeps answering - every endpoint works and your change is absent. Run
`./tools/dev-up.sh`, which finds whoever holds the port, deploys to *that*
instance, and then asserts that disk, binary and open pages all serve the same
build rather than finishing quietly.

If it reports browser sockets that report nothing at all, that is a page
cached from before the version-reporting code existed. Hard-reload it
(ctrl-shift-R) - a reconnect will not fix it, because the page re-opens the
websocket without re-fetching `app.js`.

### Nothing answers on the port at all

The installer reports the port it checked. If you changed
`device.server.port`, note that RMEdiy reads `config.yaml` from its working
directory - confirm you edited the copy beside the installed binary and not
the one in the repo.
