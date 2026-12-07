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
: "${PI_KIT_PROVIDER:=amazon-bedrock}"
: "${PI_KIT_PROJECTS_ROOT:=$HOME/projects}"
export PI_KIT_PROJECTS_ROOT
