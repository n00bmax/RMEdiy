#!/usr/bin/env bash
# Build, restart and prove the running server is the code in the working tree.
#
# Doing these by hand is how a stale binary gets tested: the build succeeds,
# the old process is still listening, every endpoint answers, and the change
# you just made is simply not there. This refuses to finish quietly in that
# state - it ends by asserting that disk, binary and open pages agree.
#
#   ./tools/dev-up.sh            # default port 3333
set -euo pipefail

cd "$(dirname "$0")/.."
BIN=rmediy_run.exe
BASE="${RMEDIY_BASE:-http://127.0.0.1:3333}"

echo "==> gofmt / vet"
gofmt -l $(git ls-files -co --exclude-standard -- "*.go" ":!tools/asiometers") | tee /tmp/.fmt.$$ ; test ! -s /tmp/.fmt.$$ || { echo "   unformatted files above"; rm -f /tmp/.fmt.$$; exit 1; }
rm -f /tmp/.fmt.$$
go vet ./...

echo "==> console modules"
node tools/module-check.mjs

echo "==> build"
# RMEDIY_TAGS=audiocapture builds the optional parts in.
go build -tags "${RMEDIY_TAGS:-}" -o .tmp/rmediy.exe .

# Once RMEdiy is installed as a logon task there are two ways to run it, and
# they fight over port 3333. Starting a second instance does not fail loudly:
# the new process cannot bind, exits or idles, the *installed* one keeps
# answering every endpoint, and the restart appears to have worked while
# serving the previous build. So find whoever holds the port and deploy to
# that instance, rather than assuming it is ours.
PORT="$(printf '%s' "$BASE" | sed -E 's#.*:([0-9]+).*#\1#')"
HOLDER_PID="$(netstat -ano | awk -v p=":$PORT" '$1=="TCP" && $2 ~ p"$" && $4=="LISTENING" {print $5; exit}')"
HOLDER_PATH=""
if [ -n "$HOLDER_PID" ]; then
  HOLDER_PATH="$(powershell -NoProfile -Command \
    "(Get-CimInstance Win32_Process -Filter 'ProcessId=$HOLDER_PID').ExecutablePath" 2>/dev/null \
    | tr -d '\r' | head -1)"
fi

INSTALLED="$(cygpath -u "${LOCALAPPDATA:-$HOME/AppData/Local}" 2>/dev/null || echo "$HOME/AppData/Local")/Programs/RMEdiy/rmediy.exe"

case "$HOLDER_PATH" in
  *Programs[/\\]RMEdiy[/\\]rmediy.exe)
    echo "==> the installed copy holds :$PORT - updating that one"
    echo "    $HOLDER_PATH"
    taskkill //F //PID "$HOLDER_PID" >/dev/null 2>&1 || true
    sleep 2
    # Windows holds the file for a moment after the program has ended.
    for i in 1 2 3 4 5 6 7 8 9 10; do
      cp .tmp/rmediy.exe "$INSTALLED" 2>/dev/null && break
      [ "$i" = 10 ] && { echo "the installed copy is still in use: $INSTALLED"; schtasks //Run //TN RMEdiy >/dev/null 2>&1; exit 1; }
      sleep 1
    done
    schtasks //Run //TN RMEdiy >/dev/null 2>&1 \
      || ( cd "$(dirname "$INSTALLED")" && ./rmediy.exe -headless > run.log 2>&1 & )
    ;;
  *)
    echo "==> stop the old server"
    taskkill //F //IM "$BIN" //T >/dev/null 2>&1 || true
    [ -n "$HOLDER_PID" ] && taskkill //F //PID "$HOLDER_PID" >/dev/null 2>&1 || true
    sleep 2

    echo "==> start the new one"
    cp .tmp/rmediy.exe "$BIN"
    ( ./"$BIN" -headless > run.log 2>&1 & )
    ;;
esac

echo "==> wait for health"
for i in $(seq 1 30); do
  if curl -fsS --max-time 2 "$BASE/api/console/stats" >/dev/null 2>&1; then break; fi
  sleep 1
done

echo "==> verify what is actually being served"
node tools/serving-check.mjs "$BASE"
