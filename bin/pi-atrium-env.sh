# shellcheck shell=bash
# Sourced by pi-lead / pi-worker / pi-reviewer.
PI_ATRIUM_HOME="${PI_ATRIUM_HOME:-$HOME/.pi/atrium}"
export PI_ATRIUM_HOME

# atrium_env_missing: an atrium.env named by PI_ATRIUM_ENV (one office's settings and billing) is
# missing. Never fall back to ~/.pi's: say so as JSON on stderr, like the engine's errors, and stop.
atrium_env_missing() {
  esc="$(printf '%s' "$PI_ATRIUM_ENV" | sed 's/\\/\\\\/g; s/"/\\"/g')"
  printf '{"protocol":1,"error":{"kind":"config_missing","message":"找不到 PI_ATRIUM_ENV 指定的設定檔：%s（不會改用 ~/.pi 的設定）"}}\n' "$esc" >&2
  exit 6
}
if [ -n "${PI_ATRIUM_ENV:-}" ] && [ ! -f "$PI_ATRIUM_ENV" ]; then
  atrium_env_missing
fi
# Engine mode (PI_ATRIUM_ENGINE=1) is whatever started this process said, never atrium.env: an agent
# could edit that file. Keep the value from before reading it.
engine_mode="${PI_ATRIUM_ENGINE-}"
# The same for the sandbox-exec engine mode runs pi under (tests point it elsewhere to see the refusal).
sandbox_exec="${PI_ATRIUM_SANDBOX_EXEC:-/usr/bin/sandbox-exec}"
# A PI_CACHE_RETENTION set by the launcher of the agent that started this one was that role's (cache_retention):
# drop it, so this role gets its own. One set in the shell or in atrium.env stays.
if [ -n "${PI_ATRIUM_CACHE_RETENTION_SET:-}" ]; then
  unset PI_CACHE_RETENTION PI_ATRIUM_CACHE_RETENTION_SET
fi
PI_ATRIUM_ENV="${PI_ATRIUM_ENV:-$HOME/.pi/atrium.env}"
if [ -f "$PI_ATRIUM_ENV" ]; then
  # shellcheck disable=SC1090
  . "$PI_ATRIUM_ENV"
else
  echo "pi-atrium: 找不到 ${PI_ATRIUM_ENV}，請先執行 install.sh" >&2
  exit 1
fi
if [ -n "$engine_mode" ]; then
  export PI_ATRIUM_ENGINE="$engine_mode"
else
  unset PI_ATRIUM_ENGINE
fi
PI_ATRIUM_PROVIDER="${PI_ATRIUM_PROVIDER:-}"

atrium_bin="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# sandbox_refused WHY: engine mode without the sandbox. Never run pi unsandboxed: say so as JSON on stderr
# (like config_missing) and stop.
sandbox_refused() {
  esc="$(printf '%s' "$1" | tr '\n\t\r' '   ' | sed 's/\\/\\\\/g; s/"/\\"/g')"
  printf '{"protocol":1,"error":{"kind":"sandbox_unavailable","message":"引擎模式要在 macOS 沙箱（sandbox-exec）裡執行 pi，沒有啟動：%s"}}\n' "$esc" >&2
  exit 10
}

# run_sandboxed PI [pi args...]: engine mode. pi runs under sandbox-exec with the profile extensions/lib/sandbox.ts
# writes for this folder, with a TMPDIR of its own. Before that, a canary folder the profile denies must stay
# unwritable from inside: sandbox-exec missing, refusing the profile, or no longer enforcing it all stop here.
run_sandboxed() {
  [ -x "$sandbox_exec" ] || sandbox_refused "找不到 ${sandbox_exec}（只支援 macOS）"
  tmp_root="${TMPDIR:-/tmp}"
  engine_tmp="$(mktemp -d "${tmp_root%/}/pi-atrium-engine.XXXXXX")" || sandbox_refused "無法建立暫存資料夾"
  canary="$(mktemp -d "${tmp_root%/}/pi-atrium-canary.XXXXXX")" || sandbox_refused "無法建立檢查用的資料夾"
  if ! profile="$(node --experimental-strip-types --no-warnings "$atrium_bin/../extensions/lib/sandbox-cli.ts" --tmp "$engine_tmp" --canary "$canary" 2>&1)"; then
    rmdir "$canary"
    sandbox_refused "$profile"
  fi
  if ! out="$("$sandbox_exec" -p "$profile" /bin/sh -c 'if /bin/mkdir "$1/probe" 2>/dev/null; then echo "沙箱沒有擋下寫入"; exit 1; fi' sh "$canary" 2>&1)"; then
    rmdir "$canary/probe" 2>/dev/null || true
    rmdir "$canary"
    sandbox_refused "${sandbox_exec} 套不上沙箱：${out}"
  fi
  rmdir "$canary"
  export TMPDIR="$engine_tmp"
  exec "$sandbox_exec" -p "$profile" "$@"
}

# cache_retention: how long the provider keeps this role's prompt cache, as PI_CACHE_RETENTION (pi reads it for
# Anthropic, Bedrock, OpenRouter and OpenAI): "short" (Anthropic's 5 minutes, pi's default) or "long" (1 hour on
# Claude, 24 hours or 30 minutes on OpenAI; a cache write costs more: 2x the input price instead of 1.25x on Claude).
# PI_<ROLE>_CACHE_RETENTION (PI_OWNER_CACHE_RETENTION, PI_WORKER_CACHE_RETENTION, ...) first, else a
# PI_CACHE_RETENTION already set, else the role's default: "long" for the owner, which waits on workers and
# reviews for longer than 5 minutes and would otherwise write its whole context again at each wake-up; pi's own
# default for every other role, which works in quick turns. Another value is ignored, with a warning.
cache_retention() {
  role_var="PI_$(printf '%s' "${PI_ATRIUM_ROLE:-}" | tr '[:lower:]' '[:upper:]')_CACHE_RETENTION"
  want=""
  if [[ "$role_var" =~ ^PI_[A-Z]+_CACHE_RETENTION$ ]]; then want="${!role_var:-}"; fi
  case "$want" in
    short|long) ;;
    "") want="${PI_CACHE_RETENTION:-}" ;;
    *)
      echo "pi-atrium: ${role_var}='${want}' 不是 short 或 long，不採用" >&2
      want="${PI_CACHE_RETENTION:-}"
      ;;
  esac
  if [ -z "$want" ] && [ "${PI_ATRIUM_ROLE:-}" = owner ]; then want=long; fi
  if [ -n "$want" ]; then
    export PI_CACHE_RETENTION="$want"
    # what an agent started from this pi inherits is this role's choice, not its own (see the top of this file)
    export PI_ATRIUM_CACHE_RETENTION_SET=1
  fi
  return 0
}

# run_pi MODEL [pi args...]: empty provider or model means pi's own default (/login, /model).
# PI_ATRIUM_PI_BIN picks the pi to run. With PI_ATRIUM_DATA, sessions go to <PI_ATRIUM_DATA>/sessions,
# not ~/.pi. Engine mode (PI_ATRIUM_ENGINE=1) runs pi inside the sandbox, or not at all; otherwise pi gets
# exactly the arguments it always had. No arrays on purpose: macOS bash 3.2 treats an empty "${arr[@]}" as
# unbound under set -u.
run_pi() {
  model="$1"
  shift
  pi_bin="${PI_ATRIUM_PI_BIN:-pi}"
  cache_retention
  if [ -n "${PI_ATRIUM_DATA:-}" ]; then
    mkdir -p "$PI_ATRIUM_DATA/sessions"
    set -- --session-dir "$PI_ATRIUM_DATA/sessions" "$@"
  fi
  if [ -n "$PI_ATRIUM_PROVIDER" ] && [ -n "$model" ]; then
    set -- --provider "$PI_ATRIUM_PROVIDER" --model "$model" "$@"
  elif [ -n "$model" ]; then
    set -- --model "$model" "$@"
  fi
  if [ "${PI_ATRIUM_ENGINE:-}" = "1" ]; then
    unset PI_ATRIUM_HANDOVER_GO PI_ATRIUM_HANDOVER_FROM
    run_sandboxed "$pi_bin" "$@"
  fi
  # Without the launcher's own path (a script that sources this file some other way): pi as always.
  if [ -z "${self:-}" ] || [ -n "${PI_ATRIUM_NO_HANDOVER:-}" ]; then
    unset PI_ATRIUM_HANDOVER_GO PI_ATRIUM_HANDOVER_FROM
    exec "$pi_bin" "$@"
  fi
  # A hand-over (extensions/lifecycle.ts): this shell stays the terminal's program and starts pi again when the
  # agent asked for it, so herdr keeps the terminal, its name and the agents started from it. The new pi gets
  # only the hand-over as its message; atrium.env is read again because the launcher itself runs again.
  handover_from="${PI_ATRIUM_HANDOVER_FROM:-}"
  unset PI_ATRIUM_HANDOVER_FROM
  if [ -n "$handover_from" ]; then
    set -- "$@" "[交接] 你接手同一個角色：前一個 session 剛被換下來，你看不到它的對話。先讀交接檔 ${handover_from}，照它和你的角色說明接著做。"
  fi
  PI_ATRIUM_HANDOVER_GO="${TMPDIR:-/tmp}/pi-atrium-handover-$$.go"
  export PI_ATRIUM_HANDOVER_GO
  rm -f "$PI_ATRIUM_HANDOVER_GO"
  # job control: pi runs as the terminal's foreground job, as when typed into a shell, so herdr sees pi (its
  # status, its prompts), not this script. Without a terminal (a pipe, a test) bash only says it cannot.
  set -m 2>/dev/null || true
  code=0
  "$pi_bin" "$@" || code=$?
  if [ -s "$PI_ATRIUM_HANDOVER_GO" ]; then
    PI_ATRIUM_HANDOVER_FROM="$(head -n 1 "$PI_ATRIUM_HANDOVER_GO")"
    rm -f "$PI_ATRIUM_HANDOVER_GO"
    export PI_ATRIUM_HANDOVER_FROM
    # shellcheck disable=SC2086 # the launcher's own flags (pi-worker: --fast), split on purpose
    exec "$self" ${PI_ATRIUM_RELAUNCH_FLAGS:-}
  fi
  rm -f "$PI_ATRIUM_HANDOVER_GO"
  exit "$code"
}
# No default for PI_ATRIUM_PROJECTS_ROOT here: an exported default would hide projectsRoot in atrium.json.

# first_project_root: the first projects folder, from the environment, else atrium.json, else ~/projects.
first_project_root() {
  if [ -n "${PI_ATRIUM_PROJECTS_ROOT:-}" ]; then
    echo "${PI_ATRIUM_PROJECTS_ROOT%%:*}"
    return
  fi
  node --experimental-strip-types --no-warnings --input-type=module \
    -e 'const { config } = await import(process.argv[1]); console.log(config().projectsRoot[0]);' \
    "$PI_ATRIUM_HOME/extensions/lib/config.ts" 2>/dev/null || echo "$HOME/projects"
}
