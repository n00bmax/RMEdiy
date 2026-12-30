#!/usr/bin/env bash
# Install or update RMEdiy on macOS or Linux. Run it again to update.
#
#   ./tools/install.sh                  default build, starts at login
#   ./tools/install.sh --screen-capture adds the display sampler
#   ./tools/install.sh --audio-capture  adds the audio measurement, on a Mac
#   ./tools/install.sh --system         start at boot, no login needed
#   ./tools/install.sh --uninstall
#
# Two things decide the shape of this, and they are not arbitrary.
#
# 1. RMEdiy reads config.yaml from the WORKING DIRECTORY and rewrites it when
#    the console saves. So the service definition sets one, and an update
#    never overwrites a config that is already there.
#
# 2. The screen-capture build must run in a desktop session. A LaunchDaemon or
#    a system systemd unit has no display to sample - the sampler would return
#    nothing for ever, with no error to explain it. So --system refuses to be
#    combined with --screen-capture rather than installing something that
#    cannot work.
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CAPTURE=0
AUDIO=0
SYSTEM=0
UNINSTALL=0
NO_START=0

while [ $# -gt 0 ]; do
  case "$1" in
    --screen-capture) CAPTURE=1 ;;
    --audio-capture)  AUDIO=1 ;;
    --system)         SYSTEM=1 ;;
    --uninstall)      UNINSTALL=1 ;;
    --no-start)       NO_START=1 ;;
    -h|--help)        sed -n '2,21p' "${BASH_SOURCE[0]}"; exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
  shift
done

case "$(uname -s)" in
  Darwin) OS=mac ;;
  Linux)  OS=linux ;;
  *) echo "This script covers macOS and Linux. On Windows use tools\\install.ps1." >&2; exit 2 ;;
esac

if [ "$SYSTEM" = 1 ] && [ "$CAPTURE" = 1 ]; then
  cat >&2 <<'MSG'
--system and --screen-capture cannot be combined.

A boot-time service has no desktop session, so there is no display to sample:
the capture build would start, run, and return nothing for ever with nothing
in the log to say why. Pick one:

  --screen-capture   runs at login, in your session, can sample the screen
  --system           runs at boot, no login needed, no screen capture
MSG
  exit 2
fi

if [ "$AUDIO" = 1 ] && [ "$OS" != mac ]; then
  echo "--audio-capture is for macOS. RMEdiy cannot measure audio on Linux." >&2; exit 2
fi
if [ "$AUDIO" = 1 ] && [ "$SYSTEM" = 1 ]; then
  echo "--system and --audio-capture cannot be combined: macOS asks for permission, and before a login there is nobody to ask." >&2; exit 2
fi

LABEL="io.rmediy.server"
if [ "$SYSTEM" = 1 ]; then
  PREFIX="/opt/rmediy"
else
  PREFIX="${XDG_DATA_HOME:-$HOME/.local/share}/rmediy"
  [ "$OS" = mac ] && PREFIX="$HOME/Library/Application Support/RMEdiy"
fi
BIN="$PREFIX/rmediy"
CFG="$PREFIX/config.yaml"

step() { printf '==> %s\n' "$1"; }
asroot() { if [ "$(id -u)" = 0 ]; then "$@"; else sudo "$@"; fi; }

stop_it() {
  if [ "$OS" = mac ]; then
    if [ "$SYSTEM" = 1 ]; then
      asroot launchctl bootout "system/$LABEL" 2>/dev/null || true
    else
      launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
    fi
  else
    if [ "$SYSTEM" = 1 ]; then
      asroot systemctl stop rmediy 2>/dev/null || true
    else
      systemctl --user stop rmediy 2>/dev/null || true
    fi
  fi
}

if [ "$UNINSTALL" = 1 ]; then
  step "stopping and removing the service"
  stop_it
  if [ "$OS" = mac ]; then
    if [ "$SYSTEM" = 1 ]; then asroot rm -f "/Library/LaunchDaemons/$LABEL.plist"
    else rm -f "$HOME/Library/LaunchAgents/$LABEL.plist"; fi
  else
    if [ "$SYSTEM" = 1 ]; then asroot rm -f /etc/systemd/system/rmediy.service; asroot systemctl daemon-reload
    else rm -f "${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/rmediy.service"; systemctl --user daemon-reload 2>/dev/null || true; fi
  fi
  echo "Removed the service. Left in place: $PREFIX"
  exit 0
fi

# ------------------------------------------------------------------ build
TAGS=""
[ "$CAPTURE" = 1 ] && TAGS=screencapture
[ "$AUDIO" = 1 ] && TAGS="${TAGS:+$TAGS,}audiocapture"
step "build (${TAGS:-default})"
( cd "$REPO" && CGO_ENABLED=1 go build -tags "$TAGS" -o .tmp/rmediy . )
# macOS keeps the permission to hear audio for this name and this build. A new
# build is asked about again.
[ "$AUDIO" = 1 ] && codesign --force --sign - --identifier "io.rmediy.server" "$REPO/.tmp/rmediy"

# ---------------------------------------------------------------- install
step "install to $PREFIX"
if [ "$SYSTEM" = 1 ]; then asroot mkdir -p "$PREFIX"; else mkdir -p "$PREFIX"; fi
stop_it
sleep 1
if [ "$SYSTEM" = 1 ]; then asroot install -m 0755 "$REPO/.tmp/rmediy" "$BIN"
else install -m 0755 "$REPO/.tmp/rmediy" "$BIN"; fi

if [ ! -f "$CFG" ]; then
  # RMEdiy writes a loopback-only starter config on first run, so there is
  # nothing to seed. Saying so beats silently copying a developer's config.
  echo "    no config yet - RMEdiy will write a starter one (127.0.0.1, no auth)"
else
  echo "    kept the existing config.yaml"
fi

# ------------------------------------------------------------- service def
if [ "$OS" = mac ]; then
  PLIST_BODY=$(cat <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array><string>$BIN</string><string>-headless</string></array>
  <key>WorkingDirectory</key><string>$PREFIX</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$PREFIX/rmediy.log</string>
  <key>StandardErrorPath</key><string>$PREFIX/rmediy.log</string>
</dict>
</plist>
PLIST
)
  if [ "$SYSTEM" = 1 ]; then
    step "install LaunchDaemon (starts at boot)"
    printf '%s\n' "$PLIST_BODY" | asroot tee "/Library/LaunchDaemons/$LABEL.plist" >/dev/null
    asroot chown root:wheel "/Library/LaunchDaemons/$LABEL.plist"
    [ "$NO_START" = 0 ] && asroot launchctl bootstrap system "/Library/LaunchDaemons/$LABEL.plist"
  else
    step "install LaunchAgent (starts at login, in your session)"
    mkdir -p "$HOME/Library/LaunchAgents"
    printf '%s\n' "$PLIST_BODY" > "$HOME/Library/LaunchAgents/$LABEL.plist"
    [ "$NO_START" = 0 ] && launchctl bootstrap "gui/$(id -u)" "$HOME/Library/LaunchAgents/$LABEL.plist"
  fi
else
  UNIT_BODY=$(cat <<UNIT
[Unit]
Description=RMEdiy - RME audio hardware control
After=network-online.target sound.target

[Service]
Type=simple
ExecStart=$BIN -headless
WorkingDirectory=$PREFIX
Restart=on-failure
RestartSec=5

[Install]
WantedBy=$([ "$SYSTEM" = 1 ] && echo multi-user.target || echo default.target)
UNIT
)
  if [ "$SYSTEM" = 1 ]; then
    step "install systemd system unit (starts at boot)"
    printf '%s\n' "$UNIT_BODY" | asroot tee /etc/systemd/system/rmediy.service >/dev/null
    asroot systemctl daemon-reload
    asroot systemctl enable rmediy
    [ "$NO_START" = 0 ] && asroot systemctl restart rmediy
  else
    step "install systemd user unit (starts at login)"
    mkdir -p "${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
    printf '%s\n' "$UNIT_BODY" > "${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/rmediy.service"
    systemctl --user daemon-reload
    systemctl --user enable rmediy
    [ "$NO_START" = 0 ] && systemctl --user restart rmediy
    echo "    tip: loginctl enable-linger $USER keeps it running after you log out"
  fi
fi

# ----------------------------------------------------------------- health
if [ "$NO_START" = 0 ]; then
  step "wait for health"
  PORT=3333
  if [ -f "$CFG" ]; then
    FOUND=$(awk '/^[[:space:]]*server:/{s=1;next} s&&/^[[:space:]]*port:/{gsub(/[^0-9]/,"",$2);print $2;exit} s&&/^[^[:space:]]/{exit}' "$CFG" || true)
    [ -n "${FOUND:-}" ] && PORT="$FOUND"
  fi
  OK=0
  for _ in $(seq 1 30); do
    sleep 1
    if curl -fsS --max-time 2 "http://127.0.0.1:$PORT/api/status" >/dev/null 2>&1; then OK=1; break; fi
  done
  if [ "$OK" = 1 ]; then echo "    healthy on http://127.0.0.1:$PORT"
  else
    echo "    did NOT answer on port $PORT"
    echo "    log: $PREFIX/rmediy.log"
    [ "$OS" = linux ] && echo "    or: journalctl --user -u rmediy -n 50"
  fi
fi

cat <<DONE

Installed : $BIN
Config    : $CFG
Variant   : $([ "$CAPTURE" = 1 ] && echo 'screen capture included' || echo 'default, no screen capture')
Starts    : $([ "$SYSTEM" = 1 ] && echo 'at boot (no login needed)' || echo 'at login, in your session')
Update    : run this script again with the same options
Remove    : $0 --uninstall $([ "$SYSTEM" = 1 ] && echo '--system')
DONE
