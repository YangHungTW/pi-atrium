#!/usr/bin/env bash
# Remove pi-kit. Keeps pi, herdr, your memory, ledger and kit.env unless --purge.
set -euo pipefail
KIT_HOME="${PI_KIT_HOME:-$HOME/.pi/kit}"
BIN_DIR="${PI_KIT_BIN:-$HOME/.local/bin}"
HC_TEMPLATES="${XDG_CONFIG_HOME:-$HOME/.config}/herdr-core/templates"
PURGE=0
[ "${1:-}" = "--purge" ] && PURGE=1

if command -v pi >/dev/null; then pi remove "$KIT_HOME" 2>/dev/null || true; fi
for b in pi-dispatcher pi-owner pi-lead pi-worker pi-reviewer pi-assistant pi-admin; do
  [ -L "$BIN_DIR/$b" ] && rm -f "$BIN_DIR/$b"
done
for t in pi-owner pi-worker pi-worker-fast pi-reviewer pi-assistant pi-admin; do
  f="$HC_TEMPLATES/$t.md"
  if [ -f "$f" ] && grep -qF "$KIT_HOME/bin" "$f"; then
    rm -f "$f"
    [ -f "$f.bak" ] && mv "$f.bak" "$f"
  fi
done
rm -rf "$KIT_HOME"
echo "已移除 pi-kit。"
if [ "$PURGE" = 1 ]; then
  rm -rf "$HOME/.pi/memory" "$HOME/.pi/ledger" "$HOME/.pi/board" "$HOME/.pi/kit-state" "${PI_KIT_ENV:-$HOME/.pi/kit.env}"
  echo "也已刪除記憶、看板、紀錄、核准紀錄和 kit.env。"
else
  echo "保留了 ~/pi-tasks、~/.pi/memory、~/.pi/board、~/.pi/ledger、~/.pi/kit.env 和 ~/.pi/agent/AGENTS.md（要一起刪請加 --purge）。"
fi
