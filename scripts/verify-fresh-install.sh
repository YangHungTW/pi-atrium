#!/usr/bin/env bash
# Installs pi-atrium the way docs/install-elsewhere.md says, starting from a git clone of this repo's
# HEAD, into a throwaway HOME and data folder, then checks it. Nothing is written outside that folder,
# your own ~/.pi stays as it was, and the folder is removed at the end. Safe to run again.
#
#   scripts/verify-fresh-install.sh                  on this machine
#   scripts/verify-fresh-install.sh --docker IMAGE   then once more inside a container (any image with
#                                                    node 22.19+ and bash; it runs with no network)
#
# pi is never installed globally: the install uses this checkout's node_modules/.bin/pi (run `npm ci`
# here first). Nothing is downloaded. herdr is skipped (--skip-herdr).
# Prints PASS / FAIL lines (npm run test:slow runs this through test/install-elsewhere.test.mjs); exits 1 on a FAIL.
set -euo pipefail

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
fails=0
pass() { echo "PASS  $1"; }
fail() {
  echo "FAIL  $1"
  fails=$((fails + 1))
}
# check "what" command...: PASS when the command succeeds
check() {
  local name="$1"
  shift
  if "$@"; then pass "$name"; else fail "$name"; fi
}
note() { echo "注意  $1"; }

# ---- inside: install from the clone in $1 and check it (on this machine, or in the container) ----------
# inside WORK PI_BIN NODE_BIN EXPECT_COMMIT
inside() {
  local work pi_bin="$2" node_bin="$3" head="$4"
  work="$(cd "$1" && pwd)"
  local home="$work/home" data="$work/data" clone="$work/src"
  mkdir -p "$home/shim" "$work/tmp" "$work/projects" "$work/nopi"
  # pi from this checkout, not installed anywhere; node, npm and git alone (no pi) for the checks without pi
  ln -sfn "$pi_bin" "$home/shim/pi"
  ln -sfn "$node_bin" "$work/nopi/node"
  [ -e "$(dirname "$node_bin")/npm" ] && ln -sfn "$(dirname "$node_bin")/npm" "$work/nopi/npm"
  if command -v git >/dev/null; then ln -sfn "$(command -v git)" "$work/nopi/git"; fi
  local base="/usr/bin:/bin:/usr/sbin:/sbin"
  local path_pi="$home/shim:$work/nopi:$base" path_nopi="$work/nopi:$base"

  # every node process records writes outside the work folder (pi, install.sh's node -e, pi-atrium)
  cat >"$work/write-guard.mjs" <<'GUARD_EOF'
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
const roots = (process.env.WRITE_GUARD_ROOTS ?? "").split(":").filter(Boolean);
const log = process.env.WRITE_GUARD_LOG;
const WRITES = /^(write|append|mkdir|mkdtemp|rm|rmdir|unlink|rename|copyFile|cp|symlink|link|truncate|ftruncate|chmod|chown|utimes|lchown|lutimes|createWriteStream)/;
const pathOf = (p) => (typeof p === "string" ? p : p instanceof URL && p.protocol === "file:" ? fileURLToPath(p) : Buffer.isBuffer(p) ? p.toString() : undefined);
const outside = (p) => {
  const s = pathOf(p);
  if (s === undefined) return false;
  const abs = resolve(s);
  return !abs.startsWith("/dev/") && !roots.some((r) => abs === r || abs.startsWith(`${r}/`));
};
const writeFlags = (f) => (typeof f === "string" ? /[wa+]/.test(f) : typeof f === "number" ? (f & (fs.constants.O_WRONLY | fs.constants.O_RDWR | fs.constants.O_CREAT)) !== 0 : false);
const append = fs.appendFileSync;
if (roots.length && log) {
  const wrap = (owner, name) => {
    const fn = owner[name];
    if (typeof fn !== "function" || fn.__writeGuard) return;
    const isOpen = /^open(Sync)?$/.test(name);
    if (!isOpen && !WRITES.test(name)) return;
    const guarded = function (...args) {
      const targets = isOpen ? (writeFlags(args[1]) ? [args[0]] : []) : /^(rename|copyFile|cp|symlink|link)/.test(name) ? [args[1]] : [args[0]];
      for (const t of targets) if (outside(t)) try { append(log, `${process.pid} ${name} ${resolve(pathOf(t))}\n`); } catch {}
      return fn.apply(this, args);
    };
    Object.defineProperties(guarded, Object.getOwnPropertyDescriptors(fn));
    guarded.__writeGuard = true;
    owner[name] = guarded;
  };
  for (const name of Object.keys(fs)) wrap(fs, name);
  for (const name of Object.keys(fs.promises)) wrap(fs.promises, name);
  syncBuiltinESMExports();
}
GUARD_EOF
  : >"$work/writes.log"
  local roots
  roots="$(cd "$work" && pwd):$(cd "$work" && pwd -P)"

  # json CODE OUTPUT EXPR: the command exited with CODE and printed JSON `o` for which EXPR holds
  json() {
    "$node_bin" -e 'const [code, raw, head, expr] = process.argv.slice(1); let o;
      try { o = JSON.parse(raw); } catch { process.exit(1); }
      process.exit(new Function("o", "code", "head", `return (${expr});`)(o, code, head) ? 0 : 1);' "$1" "$2" "$head" "$3"
  }
  # shown under a FAIL
  why() { sed 's/^/    /' "$work/err"; }

  # run ENV... CMD: a clean environment, everything under the work folder
  run() {
    env -i HOME="$home" USER="${USER:-user}" LANG="${LANG:-C.UTF-8}" TMPDIR="$work/tmp" \
      XDG_CONFIG_HOME="$home/.config" XDG_DATA_HOME="$home/.local/share" XDG_CACHE_HOME="$home/.cache" XDG_STATE_HOME="$home/.local/state" \
      npm_config_cache="$work/npm-cache" PI_ATRIUM_DATA="$data" \
      NODE_OPTIONS="--import=$work/write-guard.mjs" WRITE_GUARD_ROOTS="$roots" WRITE_GUARD_LOG="$work/writes.log" \
      "$@"
  }

  # 1. install.sh, as the document says (no questions, no herdr, pi's own default models).
  # install.sh needs git (a container may have none): then the checks below run from the clone's bin/.
  local bin="$home/.local/bin" installed=1
  if [ ! -e "$work/nopi/git" ]; then
    installed=0
    bin="$clone/bin"
    note "這個環境沒有 git：install.sh 一開始就要 git，所以不安裝，下面的檢查直接用 clone 的 bin/"
  fi
  if [ "$installed" = 1 ]; then
    if run PATH="$path_pi" PI_ATRIUM_PROVIDER='' PI_ATRIUM_PROJECTS_ROOT="$work/projects" \
      bash "$clone/install.sh" --yes --skip-herdr >"$work/install.log" 2>&1; then
      pass "install.sh --yes --skip-herdr：從 clone 安裝成功"
    else
      fail "install.sh --yes --skip-herdr：從 clone 安裝成功"
      sed 's/^/    /' "$work/install.log"
    fi
    check "安裝的檔案：~/.pi/atrium、~/.local/bin/pi-atrium、~/.pi/atrium.env，以及 PI_ATRIUM_DATA 底下的 atrium.json" \
      test -x "$home/.pi/atrium/bin/pi-atrium" -a -L "$home/.local/bin/pi-atrium" -a -f "$home/.pi/atrium.env" -a -f "$data/atrium.json"
    check "有 PI_ATRIUM_DATA：memory、ledger、board、atrium-state、tasks、atrium.json 都只建在它底下，~/.pi 沒有，也沒有 ~/pi-tasks" \
      sh -c "cd '$data' && test -d memory -a -d ledger -a -d board -a -d atrium-state -a -d tasks -a -f atrium.json && cd '$home' && ! ls -d .pi/memory .pi/ledger .pi/board .pi/atrium-state .pi/atrium.json pi-tasks 2>/dev/null"
    check "pi 是 repo 要求的版本：不會出現舊版警告" sh -c "! grep -q '低於這個 repo 要求' '$work/install.log'"
    check "atrium.env 的權限是 600" test "$(ls -l "$home/.pi/atrium.env" 2>/dev/null | cut -c1-10)" = "-rw-------"
    check "pi list 列出 ~/.pi/atrium（已註冊為 pi package）" \
      sh -c "env -i HOME='$home' PATH='$path_pi' TMPDIR='$work/tmp' pi list 2>/dev/null | grep -qF '$home/.pi/atrium'"
    if [ -n "$head" ]; then
      check "COMMIT 是 clone 的 HEAD" test "$(cat "$home/.pi/atrium/COMMIT" 2>/dev/null)" = "$head"
    fi
  fi

  # 2. engine info from the installed command
  local info err code
  set +e
  info="$(run PATH="$path_pi" "$bin/pi-atrium" engine info 2>"$work/err")"
  code=$?
  set -e
  check "engine info（有 pi）：exit 0、protocol 1、engine pi-atrium、pi.version 有值${head:+、commit 是 HEAD}" \
    json "$code" "$info" 'code === "0" && o.protocol === 1 && o.engine === "pi-atrium" && typeof o.pi?.version === "string" && (head === "" || o.commit === head)' || why
  set +e
  info="$(run PATH="$path_nopi" "$bin/pi-atrium" engine info 2>"$work/err")"
  code=$?
  set -e
  check "engine info（沒有 pi）：一樣 exit 0、protocol 1，pi.version 是 null" \
    json "$code" "$info" 'code === "0" && o.protocol === 1 && o.pi?.version === null' || why
  set +e
  info="$(run PATH="$path_nopi" "$bin/pi-atrium" status 2>"$work/err")"
  code=$?
  set -e
  check "status（沒有 pi）：exit 0、protocol 1，沒有需求、沒有等你處理的事" \
    json "$code" "$info" 'code === "0" && o.protocol === 1 && o.requirements.length === 0 && o.awaiting.count === 0' || why

  # 3. PI_ATRIUM_ENV names a file that is not there: config_missing, exit 6, never ~/.pi's settings
  set +e
  run PATH="$path_nopi" PI_ATRIUM_ENV="$work/missing/atrium.env" "$bin/pi-atrium" engine info >/dev/null 2>"$work/err"
  code=$?
  set -e
  err="$(cat "$work/err")"
  check "缺 atrium.env（PI_ATRIUM_ENV 指到不存在的檔案）：exit 6、error.kind 是 config_missing" \
    json "$code" "$err" 'code === "6" && o.protocol === 1 && o.error?.kind === "config_missing"' || why
  set +e
  run PATH="$path_nopi" PI_ATRIUM_ENV="$work/missing/atrium.env" "$bin/pi-dispatcher" --version >/dev/null 2>&1
  code=$?
  set -e
  check "缺 atrium.env 時啟動指令（pi-dispatcher）也是 exit 6，不會改用 ~/.pi 的設定" test "$code" = 6

  # 4. uninstall.sh, then --purge from the clone (the installed copy is gone by then)
  if [ "$installed" = 1 ]; then
    if run PATH="$path_pi" bash "$home/.pi/atrium/uninstall.sh" >"$work/uninstall.log" 2>&1 && [ ! -e "$home/.pi/atrium" ] && [ ! -L "$home/.local/bin/pi-atrium" ] && [ -f "$home/.pi/atrium.env" ] && [ -d "$data/board" ]; then
      pass "uninstall.sh：移除本體和啟動指令，保留 atrium.env 和資料"
    else
      fail "uninstall.sh：移除本體和啟動指令，保留 atrium.env 和資料"
      sed 's/^/    /' "$work/uninstall.log"
    fi
    # something of yours next to the office's data, and ~/.pi data of another install: both stay
    mkdir -p "$data/sessions" "$home/.pi/board"
    if run PATH="$path_pi" bash "$clone/uninstall.sh" --purge >"$work/purge.log" 2>&1 \
      && ! ls -d "$data/memory" "$data/ledger" "$data/board" "$data/atrium-state" "$data/atrium.json" 2>/dev/null \
      && [ -d "$data/sessions" ] && [ -d "$home/.pi/board" ] && [ -f "$home/.pi/atrium.env" ]; then
      pass "uninstall.sh --purge（有 PI_ATRIUM_DATA）：只刪它底下的資料，~/.pi 的 board 和 atrium.env 留著"
    else
      fail "uninstall.sh --purge（有 PI_ATRIUM_DATA）：只刪它底下的資料，~/.pi 的 board 和 atrium.env 留著"
      sed 's/^/    /' "$work/purge.log"
    fi
    rmdir "$home/.pi/board" 2>/dev/null || true

    # 5. without PI_ATRIUM_DATA: everything under ~/.pi as before, and --purge removes it there
    local h2="$work/home-nodata"
    mkdir -p "$h2"
    if run HOME="$h2" PI_ATRIUM_DATA= PATH="$path_pi" PI_ATRIUM_PROVIDER='' PI_ATRIUM_PROJECTS_ROOT="$work/projects" \
      bash "$clone/install.sh" --yes --skip-herdr >"$work/install-nodata.log" 2>&1 \
      && (cd "$h2" && test -d .pi/memory -a -d .pi/ledger -a -d .pi/board -a -d .pi/atrium-state -a -f .pi/atrium.json -a -d pi-tasks); then
      pass "沒有 PI_ATRIUM_DATA：跟以前一樣建在 ~/.pi（memory、ledger、board、atrium-state、atrium.json）和 ~/pi-tasks"
    else
      fail "沒有 PI_ATRIUM_DATA：跟以前一樣建在 ~/.pi（memory、ledger、board、atrium-state、atrium.json）和 ~/pi-tasks"
      sed 's/^/    /' "$work/install-nodata.log"
    fi
    if run HOME="$h2" PI_ATRIUM_DATA= PATH="$path_pi" bash "$clone/uninstall.sh" --purge >"$work/purge-nodata.log" 2>&1 \
      && ! ls -d "$h2/.pi/memory" "$h2/.pi/ledger" "$h2/.pi/board" "$h2/.pi/atrium-state" "$h2/.pi/atrium.json" "$h2/.pi/atrium.env" "$h2/.pi/atrium" 2>/dev/null; then
      pass "沒有 PI_ATRIUM_DATA 時 uninstall.sh --purge 跟以前一樣：刪掉 ~/.pi 的資料和 atrium.env"
    else
      fail "沒有 PI_ATRIUM_DATA 時 uninstall.sh --purge 跟以前一樣：刪掉 ~/.pi 的資料和 atrium.env"
      sed 's/^/    /' "$work/purge-nodata.log"
    fi

    # 6. no pi anywhere: --yes never installs it globally. npm's global prefix is a folder of the work
    # folder, offline, so a global install would land there (and fail fast instead of downloading).
    local h3="$work/home-nopi" prefix="$work/npm-prefix"
    mkdir -p "$h3" "$prefix"
    set +e
    run HOME="$h3" PATH="$path_nopi" npm_config_prefix="$prefix" npm_config_offline=true PI_ATRIUM_PROVIDER='' PI_ATRIUM_PROJECTS_ROOT="$work/projects" \
      bash "$clone/install.sh" --yes --skip-herdr >"$work/install-nopi.log" 2>&1
    code=$?
    set -e
    if [ "$code" != 0 ] && [ -z "$(ls -A "$prefix")" ] && grep -q -- "--global-pi" "$work/install-nopi.log" && ! grep -q "全域安裝 pi$" "$work/install-nopi.log"; then
      pass "沒有 pi 時 install.sh --yes 不全域安裝（暫存的 npm prefix 是空的），停下來說明三種做法"
    else
      fail "沒有 pi 時 install.sh --yes 不全域安裝（暫存的 npm prefix 是空的），停下來說明三種做法"
      sed 's/^/    /' "$work/install-nopi.log"
      ls -A "$prefix" | sed 's/^/    prefix: /'
    fi
    # with PI_ATRIUM_PI_BIN (a pi that is not on PATH): installs with it, and the launchers get it too
    if run HOME="$h3" PATH="$path_nopi" npm_config_prefix="$prefix" npm_config_offline=true PI_ATRIUM_PI_BIN="$pi_bin" PI_ATRIUM_PROVIDER='' PI_ATRIUM_PROJECTS_ROOT="$work/projects" \
      bash "$clone/install.sh" --yes --skip-herdr >"$work/install-pibin.log" 2>&1 \
      && [ -z "$(ls -A "$prefix")" ] && grep -qF "export PI_ATRIUM_PI_BIN='$pi_bin'" "$h3/.pi/atrium.env"; then
      pass "PI_ATRIUM_PI_BIN 指定 pi：不在 PATH 上也能安裝，不全域安裝，並寫進 atrium.env 給啟動指令用"
    else
      fail "PI_ATRIUM_PI_BIN 指定 pi：不在 PATH 上也能安裝，不全域安裝，並寫進 atrium.env 給啟動指令用"
      sed 's/^/    /' "$work/install-pibin.log"
    fi
    # uninstall with no pi on PATH and none in the environment: it finds the one atrium.env names and
    # unregisters the package (pi's settings.json no longer names the removed folder)
    local settings3="$h3/.pi/agent/settings.json"
    if grep -q atrium "$settings3" 2>/dev/null \
      && run HOME="$h3" PATH="$path_nopi" bash "$h3/.pi/atrium/uninstall.sh" >"$work/uninstall-pibin.log" 2>&1 \
      && [ ! -e "$h3/.pi/atrium" ] && [ -f "$settings3" ] && ! grep -q atrium "$settings3"; then
      pass "用 PI_ATRIUM_PI_BIN 安裝的：uninstall 時 PATH 上沒有 pi，也從 atrium.env 找到它，settings.json 不再指向 atrium"
    else
      fail "用 PI_ATRIUM_PI_BIN 安裝的：uninstall 時 PATH 上沒有 pi，也從 atrium.env 找到它，settings.json 不再指向 atrium"
      sed 's/^/    /' "$work/uninstall-pibin.log" 2>/dev/null || true
      sed 's/^/    settings.json: /' "$settings3" 2>/dev/null || true
    fi
    # --global-pi: a stand-in npm records the call and puts this checkout's pi in the prefix
    local fake="$work/fake-npm" h4="$work/home-globalpi"
    mkdir -p "$fake" "$h4"
    printf '#!/bin/sh
echo "$*" >>"%s/npm-calls"
mkdir -p "%s/bin" && ln -sfn "%s" "%s/bin/pi"
' "$work" "$prefix" "$pi_bin" "$prefix" >"$fake/npm"
    chmod +x "$fake/npm"
    if run HOME="$h4" PATH="$fake:$prefix/bin:$path_nopi" PI_ATRIUM_PROVIDER='' PI_ATRIUM_PROJECTS_ROOT="$work/projects" \
      bash "$clone/install.sh" --yes --skip-herdr --global-pi >"$work/install-globalpi.log" 2>&1 \
      && grep -q "^install -g .*@earendil-works/pi-coding-agent" "$work/npm-calls"; then
      pass "install.sh --yes --global-pi：明確要求時才全域安裝（npm install -g）"
    else
      fail "install.sh --yes --global-pi：明確要求時才全域安裝（npm install -g）"
      sed 's/^/    /' "$work/install-globalpi.log"
    fi
    rm -rf "${prefix:?}/bin" "$work/npm-calls"
    # interactive: asks first; n stops, y installs (answers from a file: PI_ATRIUM_TTY stands in for the terminal)
    local answer h5
    for answer in n y; do
      h5="$work/home-ask-$answer"
      mkdir -p "$h5"
      printf '%s\n' "$answer" >"$work/answers-$answer"
      set +e
      run HOME="$h5" PATH="$fake:$prefix/bin:$path_nopi" PI_ATRIUM_TTY="$work/answers-$answer" PI_ATRIUM_PROJECTS_ROOT="$work/projects" \
        bash "$clone/install.sh" --skip-herdr >"$work/install-ask-$answer.log" 2>&1
      code=$?
      set -e
      if [ "$answer" = n ]; then
        check "互動模式沒有 pi：先問要不要全域安裝，回答 n 就不安裝、停下來" \
          sh -c "test '$code' != 0 && grep -q '要全域安裝 pi' '$work/install-ask-n.log' && test ! -e '$work/npm-calls'"
      else
        check "互動模式沒有 pi：回答 y 才全域安裝，然後裝完" \
          sh -c "test '$code' = 0 && grep -q '要全域安裝 pi' '$work/install-ask-y.log' && grep -q '^install -g' '$work/npm-calls'"
      fi
    done
    rm -rf "${prefix:?}/bin" "$work/npm-calls"

    # 7. an old pi (a stand-in that says 1.5.2): a warning, and how to use this repo's pi instead
    local old="$work/old-pi" h6="$work/home-oldpi"
    mkdir -p "$old" "$h6"
    printf '#!/bin/sh
[ "$1" = --version ] && { echo 1.5.2; exit 0; }
exec "%s" "$@"
' "$pi_bin" >"$old/pi"
    chmod +x "$old/pi"
    if run HOME="$h6" PATH="$old:$path_nopi" PI_ATRIUM_PROVIDER='' PI_ATRIUM_PROJECTS_ROOT="$work/projects" \
      bash "$clone/install.sh" --yes --skip-herdr >"$work/install-oldpi.log" 2>&1 \
      && grep -q "pi 1.5.2.*低於這個 repo 要求的 ^1.8.0" "$work/install-oldpi.log" \
      && grep -q "PI_ATRIUM_PI_BIN=.*node_modules/.bin/pi ./install.sh" "$work/install-oldpi.log"; then
      pass "既有的 pi 是 1.5.2（低於 package.json 的 ^1.8.0）：警告，並說明怎麼改用 repo 本地的 pi"
    else
      fail "既有的 pi 是 1.5.2（低於 package.json 的 ^1.8.0）：警告，並說明怎麼改用 repo 本地的 pi"
      sed 's/^/    /' "$work/install-oldpi.log"
    fi

    # 8. this clone's own pi (node_modules/.bin/pi after npm ci; here a link to this checkout's), no pi on
    # PATH: install uses it, and the clone's uninstall.sh finds it there too (atrium.env left out on purpose)
    local h7="$work/home-localpi"
    mkdir -p "$h7" "$clone/node_modules/.bin"
    ln -sfn "$pi_bin" "$clone/node_modules/.bin/pi"
    : >"$work/empty.env"
    if run HOME="$h7" PATH="$path_nopi" PI_ATRIUM_PROVIDER='' PI_ATRIUM_PROJECTS_ROOT="$work/projects" \
      bash "$clone/install.sh" --yes --skip-herdr >"$work/install-localpi.log" 2>&1 \
      && grep -q "用這個 repo 的 pi" "$work/install-localpi.log" && grep -q atrium "$h7/.pi/agent/settings.json" \
      && run HOME="$h7" PATH="$path_nopi" PI_ATRIUM_ENV="$work/empty.env" bash "$clone/uninstall.sh" >"$work/uninstall-localpi.log" 2>&1 \
      && [ ! -e "$h7/.pi/atrium" ] && ! grep -q atrium "$h7/.pi/agent/settings.json"; then
      pass "用 clone 的 node_modules/.bin/pi 安裝（PATH 上沒有 pi）：uninstall 也用它取消註冊，settings.json 不再指向 atrium"
    else
      fail "用 clone 的 node_modules/.bin/pi 安裝（PATH 上沒有 pi）：uninstall 也用它取消註冊，settings.json 不再指向 atrium"
      sed 's/^/    /' "$work/install-localpi.log" "$work/uninstall-localpi.log" 2>/dev/null || true
      sed 's/^/    settings.json: /' "$h7/.pi/agent/settings.json" 2>/dev/null || true
    fi
    rm -rf "$clone/node_modules"

    # 9. provider mixed: each role's model is provider/model, PI_ATRIUM_PROVIDER stays empty. A stand-in pi
    # records every call and says ready only for anthropic/ (invalid for nosuch/); a stand-in aws records
    # its calls (no AWS here).
    local fk="$work/fake-mixed" calls="$work/mixed-calls"
    mkdir -p "$fk"
    printf '#!/bin/sh
echo "pi $*" >>"%s"
case "$1 $2" in
  "--version "*) exec "%s" --version ;;
  "auth check") case "$4" in
    anthropic/*) echo "{\\"status\\":\\"ready\\",\\"authType\\":\\"oauth\\"}" ;;
    nosuch/*) echo "{\\"status\\":\\"invalid\\",\\"reason\\":\\"invalid_state\\"}"; exit 2 ;;
    *) echo "{\\"status\\":\\"not_ready\\"}"; exit 1 ;;
  esac ;;
esac
exit 0
' "$calls" "$pi_bin" >"$fk/pi"
    printf '#!/bin/sh
echo "aws $*" >>"%s"
[ "$1 $2" = "sts get-caller-identity" ] && { echo arn:aws:iam::123456789012:user/bedrock-only; exit 0; }
exit 1
' "$calls" >"$fk/aws"
    chmod +x "$fk/pi" "$fk/aws"
    # atrium.env as install.sh writes it: env_text PROVIDER PROFILE REGION OWNER DISPATCHER WORKER FAST REVIEW
    # ASSISTANT ADMIN. For one provider (or skip) this is the text from before mixed, byte for byte; mixed
    # adds one comment line and an empty provider.
    env_text() {
      echo "# pi-atrium settings. Edit and restart the agents to apply."
      echo "# Empty provider / model: use pi's own default (set with /login and /model inside pi)."
      [ "$1" != mixed ] || echo "# Mixed providers: the provider stays empty and each model is provider/model."
      if [ -n "$2" ]; then
        echo "export AWS_PROFILE='$2'"
        echo "export AWS_REGION='$3'"
      fi
      echo "export PI_ATRIUM_PROVIDER='$([ "$1" = mixed ] || printf '%s' "$1")'"
      echo "export PI_ATRIUM_PROJECTS_ROOT='$work/projects'"
      echo "export PI_OWNER_MODEL='$4'"
      echo "export PI_DISPATCHER_MODEL='$5'"
      echo "export PI_WORKER_MODEL='$6'"
      echo "export PI_FAST_MODEL='$7'"
      echo "export PI_REVIEW_MODEL='$8'"
      echo "export PI_ASSISTANT_MODEL='$9'"
      echo "export PI_ADMIN_MODEL='${10}'"
      echo "# Extra folders the admin may change (each change still needs your approval), colon-separated."
      echo "export PI_ATRIUM_ADMIN_ZONES=''"
      echo "# How many PRs may wait for your verification before owners stop opening new ones."
      echo "# Empty: no limit (you are reminded of the count instead). Also settable in atrium.json."
      echo "export PI_ATRIUM_MAX_AWAITING=''"
    }
    # mixed_install NAME ENV...: install.sh --yes into a fresh home-NAME with the stand-ins; log in mixed-NAME.log
    mixed_install() {
      local name="$1"
      shift
      mkdir -p "$work/home-$name"
      : >"$calls"
      run HOME="$work/home-$name" PATH="$fk:$path_nopi" PI_ATRIUM_PROJECTS_ROOT="$work/projects" "$@" \
        bash "$clone/install.sh" --yes --skip-herdr >"$work/mixed-$name.log" 2>&1
    }
    # same_env NAME EXPECTED-TEXT: home-NAME's atrium.env is exactly that text
    same_env() {
      printf '%s\n' "$2" >"$work/expected-$1.env"
      if cmp -s "$work/expected-$1.env" "$work/home-$1/.pi/atrium.env"; then return 0; fi
      diff "$work/expected-$1.env" "$work/home-$1/.pi/atrium.env" 2>&1 | sed 's/^/    /'
      return 1
    }
    local o=anthropic/claude-opus-4-6 d=openai/gpt-5.4 w=openai/gpt-5.4-mini:high f=openrouter/~anthropic/claude-haiku-latest
    local b=amazon-bedrock/us.anthropic.claude-sonnet-4-5-20250929-v1:0

    # --yes, PI_ATRIUM_PROVIDER=mixed: empty provider, each model as given (unset ones follow the usual fallbacks),
    # no AWS settings without an amazon-bedrock/ model even with AWS_PROFILE set
    if mixed_install mix PI_ATRIUM_PROVIDER=mixed AWS_PROFILE=not-used AWS_REGION=eu-west-1 \
      PI_OWNER_MODEL="$o" PI_DISPATCHER_MODEL="$d" PI_WORKER_MODEL="$w" PI_FAST_MODEL="$f"; then
      pass "mixed --yes：安裝成功"
    else
      fail "mixed --yes：安裝成功"
      sed 's/^/    /' "$work/mixed-mix.log"
    fi
    check "mixed --yes：atrium.env 的 PI_ATRIUM_PROVIDER=''，各角色模型字串原樣（沒設定的照退回鏈），沒有 AWS_PROFILE、AWS_REGION" \
      same_env mix "$(env_text mixed "" "" "$o" "$d" "$w" "$f" "$o" "$w" "$o")"
    check "mixed --yes：印出要登入的 provider（去重）和 /login、pi auth login 的提示" \
      sh -c "grep -q '要登入的 provider：anthropic openai openrouter$' '$work/mixed-mix.log' && grep -q 'openai：在 pi 裡輸入 /login openai，或在終端機執行 pi auth login openai' '$work/mixed-mix.log' && grep -q 'auth.json，每個 provider 一筆' '$work/mixed-mix.log'"
    local n
    check "mixed 驗證：七個角色的模型各跑一次 pi auth check --model <m> --json --no-refresh" \
      test "$(grep '^pi auth check' "$calls")" = "$(printf 'pi auth check --model %s --json --no-refresh\n' "$o" "$d" "$w" "$f" "$o" "$w" "$o")"
    check "mixed 驗證：每一次 pi auth check 都帶 --no-refresh（不刷新 OAuth token、不連線）" \
      sh -c "test \"\$(grep -c '^pi auth check' '$calls')\" = 7 && ! grep '^pi auth check' '$calls' | grep -qv -- ' --no-refresh'"
    n="$(grep -c '還沒登入。執行 pi 後輸入 /login' "$work/mixed-mix.log" || true)"
    check "mixed 驗證：ready 的 ok，不是 ready 的 warn 並提示 /login <provider>（openai 3 個、openrouter 1 個），不再說「用 pi 自己的預設」" \
      sh -c "test '$n' = 4 && grep -q 'PI_OWNER_MODEL=${o}（anthropic 已登入）' '$work/mixed-mix.log' && grep -q 'PI_FAST_MODEL=${f}：openrouter 還沒登入。執行 pi 後輸入 /login openrouter' '$work/mixed-mix.log' && ! grep -q '模型：用 pi 自己的預設' '$work/mixed-mix.log'"
    check "mixed 沒有 amazon-bedrock/ 模型：不問 AWS、不做 Bedrock 身分檢查（沒有呼叫 aws）" sh -c "! grep -q '^aws' '$calls'"
    # the launchers: --model only, never --provider
    : >"$calls"
    local launch ok_launch=1 code
    for launch in "pi-owner:$o" "pi-dispatcher:$d" "pi-worker:$w" "pi-worker --fast:$f" "pi-reviewer:$o" "pi-assistant:$w" "pi-admin:$o"; do
      # shellcheck disable=SC2086 # "pi-worker --fast" is the command and its flag
      # HC_TERMINAL_ID: as in herdr (pi-dispatcher refuses to start without it)
      run PATH="$fk:$path_nopi" PI_ATRIUM_ENV="$work/home-mix/.pi/atrium.env" HOME="$work/home-mix" HC_TERMINAL_ID=t1 \
        "$work/home-mix/.local/bin/"${launch%%:*} LAUNCH >/dev/null 2>&1 || ok_launch=0
      grep -qxF "pi --model ${launch#*:} --session-dir $data/sessions LAUNCH" "$calls" || ok_launch=0
    done
    if [ "$ok_launch" = 1 ] && ! grep -q -- --provider "$calls"; then
      pass "啟動腳本拿到混用的 atrium.env：七個角色都只帶 --model provider/model，不帶 --provider"
    else
      fail "啟動腳本拿到混用的 atrium.env：七個角色都只帶 --model provider/model，不帶 --provider"
      sed 's/^/    /' "$calls"
    fi
    # outside herdr (no HC_TERMINAL_ID) pi-dispatcher refuses: exit 1, pi never runs
    : >"$calls"
    set +e
    run PATH="$fk:$path_nopi" PI_ATRIUM_ENV="$work/home-mix/.pi/atrium.env" HOME="$work/home-mix" \
      "$work/home-mix/.local/bin/pi-dispatcher" LAUNCH >/dev/null 2>"$work/no-herdr.err"
    code=$?
    set -e
    check "pi-dispatcher 沒有 HC_TERMINAL_ID（不在 herdr）：exit 1 拒絕啟動，說明要在 Herdr App 執行，沒有呼叫 pi" \
      sh -c "test '$code' = 1 && grep -q 'Herdr App' '$work/no-herdr.err' && ! grep -q '^pi --model' '$calls'"

    # --yes, no provider but the models say provider/model: the same as mixed
    mixed_install noprov PI_ATRIUM_PROVIDER= AWS_PROFILE=not-used \
      PI_OWNER_MODEL="$o" PI_DISPATCHER_MODEL="$d" PI_WORKER_MODEL="$w" PI_FAST_MODEL="$f" || true
    check "--yes 沒給 provider 但模型帶 provider/ 前綴：視為 mixed，atrium.env 跟上面相同" \
      same_env noprov "$(env_text mixed "" "" "$o" "$d" "$w" "$f" "$o" "$w" "$o")"

    # mixed, one model without provider/: --yes stops, names the variable, writes no atrium.env
    local code
    set +e
    mixed_install bad PI_ATRIUM_PROVIDER=mixed PI_OWNER_MODEL="$o" PI_WORKER_MODEL="$w" PI_REVIEW_MODEL=claude-opus-4-6
    code=$?
    set -e
    check "mixed 但 PI_REVIEW_MODEL 沒有 provider/ 前綴：--yes 非 0 結束、訊息指出 PI_REVIEW_MODEL、不寫 atrium.env" \
      sh -c "test '$code' != 0 && grep -q \"PI_REVIEW_MODEL='claude-opus-4-6' 要寫成 provider/model\" '$work/mixed-bad.log' && test ! -e '$work/home-bad/.pi/atrium.env'"
    set +e
    mixed_install slash PI_ATRIUM_PROVIDER=mixed PI_OWNER_MODEL="$o" PI_WORKER_MODEL=openai/
    code=$?
    set -e
    check "mixed 但 PI_WORKER_MODEL='openai/'（斜線後是空的）：一樣非 0、指出 PI_WORKER_MODEL" \
      sh -c "test '$code' != 0 && grep -q \"PI_WORKER_MODEL='openai/' 要寫成\" '$work/mixed-slash.log'"

    # an amazon-bedrock/ model: then the AWS profile and region are written and the identity is checked
    mixed_install bedrock PI_ATRIUM_PROVIDER=mixed AWS_PROFILE=bedrock-only AWS_REGION=us-east-1 \
      PI_OWNER_MODEL="$o" PI_DISPATCHER_MODEL="$d" PI_WORKER_MODEL="$b" PI_FAST_MODEL="$f" || true
    check "mixed 有 amazon-bedrock/ 模型：寫入 AWS_PROFILE、AWS_REGION，其他跟 mixed 一樣" \
      same_env bedrock "$(env_text mixed bedrock-only us-east-1 "$o" "$d" "$b" "$f" "$o" "$b" "$o")"
    check "mixed 有 amazon-bedrock/ 模型：做 Bedrock 身分檢查（aws sts get-caller-identity），並提示 amazon-bedrock 用 AWS profile" \
      sh -c "grep -q '^aws sts get-caller-identity' '$calls' && grep -q 'agent 使用的 AWS 身分：arn:aws:iam::123456789012:user/bedrock-only' '$work/mixed-bedrock.log' && grep -q 'amazon-bedrock：用下面問的 AWS profile' '$work/mixed-bedrock.log'"

    # interactive: a model without provider/ is asked again (answers from a file, as above)
    printf '%s\n' mixed claude-opus-4-6 "$o" /gpt-5.4 "$d" "" "" "" "" "" "" >"$work/answers-mixed"
    mkdir -p "$work/home-askmixed"
    : >"$calls"
    set +e
    run HOME="$work/home-askmixed" PATH="$fk:$path_nopi" PI_ATRIUM_TTY="$work/answers-mixed" PI_ATRIUM_PROJECTS_ROOT="$work/projects" \
      bash "$clone/install.sh" --skip-herdr >"$work/mixed-ask.log" 2>&1
    code=$?
    set -e
    check "互動模式 mixed：模型沒有 provider/ 前綴（claude-opus-4-6、/gpt-5.4）就重問，答對後裝完" \
      sh -c "test '$code' = 0 && test \"\$(grep -c '要寫成 provider/model（例如 anthropic/claude-opus-4-6），請再輸入一次' '$work/mixed-ask.log')\" = 2"
    check "互動模式 mixed：atrium.env 是答對的模型，其他角色照退回鏈" \
      same_env askmixed "$(env_text mixed "" "" "$o" "$d" "$o" "$o" "$o" "$o" "$o")"

    # auth check says invalid (pi does not know the provider): a warning that says so, not "not logged in"
    mixed_install nosuch PI_ATRIUM_PROVIDER=mixed PI_OWNER_MODEL=nosuch/x PI_WORKER_MODEL="$o" || true
    check "mixed 驗證：auth check 回 invalid（pi 認不出 provider）時，警告說認不出，不說還沒登入" \
      sh -c "grep -q 'PI_OWNER_MODEL=nosuch/x：pi 認不出 provider nosuch' '$work/mixed-nosuch.log' && ! grep -q 'nosuch 還沒登入' '$work/mixed-nosuch.log'"

    # values that would break atrium.env: each value goes inside '...' there, and install.sh sources the file
    # right after writing it. A single quote, a newline or another control character is refused, the
    # variable is named, no atrium.env is written and the command hidden in the value never runs.
    # refused NAME VAR ENV...: install.sh --yes with ENV in a fresh home-NAME stops like that
    refused() {
      local name="$1" var="$2" rc=0
      shift 2
      mixed_install "$name" "$@" || rc=$?
      [ "$rc" != 0 ] && [ ! -e "$work/pwned-$name" ] && [ ! -e "$work/home-$name/.pi/atrium.env" ] \
        && grep -q "$var 不能有單引號、換行或其他控制字元" "$work/mixed-$name.log"
    }
    check "單引號注入（mixed）：PI_OWNER_MODEL=\"anthropic/x'; touch …; echo '\" → 非 0、指出 PI_OWNER_MODEL、不寫 atrium.env、touch 沒有執行" \
      refused inj PI_OWNER_MODEL PI_ATRIUM_PROVIDER=mixed PI_OWNER_MODEL="anthropic/x'; touch $work/pwned-inj; echo '"
    check "mixed 的 PI_OWNER_MODEL=\"anthropic/a'b\"：非 0、指出變數、不寫 atrium.env" \
      refused quote PI_OWNER_MODEL PI_ATRIUM_PROVIDER=mixed PI_OWNER_MODEL="anthropic/a'b"
    check "模型字串有換行（第二行是 touch …）：非 0、指出 PI_WORKER_MODEL、不寫 atrium.env、touch 沒有執行" \
      refused nl PI_WORKER_MODEL PI_ATRIUM_PROVIDER=mixed PI_OWNER_MODEL="$o" PI_WORKER_MODEL="openai/y
touch $work/pwned-nl"
    check "單一 provider 路徑的注入：PI_ATRIUM_PROVIDER=anthropic、PI_OWNER_MODEL=\"x'; touch …; echo '\" → 一樣拒絕" \
      refused single PI_OWNER_MODEL PI_ATRIUM_PROVIDER=anthropic PI_OWNER_MODEL="x'; touch $work/pwned-single; echo '"
    check "provider 本身的注入：PI_ATRIUM_PROVIDER=\"anthropic'; touch …\" → 拒絕並指出 PI_ATRIUM_PROVIDER" \
      refused prov PI_ATRIUM_PROVIDER PI_ATRIUM_PROVIDER="anthropic'; touch $work/pwned-prov; echo '"
    check "Bedrock 的 AWS_PROFILE 有單引號 → 拒絕並指出 AWS_PROFILE" \
      refused awsprofile AWS_PROFILE PI_ATRIUM_PROVIDER=amazon-bedrock AWS_PROFILE="p'; touch $work/pwned-awsprofile; echo '" AWS_REGION=us-east-1
    check "沒有問、但也寫進 atrium.env 的 PI_ATRIUM_ADMIN_ZONES 有單引號 → 拒絕並指出變數" \
      refused zones PI_ATRIUM_ADMIN_ZONES PI_ATRIUM_PROVIDER= PI_ATRIUM_ADMIN_ZONES="/z'; touch $work/pwned-zones; echo '"
    check "模型字串有 tab（控制字元）→ 拒絕" \
      refused tab PI_OWNER_MODEL PI_ATRIUM_PROVIDER=anthropic PI_OWNER_MODEL="$(printf 'claude\topus')"
    # an atrium.env kept from before (no --reconfigure) only gets PI_ATRIUM_PROJECTS_ROOT appended: checked too
    mkdir -p "$work/home-keep/.pi"
    printf "export PI_ATRIUM_PROVIDER=''\n" >"$work/home-keep/.pi/atrium.env"
    cp "$work/home-keep/.pi/atrium.env" "$work/keep-before.env"
    set +e
    mixed_install keep PI_ATRIUM_PROJECTS_ROOT="/p'; touch $work/pwned-keep; echo '"
    code=$?
    set -e
    check "沿用既有 atrium.env 時補寫的 PI_ATRIUM_PROJECTS_ROOT 有單引號 → 非 0、指出變數、atrium.env 不變" \
      sh -c "test '$code' != 0 && test ! -e '$work/pwned-keep' && cmp -s '$work/keep-before.env' '$work/home-keep/.pi/atrium.env' && grep -q 'PI_ATRIUM_PROJECTS_ROOT 不能有單引號' '$work/mixed-keep.log'"
    # $( ), backticks and spaces have no special meaning inside '...': kept as given, nothing runs
    local odd="anthropic/\$(touch $work/pwned-odd) \`touch $work/pwned-odd\`"
    mixed_install odd PI_ATRIUM_PROVIDER=mixed PI_OWNER_MODEL="$odd" || true
    check "模型字串有 \$( )、反引號、空白：原樣寫進 atrium.env，source 後值相同，沒有執行任何東西" \
      sh -c "test \"\$(bash -c '. \"\$1\" && printf %s \"\$PI_OWNER_MODEL\"' _ '$work/home-odd/.pi/atrium.env')\" = \"\$1\" && test ! -e '$work/pwned-odd'" _ "$odd"
    # interactive: a value with a single quote is asked again
    printf '%s\n' mixed "anthropic/a'b" "$o" "" "" "" "" "" "" "" >"$work/answers-quote"
    mkdir -p "$work/home-askquote"
    set +e
    run HOME="$work/home-askquote" PATH="$fk:$path_nopi" PI_ATRIUM_TTY="$work/answers-quote" PI_ATRIUM_PROJECTS_ROOT="$work/projects" \
      bash "$clone/install.sh" --skip-herdr >"$work/mixed-askquote.log" 2>&1
    code=$?
    set -e
    check "互動模式：模型有單引號（anthropic/a'b）就重問，答對後裝完" \
      sh -c "test '$code' = 0 && test \"\$(grep -c '不能有單引號、換行或其他控制字元（寫進 atrium.env 會把它寫壞，或夾帶指令），請再輸入一次' '$work/mixed-askquote.log')\" = 1"
    check "互動模式：重問後的 atrium.env 是答對的模型" \
      same_env askquote "$(env_text mixed "" "" "$o" "$o" "$o" "$o" "$o" "$o" "$o")"

    # one provider, or skip: atrium.env is the same text as before mixed existed, the checks as before
    mixed_install anthropic PI_ATRIUM_PROVIDER=anthropic PI_OWNER_MODEL=claude-opus-4-6 PI_WORKER_MODEL=claude-sonnet-4-5 || true
    check "單一 provider anthropic：atrium.env 跟加 mixed 之前逐字相同" \
      same_env anthropic "$(env_text anthropic "" "" claude-opus-4-6 claude-opus-4-6 claude-sonnet-4-5 claude-sonnet-4-5 claude-opus-4-6 claude-sonnet-4-5 claude-opus-4-6)"
    check "單一 provider anthropic：驗證段照舊用 pi --list-models anthropic，不跑 auth check" \
      sh -c "grep -q '^pi --list-models anthropic' '$calls' && ! grep -q '^pi auth check' '$calls'"
    local bo=us.anthropic.claude-opus-4-6-v1 bw=us.anthropic.claude-sonnet-4-5-20250929-v1:0
    mixed_install single-bedrock PI_ATRIUM_PROVIDER=amazon-bedrock AWS_PROFILE=bedrock-only AWS_REGION=us-east-1 \
      PI_OWNER_MODEL="$bo" PI_WORKER_MODEL="$bw" || true
    check "單一 provider amazon-bedrock：atrium.env 跟加 mixed 之前逐字相同" \
      same_env single-bedrock "$(env_text amazon-bedrock bedrock-only us-east-1 "$bo" "$bo" "$bw" "$bw" "$bo" "$bw" "$bo")"
    check "單一 provider amazon-bedrock：照舊做 Bedrock 身分檢查，不跑 auth check" \
      sh -c "grep -q '^aws sts get-caller-identity' '$calls' && ! grep -q '^pi auth check' '$calls'"
    mixed_install skip PI_ATRIUM_PROVIDER= AWS_PROFILE=not-used PI_OWNER_MODEL=claude-opus-4-6 || true
    check "skip（provider 空、模型沒有 provider/ 前綴）：atrium.env 跟加 mixed 之前逐字相同" \
      same_env skip "$(env_text "" "" "" "" "" "" "" "" "" "")"
    check "skip：驗證段照舊說用 pi 自己的預設，不跑 auth check、不呼叫 aws" \
      sh -c "grep -q '模型：用 pi 自己的預設' '$work/mixed-skip.log' && ! grep -q '^pi auth check' '$calls' && ! grep -q '^aws' '$calls'"
  fi

  if [ -s "$work/writes.log" ]; then
    fail "node 行程沒有寫到暫存目錄以外的地方"
    sort -u -k2 "$work/writes.log" | head -20 | sed 's/^/    /'
  else
    pass "node 行程沒有寫到暫存目錄以外的地方"
  fi
}

if [ "${1:-}" = "--inside" ]; then
  # in the container: inside WORK PI_BIN NODE_BIN EXPECT_COMMIT
  inside "$2" "$3" "$(command -v node)" "${4:-}"
  exit $((fails > 0))
fi

DOCKER_IMAGE=""
while [ $# -gt 0 ]; do
  case "$1" in
    --docker) DOCKER_IMAGE="${2:?--docker 需要映像名稱}"; shift 2 ;;
    -h | --help) sed -n '2,12p' "$0"; exit 0 ;;
    *) echo "未知參數：$1" >&2; exit 2 ;;
  esac
done

PI_BIN="$SRC/node_modules/.bin/pi"
[ -e "$PI_BIN" ] || { echo "找不到 ${PI_BIN}：請先在這個 checkout 執行 npm ci" >&2; exit 1; }
NODE_BIN="$(command -v node)"
REAL_HOME="${PIKIT_REAL_HOME:-$HOME}" # npm run test:slow runs this with a test HOME; PIKIT_REAL_HOME is yours

# what may change in your own home: listed (path, size, time, mode; never read) before and after
if stat -c '%n' / >/dev/null 2>&1; then STAT=(stat -c '%n %s %Y %a'); else STAT=(stat -f '%N %z %m %p'); fi
snapshot() {
  local p
  for p in "$REAL_HOME/.pi" "$REAL_HOME/.local/bin" "$REAL_HOME/.config/herdr-core" "$REAL_HOME/pi-tasks"; do
    if [ -e "$p" ] || [ -L "$p" ]; then find "$p" -exec "${STAT[@]}" {} + 2>/dev/null; else echo "(沒有) $p"; fi
  done | LC_ALL=C sort
}

WORK="$(mktemp -d "${PIKIT_TEST_TMP:-${TMPDIR:-/tmp}}/pi-atrium-fresh.XXXXXX")"
WORK="$(cd "$WORK" && pwd)" # mktemp may give a//b
cleanup() { rm -rf "$WORK"; }
# keep the exit status of whatever stopped the script (bash 3.2 would take the trap's)
on_exit() {
  local st="$1"
  cleanup
  exit "$st"
}
trap 'on_exit $?' EXIT
snapshot >"$WORK/real-before"

# the repo as someone else gets it: git clone, at this checkout's HEAD
HEAD_COMMIT="$(git -C "$SRC" rev-parse HEAD)"
git clone -q --no-hardlinks "$SRC" "$WORK/src" 2>"$WORK/clone.log" || { cat "$WORK/clone.log" >&2; exit 1; }
git -C "$WORK/src" checkout -q --detach "$HEAD_COMMIT" 2>/dev/null \
  || { git -C "$WORK/src" fetch -q "$SRC" "$HEAD_COMMIT" && git -C "$WORK/src" checkout -q --detach "$HEAD_COMMIT"; }
check "git clone：取得的是這個 repo 的 HEAD（${HEAD_COMMIT:0:12}）" test "$(git -C "$WORK/src" rev-parse HEAD)" = "$HEAD_COMMIT"
# what is not committed yet goes on top (npm run test:slow runs on a working tree): changes to tracked files,
# then the new files git does not ignore
if [ -n "$(git -C "$SRC" status --porcelain)" ]; then
  git -C "$SRC" diff --binary HEAD >"$WORK/local.diff"
  if [ -s "$WORK/local.diff" ]; then git -C "$WORK/src" apply --whitespace=nowarn "$WORK/local.diff"; fi
  (cd "$SRC" && git ls-files -z --others --exclude-standard | tar --null -T - -cf -) | (cd "$WORK/src" && tar -xf -)
  note "這個 checkout 有還沒 commit 的變更：安裝的是 HEAD 加上這些變更"
fi

echo "--- 這台機器（$(uname -s)，node $(node -p 'process.versions.node')）"
inside "$WORK" "$PI_BIN" "$NODE_BIN" "$HEAD_COMMIT"

if [ -n "$DOCKER_IMAGE" ]; then
  echo "--- 容器 ${DOCKER_IMAGE}（沒有網路）"
  CW="$WORK/container"
  mkdir -p "$CW"
  cp -R "$WORK/src" "$CW/src"
  rm -rf "$CW/src/.git" # the container may have no git: it installs a plain copy
  if docker run --rm --network none -v "$CW:/w" -v "$SRC:/pi-atrium:ro" "$DOCKER_IMAGE" \
    bash /pi-atrium/scripts/verify-fresh-install.sh --inside /w /pi-atrium/node_modules/.bin/pi ""; then
    :
  else
    fails=$((fails + 1))
    echo "FAIL  容器裡的檢查有失敗（見上面）"
  fi
fi

snapshot >"$WORK/real-after"
if cmp -s "$WORK/real-before" "$WORK/real-after"; then
  pass "你自己的 ~/.pi、~/.local/bin、~/.config/herdr-core、~/pi-tasks 前後相同（$(grep -vc '^(沒有)' "$WORK/real-after") 筆，只比對路徑、大小、時間、權限）"
else
  fail "你自己的 ~/.pi、~/.local/bin、~/.config/herdr-core、~/pi-tasks 前後相同"
  diff "$WORK/real-before" "$WORK/real-after" | head -20 | sed 's/^/    /'
fi

echo "--- 這裡沒有驗證（需要模型、herdr 或 PR 平台，要在新機器上自己確認）"
echo "    啟動 pi-dispatcher 等角色並對話（需要 pi 的 /login 或 provider 的金鑰）"
echo "    herdr 派工（hc run / hc send）、Herdr App"
echo "    開 PR（gh auth login，或 GitLab、Bitbucket 的設定）"

trap - EXIT
cleanup
check "暫存目錄已清掉" test ! -e "$WORK"
[ "$fails" = 0 ] && echo "全部通過"
exit $((fails > 0))
