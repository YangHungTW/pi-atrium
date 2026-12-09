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

# run_pi MODEL [pi args...]: empty provider or model means pi's own default (/login, /model).
# PI_ATRIUM_PI_BIN picks the pi to run. With PI_ATRIUM_DATA, sessions go to <PI_ATRIUM_DATA>/sessions,
# not ~/.pi. No arrays on purpose: macOS bash 3.2 treats an empty "${arr[@]}" as unbound under set -u.
run_pi() {
  model="$1"
  shift
  pi_bin="${PI_ATRIUM_PI_BIN:-pi}"
  if [ -n "${PI_ATRIUM_DATA:-}" ]; then
    mkdir -p "$PI_ATRIUM_DATA/sessions"
    set -- --session-dir "$PI_ATRIUM_DATA/sessions" "$@"
  fi
  if [ -n "$PI_ATRIUM_PROVIDER" ] && [ -n "$model" ]; then
    exec "$pi_bin" --provider "$PI_ATRIUM_PROVIDER" --model "$model" "$@"
  elif [ -n "$model" ]; then
    exec "$pi_bin" --model "$model" "$@"
  else
    exec "$pi_bin" "$@"
  fi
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
