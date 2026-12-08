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
