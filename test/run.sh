#!/usr/bin/env bash
# Runs every test against a throwaway HOME: installs pi-atrium there with install.sh, then drives
# real pi sessions with a scripted model, real git repos and fake `gh` / `hc` / `herdr-app`.
# Nothing touches your own ~/.pi, AWS, GitHub or herdr.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
[ -x node_modules/.bin/pi ] || { echo "請先執行 npm install" >&2; exit 1; }

# not under /tmp: the permission gate allows /tmp, so tests there could not see "outside the project" writes
WORK="$(mktemp -d "$ROOT/.test-work-XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
export PIKIT_TEST_HOME="$WORK/home" PIKIT_TEST_TMP="$WORK/tmp"
mkdir -p "$PIKIT_TEST_HOME/shim" "$PIKIT_TEST_TMP"
ln -s "$ROOT/node_modules/.bin/pi" "$PIKIT_TEST_HOME/shim/pi"

if ! HOME="$PIKIT_TEST_HOME" PATH="$PIKIT_TEST_HOME/shim:$PATH" PI_ATRIUM_PROVIDER=amazon-bedrock AWS_PROFILE=test AWS_REGION=us-east-1 \
  PI_OWNER_MODEL=test-owner PI_WORKER_MODEL=test-worker PI_ATRIUM_PROJECTS_ROOT="$PIKIT_TEST_TMP/projects" \
  bash ./install.sh --yes --skip-herdr >"$WORK/install.log" 2>&1; then
  echo "install.sh 失敗：" >&2
  cat "$WORK/install.log" >&2
  exit 1
fi

fail=0
total=0

# moving from pi-kit: settings, approvals and the old package move to the new names
printf '%-16s ' "migration"
M="$WORK/migrate-home"
mkdir -p "$M/.pi/kit/extensions" "$M/.pi/kit-state" "$M/shim"
ln -s "$ROOT/node_modules/.bin/pi" "$M/shim/pi"
printf "export PI_KIT_PROVIDER=''\nexport PI_KIT_PROJECTS_ROOT='%s'\n" "$PIKIT_TEST_TMP/old-projects" >"$M/.pi/kit.env"
echo '{"x":"y"}' >"$M/.pi/kit-state/gate-approvals.json"
if HOME="$M" PATH="$M/shim:$PATH" bash ./install.sh --yes --skip-herdr >"$WORK/migrate.log" 2>&1 \
  && grep -q "PI_ATRIUM_PROJECTS_ROOT='$PIKIT_TEST_TMP/old-projects'" "$M/.pi/atrium.env" \
  && ! grep -q PI_KIT_ "$M/.pi/atrium.env" \
  && [ -f "$M/.pi/kit.env.migrated" ] && [ ! -e "$M/.pi/kit.env" ] \
  && grep -q '"x"' "$M/.pi/atrium-state/gate-approvals.json" && [ ! -e "$M/.pi/kit-state" ] \
  && [ ! -e "$M/.pi/kit" ] && [ -d "$M/.pi/atrium/extensions" ]; then
  echo "ok"
else
  echo "FAILED"
  cat "$WORK/migrate.log" >&2
  ls -la "$M/.pi" >&2
  fail=1
fi

# macOS /bin/bash 3.2 reads non-ASCII bytes as part of a variable name: a variable written right
# before a CJK character (e.g. "$var" then "、") turns into an unknown name and breaks under
# set -u. Every variable right before non-ASCII text must be written ${var}.
printf '%-16s ' "shell-vars"
if bad="$(grep -nP '\$[A-Za-z_][A-Za-z0-9_]*[^\x00-\x7F]' install.sh uninstall.sh bin/* test/run.sh)"; then
  echo "FAILED"
  echo "$bad" >&2
  fail=1
else
  echo "ok"
fi

for t in rules security approvals multi-project verification tasks admin flow providers system-prompt; do
  printf '%-16s ' "$t"
  if out="$(node --experimental-strip-types --no-warnings "test/$t.test.mjs" 2>&1)"; then
    n="$(grep -c '^PASS' <<<"$out" || true)"
    total=$((total + n))
    echo "$n passed"
  else
    echo "FAILED"
    grep -v '^PASS' <<<"$out" >&2
    fail=1
  fi
done
[ "$fail" = 0 ] && echo "全部通過：$total 項"
exit "$fail"
