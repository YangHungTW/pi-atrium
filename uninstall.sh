#!/usr/bin/env bash
# Remove pi-atrium. Keeps pi, herdr, your memory, ledger and atrium.env unless --purge.
set -euo pipefail
ATRIUM_HOME="${PI_ATRIUM_HOME:-$HOME/.pi/atrium}"
BIN_DIR="${PI_ATRIUM_BIN:-$HOME/.local/bin}"
HC_TEMPLATES="${XDG_CONFIG_HOME:-$HOME/.config}/herdr-core/templates"
PURGE=0
[ "${1:-}" = "--purge" ] && PURGE=1

if command -v pi >/dev/null; then pi remove "$ATRIUM_HOME" 2>/dev/null || true; fi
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
  rm -rf "$HOME/.pi/memory" "$HOME/.pi/ledger" "$HOME/.pi/board" "$HOME/.pi/atrium-state" "${PI_ATRIUM_ENV:-$HOME/.pi/atrium.env}" "${PI_ATRIUM_CONFIG:-$HOME/.pi/atrium.json}" "${PI_ATRIUM_CREDENTIALS:-$HOME/.pi/atrium-credentials.env}"
  echo "也已刪除記憶、看板、紀錄、核准紀錄、atrium.env、atrium.json 和 atrium-credentials.env。"
else
  echo "保留了 ~/pi-tasks、~/.pi/memory、~/.pi/board、~/.pi/ledger、~/.pi/atrium.env、~/.pi/atrium.json、~/.pi/atrium-credentials.env、~/.pi/atrium-plugins 和 ~/.pi/agent/AGENTS.md（要一起刪請加 --purge）。"
fi
