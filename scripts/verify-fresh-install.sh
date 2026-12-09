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
# Prints PASS / FAIL lines (npm test runs this through test/install-elsewhere.test.mjs); exits 1 on a FAIL.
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
REAL_HOME="${PIKIT_REAL_HOME:-$HOME}" # npm test runs this with a test HOME; PIKIT_REAL_HOME is yours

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
# what is not committed yet goes on top (npm test runs on a working tree): changes to tracked files,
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
