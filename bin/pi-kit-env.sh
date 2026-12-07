# shellcheck shell=bash
# Sourced by pi-lead / pi-worker / pi-reviewer.
PI_KIT_HOME="${PI_KIT_HOME:-$HOME/.pi/kit}"
PI_KIT_ENV="${PI_KIT_ENV:-$HOME/.pi/kit.env}"
export PI_KIT_HOME
if [ -f "$PI_KIT_ENV" ]; then
  # shellcheck disable=SC1090
  . "$PI_KIT_ENV"
else
  echo "pi-kit: 找不到 ${PI_KIT_ENV}，請先執行 install.sh" >&2
  exit 1
fi
PI_KIT_PROVIDER="${PI_KIT_PROVIDER:-}"

# run_pi MODEL [pi args...]: empty provider or model means pi's own default (/login, /model).
# No arrays on purpose: macOS bash 3.2 treats an empty "${arr[@]}" as unbound under set -u.
run_pi() {
  model="$1"
  shift
  if [ -n "$PI_KIT_PROVIDER" ] && [ -n "$model" ]; then
    exec pi --provider "$PI_KIT_PROVIDER" --model "$model" "$@"
  elif [ -n "$model" ]; then
    exec pi --model "$model" "$@"
  else
    exec pi "$@"
  fi
}
: "${PI_KIT_PROJECTS_ROOT:=$HOME/projects}"
export PI_KIT_PROJECTS_ROOT
