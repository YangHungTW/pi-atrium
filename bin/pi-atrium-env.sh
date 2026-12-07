# shellcheck shell=bash
# Sourced by pi-lead / pi-worker / pi-reviewer.
PI_ATRIUM_HOME="${PI_ATRIUM_HOME:-$HOME/.pi/atrium}"
PI_ATRIUM_ENV="${PI_ATRIUM_ENV:-$HOME/.pi/atrium.env}"
export PI_ATRIUM_HOME
if [ -f "$PI_ATRIUM_ENV" ]; then
  # shellcheck disable=SC1090
  . "$PI_ATRIUM_ENV"
else
  echo "pi-atrium: 找不到 ${PI_ATRIUM_ENV}，請先執行 install.sh" >&2
  exit 1
fi
PI_ATRIUM_PROVIDER="${PI_ATRIUM_PROVIDER:-}"

# run_pi MODEL [pi args...]: empty provider or model means pi's own default (/login, /model).
# No arrays on purpose: macOS bash 3.2 treats an empty "${arr[@]}" as unbound under set -u.
run_pi() {
  model="$1"
  shift
  if [ -n "$PI_ATRIUM_PROVIDER" ] && [ -n "$model" ]; then
    exec pi --provider "$PI_ATRIUM_PROVIDER" --model "$model" "$@"
  elif [ -n "$model" ]; then
    exec pi --model "$model" "$@"
  else
    exec pi "$@"
  fi
}
: "${PI_ATRIUM_PROJECTS_ROOT:=$HOME/projects}"
export PI_ATRIUM_PROJECTS_ROOT
