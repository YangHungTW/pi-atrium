#!/usr/bin/env bash
# Remove pi-atrium. Keeps pi, herdr, your memory, ledger and atrium.env unless --purge.
# --purge removes the data of this install only: with PI_ATRIUM_DATA, what lies under it (each piece's
# own variable wins, as in install.sh and extensions/lib/config.ts); without it, the ones under ~/.pi.
set -euo pipefail
ATRIUM_HOME="${PI_ATRIUM_HOME:-$HOME/.pi/atrium}"
BIN_DIR="${PI_ATRIUM_BIN:-$HOME/.local/bin}"
HC_TEMPLATES="${XDG_CONFIG_HOME:-$HOME/.config}/herdr-core/templates"
PURGE=0
[ "${1:-}" = "--purge" ] && PURGE=1

# data_path OWN NAME DEFAULT, as in install.sh: OWN if set, else <PI_ATRIUM_DATA>/NAME, else DEFAULT
# shellcheck disable=SC2088 # the quoted ~ is on purpose: it matches a literal ~ in a value, then expands it
expand_home() { case "$1" in "~") printf '%s' "$HOME" ;; "~/"*) printf '%s' "$HOME/${1#"~/"}" ;; *) printf '%s' "$1" ;; esac; }
DATA_DIR="$(printf '%s' "${PI_ATRIUM_DATA:-}" | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')"
if [ -n "$DATA_DIR" ]; then
  DATA_DIR="$(expand_home "$DATA_DIR")"
  case "$DATA_DIR" in /*) ;; *) DATA_DIR="$PWD/$DATA_DIR" ;; esac
fi
data_path() {
  if [ -n "$1" ]; then expand_home "$1"
  elif [ -n "$DATA_DIR" ]; then printf '%s' "$DATA_DIR/$2"
  else printf '%s' "$3"; fi
}
MEMORY_DIR="$(data_path "${PI_ATRIUM_MEMORY:-}" memory "$HOME/.pi/memory")"
LEDGER_DIR="$(data_path "${PI_ATRIUM_LEDGER:-}" ledger "$HOME/.pi/ledger")"
BOARD_DIR="$(data_path "${PI_ATRIUM_BOARD:-}" board "$HOME/.pi/board")"
STATE_DIR="$(data_path "${PI_ATRIUM_STATE:-}" atrium-state "$HOME/.pi/atrium-state")"
ATRIUM_CONFIG="$(data_path "${PI_ATRIUM_CONFIG:-}" atrium.json "$HOME/.pi/atrium.json")"

# Unregister the pi package with the pi install.sh used, found the same way: PI_ATRIUM_PI_BIN (from the
# environment, else the one install.sh wrote to atrium.env), else pi on PATH, else this checkout's
# node_modules/.bin/pi. Without any, ~/.pi/agent/settings.json would keep naming the removed folder.
SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
pi_bin="${PI_ATRIUM_PI_BIN:-}"
if [ -z "$pi_bin" ] && [ -f "${PI_ATRIUM_ENV:-$HOME/.pi/atrium.env}" ]; then
  pi_bin="$(sed -n "s/^export PI_ATRIUM_PI_BIN='\(.*\)'$/\1/p" "${PI_ATRIUM_ENV:-$HOME/.pi/atrium.env}" | tail -n1)"
fi
if [ -n "$pi_bin" ] && [ -x "$pi_bin" ]; then :
elif command -v pi >/dev/null; then pi_bin=pi
elif [ -x "$SRC/node_modules/.bin/pi" ]; then pi_bin="$SRC/node_modules/.bin/pi"
else pi_bin=""; fi
if [ -n "$pi_bin" ]; then
  "$pi_bin" remove "$ATRIUM_HOME" 2>/dev/null || true
else
  echo "找不到 pi，沒有取消 pi package 的註冊：之後在有 pi 的地方執行 pi remove $ATRIUM_HOME" >&2
fi
for b in pi-dispatcher pi-owner pi-lead pi-worker pi-reviewer pi-assistant pi-admin pi-atrium; do
  [ -L "$BIN_DIR/$b" ] && rm -f "$BIN_DIR/$b"
done
for t in pi-owner pi-worker pi-worker-fast pi-reviewer pi-assistant pi-admin; do
  f="$HC_TEMPLATES/$t.md"
  if [ -f "$f" ] && grep -qF "$ATRIUM_HOME/bin" "$f"; then
    rm -f "$f"
    [ -f "$f.bak" ] && mv "$f.bak" "$f"
  fi
done
rm -rf "$ATRIUM_HOME"
echo "已移除 pi-atrium。"
if [ "$PURGE" = 1 ]; then
  if [ -z "$DATA_DIR" ]; then
    rm -rf "$MEMORY_DIR" "$LEDGER_DIR" "$BOARD_DIR" "$STATE_DIR" "${PI_ATRIUM_ENV:-$HOME/.pi/atrium.env}" "$ATRIUM_CONFIG" "${PI_ATRIUM_CREDENTIALS:-$HOME/.pi/atrium-credentials.env}"
    echo "也已刪除記憶、看板、紀錄、核准紀錄、atrium.env、atrium.json 和 atrium-credentials.env。"
  else
    # one office's data: atrium.env and atrium-credentials.env only when named for it, never ~/.pi's
    rm -rf "$MEMORY_DIR" "$LEDGER_DIR" "$BOARD_DIR" "$STATE_DIR" "$ATRIUM_CONFIG" ${PI_ATRIUM_ENV:+"$PI_ATRIUM_ENV"} ${PI_ATRIUM_CREDENTIALS:+"$PI_ATRIUM_CREDENTIALS"}
    echo "也已刪除 ${DATA_DIR} 的記憶、看板、紀錄、核准紀錄和 atrium.json${PI_ATRIUM_ENV:+，以及 ${PI_ATRIUM_ENV}}${PI_ATRIUM_CREDENTIALS:+、${PI_ATRIUM_CREDENTIALS}}。~/.pi 底下的沒有動。"
  fi
elif [ -n "$DATA_DIR" ]; then
  echo "保留了 ${DATA_DIR} 的資料（記憶、看板、紀錄、atrium.json、無專案任務）和 atrium.env（要一起刪請加 --purge）。"
else
  echo "保留了 ~/pi-tasks、~/.pi/memory、~/.pi/board、~/.pi/ledger、~/.pi/atrium.env、~/.pi/atrium.json、~/.pi/atrium-credentials.env、~/.pi/atrium-plugins 和 ~/.pi/agent/AGENTS.md（要一起刪請加 --purge）。"
fi
