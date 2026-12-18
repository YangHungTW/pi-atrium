#!/usr/bin/env bash
# Runs every test against a throwaway HOME: installs pi-atrium there with install.sh, then drives
# real pi sessions with a scripted model, real git repos and fake `gh` / `hc` / `herdr-app`.
# Nothing touches your own ~/.pi, AWS, GitHub or herdr.
set -euo pipefail
# Whatever PI_ATRIUM_* we inherit (an agent's session carries PI_ATRIUM_HOME=~/.pi/atrium and more) points at
# the real install: install.sh and the tests would use it. All of them go, by prefix, not by a list that
# could miss one; the ones the tests need are set again below. test/env-isolation.test.mjs checks it.
for v in $(compgen -e); do
  case "$v" in PI_ATRIUM_*) unset "$v" ;; esac
done
# A PATH entry under the real ~/.pi (an agent's session puts ~/.pi/agent/bin there) goes too: looking a
# command up in it reads the real ~/.pi, which the real-home check at the end counts as touched.
KEEP_PATH=""
IFS=: read -r -a PATH_DIRS <<<"$PATH"
for d in "${PATH_DIRS[@]}"; do
  case "$d" in "$HOME/.pi" | "$HOME/.pi/"*) ;; *) KEEP_PATH="$KEEP_PATH${KEEP_PATH:+:}$d" ;; esac
done
export PATH="$KEEP_PATH"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
[ -x node_modules/.bin/pi ] || { echo "請先執行 npm install" >&2; exit 1; }

# not under /tmp: the permission gate allows /tmp, so tests there could not see "outside the project" writes
WORK="$(mktemp -d "$ROOT/.test-work-XXXXXX")"

# Nothing outlives the run. The install and each lane run in a process group of their own (set -m), so a group
# and everything started in it end together. Every group is ended on TERM, INT, HUP, on our own exit, and when
# whoever started us is gone: `perl -e 'alarm 900; exec …' npm test` sends its SIGALRM to npm only, and
# nothing tells us, so we look (abandoned). Only our own groups: never pkill or killall.
PGIDS=()
end_groups() {
  [ "${#PGIDS[@]}" -gt 0 ] || return 0
  local g left
  for g in "${PGIDS[@]}"; do kill -TERM -- "-$g" 2>/dev/null || true; done
  for _ in 1 2 3 4 5; do
    left=0
    for g in "${PGIDS[@]}"; do kill -0 -- "-$g" 2>/dev/null && left=1; done
    [ "$left" = 0 ] && return 0
    sleep 0.1
  done
  for g in "${PGIDS[@]}"; do kill -KILL -- "-$g" 2>/dev/null || true; done
}
# the groups first, then the work folder (large after a full run: removing it can take a while)
trap 'end_groups; rm -rf "$WORK"' EXIT
trap 'exit 143' TERM
trap 'exit 130' INT
trap 'exit 129' HUP
# who started us, up to launchd: when one of them is gone, we have been left behind
ANCESTORS=""
a=$PPID
while [ -n "$a" ] && [ "$a" -gt 1 ]; do
  ANCESTORS="$ANCESTORS${ANCESTORS:+,}$a"
  a="$(ps -o ppid= -p "$a" | tr -d ' ')"
done
abandoned() {
  [ -n "$ANCESTORS" ] || return 1
  [ "$(ps -o pid= -p "$ANCESTORS" | wc -l | tr -d ' ')" != "$(tr ',' '\n' <<<"$ANCESTORS" | wc -l | tr -d ' ')" ]
}
# in_group CMD...: run CMD in a process group of its own, in the background (its pid is the group's id)
in_group() {
  set -m
  "$@" &
  PGIDS+=("$!")
  set +m
}
# await PID: wait for it, watching for being left behind meanwhile; returns its exit status
await() {
  while kill -0 "$1" 2>/dev/null; do
    if abandoned; then
      echo "test/run.sh：啟動它的程序已經結束，停止所有測試" >&2
      exit 143
    fi
    sleep 0.2
  done
  wait "$1"
}
export PIKIT_TEST_HOME="$WORK/home" PIKIT_TEST_TMP="$WORK/tmp"
# WORK is inside this checkout: git in a test folder that is not a repo itself must not find this one (a
# folder in it would count as a project's main checkout, lib/main-checkout.ts). Repos the tests make still work.
export GIT_CEILING_DIRECTORIES="$WORK"
mkdir -p "$PIKIT_TEST_HOME/shim" "$PIKIT_TEST_TMP"
ln -s "$ROOT/node_modules/.bin/pi" "$PIKIT_TEST_HOME/shim/pi"

# Your own ~/.pi stays untouched: every node process started from here on (installs, tests, the pi
# sessions and bin/pi-atrium they start) loads test/home-guard.mjs, which logs any fs call naming a
# path under the real ~/.pi. The log must stay empty (checked at the end).
NODE_BIN="$(node -p process.execPath)" # resolved now: a version manager's shim may not work under the test HOME
export PIKIT_REAL_HOME="$HOME" PIKIT_HOME_GUARD_LOG="$WORK/home-guard.log"
export NODE_OPTIONS="${NODE_OPTIONS:+$NODE_OPTIONS }--import=$ROOT/test/home-guard.mjs"
# ...and test/no-real-remote.mjs: their git reaches local remotes only and no repo above the test folders, also
# in a pi session's bash tool, and a test file stops when the test folders or the install are not right. The
# test files that run git or pi sessions import it too, so one run with plain node is guarded as well.
export NODE_OPTIONS="$NODE_OPTIONS --import=$ROOT/test/no-real-remote.mjs"
: >"$PIKIT_HOME_GUARD_LOG"
# The bash tool passes on only the variables on its list (extensions/lib/shell-env.ts): add the guard's, so the
# node processes a command starts in a test are watched too.
export PI_ATRIUM_SHELL_ENV_ALLOW="NODE_OPTIONS:PIKIT_*"
# The dispatcher's once-a-minute round (extensions/board.ts: kept reports, the watch) stays off: a scripted
# session must take no turn it did not script. test/watchdog.test.mjs tests the round itself.
export PI_ATRIUM_WATCH_EVERY_MS=0
# install.sh puts the development skills in ~/.agents/skills, where pi reads them. The test HOME's pi
# sessions are scripted and compared with fixtures, so the installs here put them in the work folder
# instead (test/skills-install.test.mjs tests the install itself).
export PI_ATRIUM_SKILLS_DIR="$WORK/agent-skills"
# Acceptance (extensions/lib/acceptance.ts) makes open_pr wait for a verifier's pass. The scripted flows here
# predate it and have no verifier, so it is off for them; test/acceptance.test.mjs tests acceptance itself.
# Not a PI_ATRIUM_ variable: baseline.test.mjs clears those to run on the defaults.
export PIKIT_TEST_SKIP_VERIFY=1

fail=0
total=0
# The install the tests run against (the test HOME every lane copies).
install_home() {
  # before any install: everything install.sh would write for the test HOME is under it, and no PI_ATRIUM_*
  # is set but the ones this file sets itself. Otherwise stop, with nothing installed.
  local v p
  for v in $(compgen -e); do
    case "$v" in
      PI_ATRIUM_SHELL_ENV_ALLOW | PI_ATRIUM_WATCH_EVERY_MS | PI_ATRIUM_SKILLS_DIR) ;;
      PI_ATRIUM_*)
        echo "test/run.sh：$v 還在環境裡，不執行安裝" >&2
        exit 1
        ;;
    esac
  done
  for p in "${PI_ATRIUM_HOME:-$PIKIT_TEST_HOME/.pi/atrium}" "${PI_ATRIUM_ENV:-$PIKIT_TEST_HOME/.pi/atrium.env}" \
    "${PI_ATRIUM_BIN:-$PIKIT_TEST_HOME/.local/bin}" "${PI_CODING_AGENT_DIR:-$PIKIT_TEST_HOME/.pi/agent}"; do
    case "$p" in
      "$PIKIT_TEST_HOME"/*) ;;
      *)
        echo "test/run.sh：安裝目的地 ${p} 不在測試 HOME（${PIKIT_TEST_HOME}）底下，不執行安裝" >&2
        exit 1
        ;;
    esac
    case "/$p/" in
      */../*)
        echo "test/run.sh：安裝目的地 ${p} 含有 ..，不執行安裝" >&2
        exit 1
        ;;
    esac
  done
  install_test_home() {
    HOME="$PIKIT_TEST_HOME" PATH="$PIKIT_TEST_HOME/shim:$PATH" PI_ATRIUM_PROVIDER=amazon-bedrock AWS_PROFILE=test AWS_REGION=us-east-1 \
      PI_OWNER_MODEL=test-owner PI_WORKER_MODEL=test-worker PI_ATRIUM_PROJECTS_ROOT="$PIKIT_TEST_TMP/projects" \
      bash ./install.sh --yes --skip-herdr >"$WORK/install.log" 2>&1
  }
  in_group install_test_home
  if ! await "${PGIDS[${#PGIDS[@]} - 1]}"; then
    echo "install.sh 失敗：" >&2
    cat "$WORK/install.log" >&2
    exit 1
  fi
  # PIKIT_STOP_AFTER_INSTALL=1: stop here, the install done (test/env-isolation.test.mjs)
  if [ "${PIKIT_STOP_AFTER_INSTALL:-}" = 1 ]; then
    [ -f "$PIKIT_TEST_HOME/.pi/atrium/package.json" ] || { echo "test/run.sh：測試 HOME 裡沒有安裝" >&2; exit 1; }
    echo "install-only: ok $PIKIT_TEST_HOME/.pi/atrium"
    exit 0
  fi
  # everything the tests run directly is new here: let macOS check it now, all at once (test/exec-ready.mjs)
  "$NODE_BIN" test/exec-ready.mjs bin/pi-* "$PIKIT_TEST_HOME"/.pi/atrium/bin/pi-* "$ROOT/node_modules/.bin/pi"
}
# The install, and the checks of the install itself (a full run only).
install_and_check() {
  install_home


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

  # backpressure: a fresh install sets no limit; --reconfigure keeps a limit the person already set
  printf '%-16s ' "install-limit"
  echo "export PI_ATRIUM_MAX_AWAITING='2'" >>"$M/.pi/atrium.env"
  if grep -q "^export PI_ATRIUM_MAX_AWAITING=''$" "$PIKIT_TEST_HOME/.pi/atrium.env" \
    && env -u PI_ATRIUM_MAX_AWAITING HOME="$M" PATH="$M/shim:$PATH" bash ./install.sh --yes --skip-herdr --reconfigure >"$WORK/reconfigure.log" 2>&1 \
    && grep -q "^export PI_ATRIUM_MAX_AWAITING='2'$" "$M/.pi/atrium.env"; then
    echo "ok"
  else
    echo "FAILED"
    cat "$WORK/reconfigure.log" >&2
    grep -H MAX_AWAITING "$PIKIT_TEST_HOME/.pi/atrium.env" "$M/.pi/atrium.env" >&2
    fail=1
  fi

  # (atrium.json here has "allowWrite": [] so --yes leaves it alone, as allowCommands does below; install-awrite
  # tests allowWrite itself, an upgrade included)
  # the old automatic limit: '3' is turned off with a notice, any other value stays,
  # atrium.json is created once; later installs only add a missing allowCommands, every other setting stays
  printf '%-16s ' "install-migrate"
  O="$WORK/old-home"
  K="$WORK/keep-home"
  for h in "$O" "$K"; do
    mkdir -p "$h/.pi" "$h/shim"
    ln -s "$ROOT/node_modules/.bin/pi" "$h/shim/pi"
  done
  printf "export PI_ATRIUM_PROVIDER=''\nexport PI_ATRIUM_PROJECTS_ROOT='%s'\nexport PI_ATRIUM_MAX_AWAITING='3'\n" "$PIKIT_TEST_TMP/old-projects" >"$O/.pi/atrium.env"
  printf "export PI_ATRIUM_PROVIDER=''\nexport PI_ATRIUM_PROJECTS_ROOT='%s'\nexport PI_ATRIUM_MAX_AWAITING='4'\n" "$PIKIT_TEST_TMP/old-projects" >"$K/.pi/atrium.env"
  echo '{ "backpressure": { "maxAwaiting": 5 }, "allowWrite": [] }' >"$O/.pi/atrium.json"
  cp "$O/.pi/atrium.json" "$WORK/atrium.json.before"
  # install_in HOME [--reconfigure]
  install_in() { env -u PI_ATRIUM_MAX_AWAITING -u PI_ATRIUM_CONFIG HOME="$1" PATH="$1/shim:$PATH" bash ./install.sh --yes --skip-herdr ${2:+"$2"}; }
  if grep -q '"maxAwaiting": null' "$PIKIT_TEST_HOME/.pi/atrium.json" \
    && install_in "$O" >"$WORK/old.log" 2>&1 \
    && grep -q "^# export PI_ATRIUM_MAX_AWAITING='3'" "$O/.pi/atrium.env" \
    && ! grep -q "^export PI_ATRIUM_MAX_AWAITING" "$O/.pi/atrium.env" \
    && grep -q "已停用.*PI_ATRIUM_MAX_AWAITING='3'" "$WORK/old.log" \
    && "$NODE_BIN" -e 'const [a, b] = process.argv.slice(1).map((f) => JSON.parse(require("fs").readFileSync(f, "utf8")));
      const { allowCommands, ...rest } = a; process.exit(Array.isArray(allowCommands) && allowCommands.length && JSON.stringify(rest) === JSON.stringify(b) ? 0 : 1)' \
      "$O/.pi/atrium.json" "$WORK/atrium.json.before" \
    && cp "$O/.pi/atrium.json" "$WORK/atrium.json.after" \
    && install_in "$O" --reconfigure >"$WORK/old-reconfigure.log" 2>&1 \
    && grep -q "^export PI_ATRIUM_MAX_AWAITING=''$" "$O/.pi/atrium.env" \
    && cmp -s "$O/.pi/atrium.json" "$WORK/atrium.json.after" \
    && install_in "$K" >"$WORK/keep.log" 2>&1 \
    && grep -q "^export PI_ATRIUM_MAX_AWAITING='4'$" "$K/.pi/atrium.env" \
    && ! grep -q "已停用.*PI_ATRIUM_MAX_AWAITING" "$WORK/keep.log" \
    && grep -q '"maxAwaiting": null' "$K/.pi/atrium.json"; then
    echo "ok"
  else
    echo "FAILED"
    cat "$WORK/old.log" "$WORK/keep.log" >&2 2>/dev/null || true
    grep -H MAX_AWAITING "$O/.pi/atrium.env" "$K/.pi/atrium.env" >&2 || true
    cat "$O/.pi/atrium.json" >&2
    fail=1
  fi

  # the global allowlist: a fresh install adds the default list to atrium.json and records it as approved;
  # a list the person has (even an empty one) is never changed or approved by the installer
  printf '%-16s ' "install-allow"
  E="$WORK/allow-home"
  mkdir -p "$E/.pi" "$E/shim"
  ln -s "$ROOT/node_modules/.bin/pi" "$E/shim/pi"
  printf "export PI_ATRIUM_PROVIDER=''\nexport PI_ATRIUM_PROJECTS_ROOT='%s'\n" "$PIKIT_TEST_TMP/old-projects" >"$E/.pi/atrium.env"
  echo '{ "allowCommands": [], "allowWrite": [] }' >"$E/.pi/atrium.json"
  cp "$E/.pi/atrium.json" "$WORK/allow-before.json"
  if "$NODE_BIN" -e '
      const fs = require("fs"); const crypto = require("crypto"); const [cfg, approvals, defaults] = process.argv.slice(1);
      const list = JSON.parse(fs.readFileSync(cfg, "utf8")).allowCommands;
      const want = JSON.parse(fs.readFileSync(defaults, "utf8")).map((e) => e.command);
      const fp = crypto.createHash("sha256").update(JSON.stringify(list)).digest("hex");
      process.exit(JSON.stringify(list) === JSON.stringify(want) && JSON.parse(fs.readFileSync(approvals, "utf8"))[cfg] === fp ? 0 : 1)' \
      "$PIKIT_TEST_HOME/.pi/atrium.json" "$PIKIT_TEST_HOME/.pi/atrium-state/allow-approvals.json" "$ROOT/extensions/lib/default-allow-commands.json" \
    && grep -q "全域免確認清單" "$WORK/install.log" \
    && install_in "$E" >"$WORK/allow.log" 2>&1 \
    && cmp -s "$E/.pi/atrium.json" "$WORK/allow-before.json" \
    && ! grep -qF "$E/.pi/atrium.json" "$E/.pi/atrium-state/allow-approvals.json" 2>/dev/null \
    && grep -q "沿用你在 .* 的 allowCommands" "$WORK/allow.log"; then
    echo "ok"
  else
    echo "FAILED"
    cat "$WORK/allow.log" >&2 2>/dev/null || true
    cat "$PIKIT_TEST_HOME/.pi/atrium.json" "$E/.pi/atrium.json" >&2
    fail=1
  fi

  # prompt cache lifetimes (extensions/lib/prompt-cache.ts): a role model that is Claude on Bedrock or OpenRouter
  # is listed and, asked interactively, "n" leaves models.json alone; --yes adds promptCache for each (the owner's
  # Bedrock model and the worker's OpenRouter one, not the GPT), keeping what models.json had; the next install
  # has nothing left to add and does not list them again.
  printf '%-16s ' "install-cache"
  C="$WORK/cache-home"
  mkdir -p "$C/.pi/agent" "$C/shim"
  ln -s "$ROOT/node_modules/.bin/pi" "$C/shim/pi"
  {
    echo "export PI_ATRIUM_PROVIDER=''"
    echo "export PI_ATRIUM_PROJECTS_ROOT='$PIKIT_TEST_TMP/old-projects'"
    echo "export PI_OWNER_MODEL='amazon-bedrock/us.anthropic.claude-opus-5-5'"
    echo "export PI_DISPATCHER_MODEL='openai/gpt-5.5'"
    echo "export PI_WORKER_MODEL='openrouter/anthropic/claude-sonnet-5.5'"
  } >"$C/.pi/atrium.env"
  echo '{ "allowCommands": [], "allowWrite": [] }' >"$C/.pi/atrium.json"
  echo '{ "providers": { "anthropic": { "baseUrl": "https://proxy.example" } } }' >"$C/.pi/agent/models.json"
  cp "$C/.pi/agent/models.json" "$WORK/models-before.json"
  printf 'n\n' >"$WORK/cache-answers"
  if env -u PI_ATRIUM_CONFIG -u PI_CODING_AGENT_DIR HOME="$C" PATH="$C/shim:$PATH" PI_ATRIUM_TTY="$WORK/cache-answers" \
      bash ./install.sh --skip-herdr >"$WORK/cache-no.log" 2>&1 \
    && grep -q "amazon-bedrock/us.anthropic.claude-opus-5-5" "$WORK/cache-no.log" \
    && grep -q "openrouter/anthropic/claude-sonnet-5.5" "$WORK/cache-no.log" \
    && cmp -s "$C/.pi/agent/models.json" "$WORK/models-before.json" \
    && env -u PI_ATRIUM_CONFIG -u PI_CODING_AGENT_DIR HOME="$C" PATH="$C/shim:$PATH" bash ./install.sh --yes --skip-herdr >"$WORK/cache-yes.log" 2>&1 \
    && "$NODE_BIN" -e 'const m = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); const pc = JSON.stringify({ short: 300, long: 3600 });
      process.exit(m.providers.anthropic.baseUrl === "https://proxy.example"
        && JSON.stringify(m.providers["amazon-bedrock"].modelOverrides["us.anthropic.claude-opus-5-5"].promptCache) === pc
        && JSON.stringify(m.providers.openrouter.modelOverrides["anthropic/claude-sonnet-5.5"].promptCache) === pc
        && !m.providers.openai ? 0 : 1)' "$C/.pi/agent/models.json" \
    && env -u PI_ATRIUM_CONFIG -u PI_CODING_AGENT_DIR HOME="$C" PATH="$C/shim:$PATH" bash ./install.sh --yes --skip-herdr >"$WORK/cache-again.log" 2>&1 \
    && ! grep -q "prompt cache" "$WORK/cache-again.log"; then
    echo "ok"
  else
    echo "FAILED"
    cat "$WORK/cache-no.log" "$WORK/cache-yes.log" "$WORK/cache-again.log" >&2 2>/dev/null || true
    cat "$C/.pi/agent/models.json" >&2
    fail=1
  fi

  # allowWrite: an interactive install (answers from a file, PI_ATRIUM_TTY) offers ~/pi-tasks, ~/.herdr and ~/.pi;
  # Enter writes them and records that list as approved, more can be added, "n" drops them (an empty list when
  # nothing else is typed). --yes writes the defaults, approved, too (the test HOME is installed that way). A list
  # already there (even an empty one) stays on the next install, --yes included; an older atrium.json without one
  # gets the defaults from --yes, its other settings kept (upgrade). With no terminal to answer from
  # (PI_ATRIUM_TTY names no file) and no --yes, nothing is written or approved.
  printf '%-16s ' "install-awrite"
  # aw_home NAME: a home with atrium.env and no atrium.json
  aw_home() {
    mkdir -p "$WORK/aw-$1/.pi" "$WORK/aw-$1/shim"
    ln -sfn "$ROOT/node_modules/.bin/pi" "$WORK/aw-$1/shim/pi"
    printf "export PI_ATRIUM_PROVIDER=''\nexport PI_ATRIUM_PROJECTS_ROOT='%s'\n" "$PIKIT_TEST_TMP/old-projects" >"$WORK/aw-$1/.pi/atrium.env"
  }
  # aw_install NAME LOG ANSWER-FILE [ARGS]: install.sh in that home, answers from that file
  aw_install() {
    env -u PI_ATRIUM_CONFIG HOME="$WORK/aw-$1" PATH="$WORK/aw-$1/shim:$PATH" PI_ATRIUM_TTY="$3" \
      bash ./install.sh --skip-herdr ${4:+"$4"} >"$WORK/$2.log" 2>&1
  }
  # aw_has HOME EXPECTED-JSON: allowWrite in its atrium.json is that, and that list is approved
  aw_has() {
    HOME="$1" "$NODE_BIN" -e '
      const fs = require("fs"); const path = require("path"); const crypto = require("crypto"); const os = require("os");
      const [cfg, approvals, want] = process.argv.slice(1);
      const list = JSON.parse(fs.readFileSync(cfg, "utf8")).allowWrite;
      const resolved = list.map((f) => path.resolve(f.startsWith("~/") ? path.join(os.homedir(), f.slice(1)) : f));
      const fp = crypto.createHash("sha256").update(JSON.stringify(resolved)).digest("hex");
      process.exit(JSON.stringify(list) === want && JSON.parse(fs.readFileSync(approvals, "utf8"))[`${cfg}#allowWrite`] === fp ? 0 : 1)' \
      "$1/.pi/atrium.json" "$1/.pi/atrium-state/allow-approvals.json" "$2"
  }
  # aw_case NAME ANSWERS EXPECTED-JSON: a new home installed interactively with these answers
  aw_case() {
    aw_home "$1"
    printf '%b' "$2" >"$WORK/aw-$1.answers"
    aw_install "$1" "aw-$1" "$WORK/aw-$1.answers" && aw_has "$WORK/aw-$1" "$3"
  }
  # aw_same NAME LOG ARGS...: install again (no answers given), atrium.json unchanged, no question asked
  aw_same() {
    local n="$1" log="$2"
    shift 2
    cp "$WORK/aw-$n/.pi/atrium.json" "$WORK/aw-$n.before" \
      && aw_install "$n" "$log" "$WORK/aw-enter.answers" "$@" \
      && cmp -s "$WORK/aw-$n/.pi/atrium.json" "$WORK/aw-$n.before" \
      && grep -q "沿用 .* 的 allowWrite" "$WORK/$log.log" && ! grep -q "用這些預設嗎" "$WORK/$log.log"
  }
  AWD='"~/pi-tasks","~/.herdr","~/.pi"'
  if aw_has "$PIKIT_TEST_HOME" "[$AWD]" && grep -q -- "--yes：免確認寫入的資料夾用預設 ~/pi-tasks、~/.herdr、~/.pi" "$WORK/install.log" \
    && aw_case enter '\n' "[$AWD]" \
    && grep -q "預設：~/pi-tasks、~/.herdr、~/.pi" "$WORK/aw-enter.log" \
    && grep -q "^    .*~/.pi/agent 的全域規則" "$WORK/aw-enter.log" && grep -q "確認紀錄（flow/）、機密檔照舊受保護" "$WORK/aw-enter.log" \
    && aw_case more '\n~/notes\nrelative\n~/.pi\n' "[$AWD,\"~/notes\"]" \
    && aw_case none 'n\n' '[]' \
    && aw_case own 'n\n~/notes\n' '["~/notes"]' \
    && aw_same own aw-own-again && grep -q "allowWrite（1 個資料夾）" "$WORK/aw-own-again.log" \
    && aw_same none aw-none-yes --yes && grep -q "allowWrite（0 個資料夾）" "$WORK/aw-none-yes.log" \
    && aw_home upgrade && echo '{ "backpressure": { "maxAwaiting": 5 }, "allowCommands": ["make"] }' >"$WORK/aw-upgrade/.pi/atrium.json" \
    && aw_install upgrade aw-upgrade "$WORK/aw-no-such-file" --yes && aw_has "$WORK/aw-upgrade" "[$AWD]" \
    && "$NODE_BIN" -e 'const c = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
      process.exit(c.backpressure.maxAwaiting === 5 && JSON.stringify(c.allowCommands) === "[\"make\"]" ? 0 : 1)' "$WORK/aw-upgrade/.pi/atrium.json" \
    && aw_home notty && aw_install notty aw-notty "$WORK/aw-no-such-file" \
    && grep -q "沒有終端可以回答，沒有設定.*--reconfigure.*--yes" "$WORK/aw-notty.log" && ! grep -q "用這些預設嗎" "$WORK/aw-notty.log" \
    && "$NODE_BIN" -e 'process.exit(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).allowWrite === undefined ? 0 : 1)' \
      "$WORK/aw-notty/.pi/atrium.json" \
    && ! grep -q "allowWrite" "$WORK/aw-notty/.pi/atrium-state/allow-approvals.json"; then
    echo "ok"
  else
    echo "FAILED"
    cat "$WORK"/aw-*.log >&2 2>/dev/null || true
    cat "$PIKIT_TEST_HOME/.pi/atrium.json" "$WORK"/aw-*/.pi/atrium.json >&2 2>/dev/null || true
    fail=1
  fi

  # macOS /bin/bash 3.2 reads non-ASCII bytes as part of a variable name: a variable written right
  # before a CJK character (e.g. "$var" then "、") turns into an unknown name and breaks under
  # set -u. Every variable right before non-ASCII text must be written ${var}.
  # perl, not grep -P: macOS grep has no -P, and an error there would read as "nothing found".
  printf '%-16s ' "shell-vars"
  if ! bad="$(perl -ne 'print "$ARGV:$.: $_" if /\$[A-Za-z_][A-Za-z0-9_]*[^\x00-\x7F]/; close ARGV if eof' install.sh uninstall.sh bin/* test/run.sh scripts/*.sh)"; then
    echo "FAILED：perl 無法執行"
    fail=1
  elif [ -n "$bad" ]; then
    echo "FAILED"
    echo "$bad" >&2
    fail=1
  else
    echo "ok"
  fi

  # the guard itself: it sees named imports, fs/promises and child processes (checked against a stand-in
  # home, so this check does not touch the real ~/.pi either)
  printf '%-16s ' "home-guard"
  G="$WORK/guard-probe"
  mkdir -p "$G/.pi"
  if PIKIT_REAL_HOME="$G" PIKIT_HOME_GUARD_LOG="$G/log" "$NODE_BIN" --input-type=module -e "
  import { existsSync } from 'node:fs';
  import { readFile } from 'node:fs/promises';
  import { execFileSync } from 'node:child_process';
  existsSync('$G/.pi/atrium.json');
  await readFile('$G/.pi/board/x.json').catch(() => {});
  execFileSync(process.execPath, ['-e', 'require(\"fs\").writeFileSync(\"$G/.pi/w\", \"x\")']);
  existsSync('$G/.pine'); existsSync('$G/elsewhere');
  " && [ "$(grep -c '' "$G/log")" = 3 ] && grep -q "existsSync $G/.pi/atrium.json" "$G/log" \
    && grep -q "readFile $G/.pi/board/x.json" "$G/log" && grep -q "writeFileSync $G/.pi/w" "$G/log"; then
    echo "ok"
  else
    echo "FAILED"
    cat "$G/log" >&2 2>/dev/null || true
    fail=1
  fi
}
# (an if, not ||: set -e stays on inside the function)
# Chosen lanes (PIKIT_RUN_LANES) get the install without its checks, so the tests find the HOME they expect.
# Not for fixtures/ lanes: test/orphans.test.mjs runs those fake lanes, which need no install.
if [ -z "${PIKIT_RUN_LANES:-}" ]; then
  install_and_check
elif [[ "${PIKIT_RUN_LANES}" != *fixtures/* ]]; then
  install_home
fi

# The tests run in lanes side by side (one after another took over 8 minutes), the slowest (sandbox,
# sandbox-rules, confirm-policy, baseline, engine) each in its own lane. Not many more lanes: the runs mostly
# wait on macOS checking each program they start, and more at once only makes that queue longer.
# Each lane has its own copy of the test HOME, so lanes share nothing (each test keeps to its own folder
# under PIKIT_TEST_TMP). Within a lane, one after another as before (approvals uses the repo security makes).
# Each test runs with HOME and the settings file in its lane's HOME.
# `bash test/run.sh slow` (npm run test:slow) runs only the slow test left out of npm test (the gate):
# install-elsewhere, a fresh clone installed from scratch (the install, not a security boundary). Every
# plan's checker runs it.
ORDER="env-isolation research no-real-remote pr-update rules ask-stats config watchdog merge-watch blocked away procs load board-write owner-handover owner-report skills-install acceptance test-changes gate-reuse engine security approvals multi-project verification tasks admin flow providers system-prompt flow-store dispatcher-hands-off agent-restart worker-tier owner-context prompt-cache sweep owner-widget role-views screens tool-views branch-name progress review-policy pr-limit gate-full simple-fix lifecycle worktree-only routine ask-relax scratch-rules bypass-fix orphans permission-asks ask-relay confirm-policy confirm-sites engine-guard shell-env sandbox sandbox-rest sandbox-rules baseline herdr-layout herdr-mod agent-names allow-write"
LANES=(
  "sandbox security approvals"
  "sandbox-rules no-real-remote pr-update rules ask-stats config watchdog merge-watch blocked away procs load skills-install acceptance test-changes gate-reuse system-prompt shell-env orphans"
  "confirm-policy tasks worktree-only research routine ask-relax scratch-rules bypass-fix env-isolation"
  "baseline sandbox-rest"
  "engine flow"
  "engine-guard confirm-sites admin flow-store dispatcher-hands-off board-write owner-handover owner-report agent-restart worker-tier owner-context prompt-cache sweep owner-widget role-views screens tool-views branch-name progress review-policy pr-limit gate-full simple-fix lifecycle"
  "verification providers multi-project permission-asks ask-relay herdr-layout herdr-mod agent-names allow-write"
)
if [ "${1:-}" = slow ]; then
  ORDER="install-elsewhere"
  LANES=("install-elsewhere")
fi
# PIKIT_RUN_LANES="a b;c": only these, in these lanes (test/orphans.test.mjs runs a small run.sh this way)
if [ -n "${PIKIT_RUN_LANES:-}" ]; then
  IFS=';' read -r -a LANES <<<"$PIKIT_RUN_LANES"
  ORDER="${PIKIT_RUN_LANES//;/ }"
fi
run_lane() {
  local tests="$1" H="$2" t f t0
  for t in $tests; do
    f="${t//\//_}" # a test in a folder (fixtures/…): its files named without the slash
    t0=$SECONDS
    if HOME="$H" PIKIT_TEST_HOME="$H" PI_ATRIUM_CONFIG="$H/.pi/atrium.json" "$NODE_BIN" --experimental-strip-types --no-warnings "test/$t.test.mjs" >"$WORK/out-$f" 2>&1; then
      echo 0 >"$WORK/rc-$f"
    else
      echo 1 >"$WORK/rc-$f"
    fi
    echo $((SECONDS - t0)) >"$WORK/sec-$f"
    echo "  （${t} 跑完，$((SECONDS - t0)) 秒）" >&2
  done
}
lane=0
for tests in "${LANES[@]}"; do
  lane=$((lane + 1))
  H="$WORK/home-$lane"
  cp -R "$PIKIT_TEST_HOME" "$H"
  in_group run_lane "$tests" "$H"
done
for g in "${PGIDS[@]}"; do await "$g" || true; done

for t in $ORDER; do
  printf '%-16s ' "$t"
  f="${t//\//_}"
  out="$(cat "$WORK/out-$f" 2>/dev/null || echo "沒有執行")"
  secs="$(cat "$WORK/sec-$f" 2>/dev/null || echo "?")"
  if [ "$(cat "$WORK/rc-$f" 2>/dev/null)" = 0 ]; then
    # PASS lines, or node:test's ✔ for the tests written with it (herdr-layout, herdr-mod)
    n="$(grep -c -E '^(PASS|✔ )' <<<"$out" || true)"
    total=$((total + n))
    echo "$n passed (${secs}s)"
    # a test that cannot run here says why (sandbox: not macOS)
    grep '^SKIP' <<<"$out" >&2 || true
  else
    echo "FAILED (${secs}s)"
    grep -v '^PASS' <<<"$out" >&2
    fail=1
  fi
done

# nothing above read or wrote the real ~/.pi
printf '%-16s ' "real-home"
if [ -s "$PIKIT_HOME_GUARD_LOG" ]; then
  echo "FAILED：測試碰到了 $PIKIT_REAL_HOME/.pi"
  sort -u -k2 "$PIKIT_HOME_GUARD_LOG" | head -20 >&2
  fail=1
else
  echo "ok"
fi
[ "$fail" = 0 ] && echo "全部通過：$total 項"
exit "$fail"
