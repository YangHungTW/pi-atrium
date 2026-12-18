#!/usr/bin/env bash
# pi-atrium installer: pi + herdr-core + the pi-atrium package. Models come from any provider pi
# supports (Amazon Bedrock, Anthropic, OpenAI, OpenRouter...), or from pi's own defaults.
# Roles: pi-dispatcher (you talk to it) -> pi-owner (one per project) -> pi-worker / pi-reviewer / pi-verifier / pi-researcher,
#        pi-assistant for tasks that belong to no project, pi-admin for global settings and skills.
#
#   ./install.sh                 interactive
#   ./install.sh --with-app      also install the Herdr App (GUI)
#   ./install.sh --skip-herdr    do not install herdr, nor the Herdr App layout (herdr.layout stays as it is)
#   ./install.sh --reconfigure   ask for the provider / models / projects folder again (and the allowWrite folders)
#   ./install.sh --yes           no questions; reads PI_ATRIUM_PROVIDER (default: skip, or mixed when
#                                a model below is provider/model), AWS_PROFILE, AWS_REGION (Bedrock
#                                only), PI_ATRIUM_PROJECTS_ROOT, PI_OWNER_MODEL, PI_DISPATCHER_MODEL,
#                                PI_WORKER_MODEL, PI_FAST_MODEL, PI_REVIEW_MODEL, PI_ASSISTANT_MODEL,
#                                PI_ADMIN_MODEL from env
#   ./install.sh --global-pi     without pi, install it globally (npm install -g) without asking
#   ./install.sh --no-skills     do not install the development skills (skills/) into ~/.agents/skills
#   ./install.sh --with-webwright  also set up webwright's browser (a Python venv with Playwright and its
#                                Firefox, from tools/webwright/requirements.txt with hashes); interactive
#                                mode asks, default no; --yes sets it up only with this flag
#
# Provider mixed: each role may use another provider. PI_ATRIUM_PROVIDER is written empty and every
# model must be provider/model (e.g. anthropic/claude-opus-4-6, openai/gpt-5.4); --yes stops when one
# is not. The launchers pass each as --model and pi picks the provider by the prefix. AWS profile and
# region are asked only when a model starts with amazon-bedrock/. Log in once per provider (/login in
# pi, or pi auth login <provider>); all of them share ~/.pi/agent/auth.json.
#
# Every value written to atrium.env (provider, models, AWS profile and region, folders) is refused when it
# has a single quote, a newline or another control character: --yes stops naming the variable, the
# interactive questions ask again.
#
# pi: PI_ATRIUM_PI_BIN, else pi on PATH, else this checkout's node_modules/.bin/pi (npm ci). Without
# any, it asks before a global install; --yes never installs globally unless --global-pi is given.
# PI_ATRIUM_DATA: memory, ledger, board, atrium-state and atrium.json go under it (each one's own
# variable wins), as extensions/lib/config.ts dataPath places them; without it, under ~/.pi as always.
#
# Skills: skills/<name> goes to PI_ATRIUM_SKILLS_DIR (default ~/.agents/skills, where pi reads them). A skill
# you already have under the same name is never touched; uninstall.sh removes only the ones this installed
# and nobody changed since (scripts/install-skills.mjs keeps the list in the state folder).
#
# Safe to run again: it updates the package and keeps your atrium.env, AGENTS.md and memory.
set -euo pipefail

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ATRIUM_HOME="${PI_ATRIUM_HOME:-$HOME/.pi/atrium}"
ATRIUM_ENV="${PI_ATRIUM_ENV:-$HOME/.pi/atrium.env}"
BIN_DIR="${PI_ATRIUM_BIN:-$HOME/.local/bin}"
HC_TEMPLATES="${XDG_CONFIG_HOME:-$HOME/.config}/herdr-core/templates"
HERDR_APP_DIR="${HERDR_APP_HOME:-${XDG_CONFIG_HOME:-$HOME/.config}/herdr-app}"
PI_AGENT_DIR="${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}"
NODE_MIN="22.19.0"

YES=0; WITH_APP=0; SKIP_HERDR=0; RECONFIGURE=0; GLOBAL_PI=0; NO_SKILLS=0; WITH_WEBWRIGHT=0
for arg in "$@"; do
  case "$arg" in
    --yes|-y) YES=1 ;;
    --with-app) WITH_APP=1 ;;
    --skip-herdr) SKIP_HERDR=1 ;;
    --reconfigure) RECONFIGURE=1 ;;
    --global-pi) GLOBAL_PI=1 ;;
    --no-skills) NO_SKILLS=1 ;;
    --with-webwright) WITH_WEBWRIGHT=1 ;;
    -h|--help) sed -n '2,/^# Safe to run again/p' "$0"; exit 0 ;;
    *) echo "未知參數：$arg" >&2; exit 2 ;;
  esac
done

say()  { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
ok()   { printf '\033[1;32m ok\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m  !\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[1;31m  x\033[0m %s\n' "$*" >&2; exit 1; }

# Answers come from the terminal even when piped, opened once as fd 3. PI_ATRIUM_TTY names a file to
# read them from instead, one per line (for tests). Without either, every question takes its default.
# HAVE_TTY=1 when they can come from somewhere: questions whose default loosens a protection (allowWrite) are not
# asked without one, as with --yes, so nothing is loosened that nobody saw.
HAVE_TTY=0
if [ "$YES" = 0 ]; then { exec 3<"${PI_ATRIUM_TTY:-/dev/tty}"; } 2>/dev/null && HAVE_TTY=1 || true; fi
# ask "question" "default" -> echoes answer
ask() {
  local q="$1" def="${2:-}" ans=""
  if [ "$YES" = 1 ]; then printf '%s' "$def"; return; fi
  if [ -n "$def" ]; then q="$q [$def]"; fi
  printf '%s: ' "$q" >&2
  read -r ans <&3 2>/dev/null || true
  printf '%s' "${ans:-$def}"
}
confirm() { # confirm "question" -> 0 if yes
  [ "$YES" = 1 ] && return 0
  local ans=""
  printf '%s [y/N]: ' "$1" >&2
  read -r ans <&3 2>/dev/null || true
  [[ "$ans" =~ ^[Yy] ]]
}
# The seven role models, as the launchers read them (bin/pi-*).
MODEL_VARS="PI_OWNER_MODEL PI_DISPATCHER_MODEL PI_WORKER_MODEL PI_FAST_MODEL PI_REVIEW_MODEL PI_ASSISTANT_MODEL PI_ADMIN_MODEL"
# qualified MODEL: the model names its provider, provider/model with neither side empty
QUALIFIED='^[^/]+/.+'
qualified() { [[ "$1" =~ $QUALIFIED ]]; }
# unsafe VALUE: atrium.env keeps each value inside '...', so a single quote would end it early (the rest runs
# as a command when the file is sourced) and a newline or other control character breaks the line. Model
# IDs, AWS profiles, regions and paths need none of these, so such a value is refused, never escaped.
unsafe() { [[ "$1" == *"'"* || "$1" =~ [[:cntrl:]] ]]; }
UNSAFE_WHY="不能有單引號、換行或其他控制字元（寫進 atrium.env 會把它寫壞，或夾帶指令）"
# safe VAR VALUE: stops, naming VAR, when VALUE cannot go into atrium.env (for values that are not asked)
safe() { if unsafe "$2"; then die "${1} ${UNSAFE_WHY}"; fi; }
# ask_value VAR "question" "default" [qualified] -> echoes an answer atrium.env can hold; with "qualified" it
# must also be provider/model. Asks again when it is not (5 times at most: the answers may run out); --yes
# stops and names the variable. A refused value with a control character is not printed back.
ask_value() {
  local var="$1" q="$2" def="$3" need="${4:-}" ans why tries=0
  while :; do
    ans="$(ask "$q" "$def")"
    if unsafe "$ans"; then
      why="$UNSAFE_WHY"
    elif [ -n "$need" ] && ! qualified "$ans"; then
      why="要寫成 provider/model（例如 anthropic/claude-opus-4-6）"
    else
      printf '%s' "$ans"
      return 0
    fi
    if [ "$YES" = 1 ]; then
      unsafe "$ans" && die "${var} ${why}"
      die "mixed：${var}='${ans}' ${why}"
    fi
    tries=$((tries + 1))
    [ "$tries" -lt 5 ] || die "${var} 連續 ${tries} 次不能用，停止：${why}"
    if unsafe "$ans"; then warn "${why}，請再輸入一次"; else warn "${why}，請再輸入一次（剛才是：${ans:-空的}）"; fi
  done
}
# any_model PATTERN VAR...: one of these variables holds a model matching the extended regex
any_model() {
  local re="$1" v
  shift
  for v in "$@"; do [[ "${!v:-}" =~ $re ]] && return 0; done
  return 1
}
# version_ge A B: A >= B, compared numerically by dot-separated parts (no sort -V, which older macOS lacks)
version_ge() {
  node -e 'const [a, b] = process.argv.slice(1).map((v) => v.split(".").map(Number));
    for (let i = 0; i < 3; i++) { const x = a[i] || 0, y = b[i] || 0; if (x !== y) process.exit(x > y ? 0 : 1); }' "$1" "$2"
}

# Where pi-atrium's data goes, as extensions/lib/config.ts dataDir / dataPath place it:
# data_path OWN NAME DEFAULT -> OWN if set, else <PI_ATRIUM_DATA>/NAME, else DEFAULT.
# shellcheck disable=SC2088 # the quoted ~ is on purpose: it matches a literal ~ in a value, then expands it
expand_home() { case "$1" in "~") printf '%s' "$HOME" ;; "~/"*) printf '%s' "$HOME/${1#"~/"}" ;; *) printf '%s' "$1" ;; esac; }
DATA_DIR="$(printf '%s' "${PI_ATRIUM_DATA:-}" | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')"
if [ -n "$DATA_DIR" ]; then
  DATA_DIR="$(expand_home "$DATA_DIR")"
  case "$DATA_DIR" in /*) ;; *) DATA_DIR="$PWD/$DATA_DIR" ;; esac
fi
data_path() {
  if [ -n "$1" ]; then expand_home "$1"
  elif [ -n "$DATA_DIR" ]; then printf '%s' "$DATA_DIR/$2"
  else printf '%s' "$3"; fi
}
MEMORY_DIR="$(data_path "${PI_ATRIUM_MEMORY:-}" memory "$HOME/.pi/memory")"
LEDGER_DIR="$(data_path "${PI_ATRIUM_LEDGER:-}" ledger "$HOME/.pi/ledger")"
BOARD_DIR="$(data_path "${PI_ATRIUM_BOARD:-}" board "$HOME/.pi/board")"
STATE_DIR="$(data_path "${PI_ATRIUM_STATE:-}" atrium-state "$HOME/.pi/atrium-state")"
TASKS_DIR="$(data_path "${PI_ATRIUM_TASKS_ROOT:-}" tasks "$HOME/pi-tasks")"
ATRIUM_CONFIG="$(data_path "${PI_ATRIUM_CONFIG:-}" atrium.json "$HOME/.pi/atrium.json")"
WEBWRIGHT_DIR="$(data_path "${PI_ATRIUM_WEBWRIGHT:-}" webwright "$HOME/.pi/webwright")"
# skills go where pi reads them, ~/.agents/skills, unless PI_ATRIUM_SKILLS_DIR says otherwise
# (PI_ATRIUM_DATA moves pi-atrium's data, not pi's skills)
SKILLS_DIR="$(expand_home "${PI_ATRIUM_SKILLS_DIR:-$HOME/.agents/skills}")"

ORIG_PATH="$PATH"
export PATH="$BIN_DIR:$HOME/.local/bin:$PATH"

# 1. prerequisites -------------------------------------------------------------
say "檢查必要工具"
for cmd in git node npm; do command -v "$cmd" >/dev/null || die "缺少 ${cmd}，請先安裝"; done
# PR platforms: GitHub needs gh, GitLab needs glab, Bitbucket needs a token in atrium-credentials.env
if ! command -v gh >/dev/null; then
  warn "沒有 GitHub CLI（gh）。GitHub 專案開 PR 需要它：brew install gh && gh auth login"
elif ! gh auth status >/dev/null 2>&1; then
  warn "gh 還沒登入，GitHub 專案開不了 PR。請執行：gh auth login"
fi
if ! command -v glab >/dev/null; then
  warn "沒有 GitLab CLI（glab）。只有 GitLab 專案需要：brew install glab && glab auth login"
fi
node_v="$(node -p 'process.versions.node')"
version_ge "$node_v" "$NODE_MIN" || die "pi 需要 Node $NODE_MIN 以上，目前是 $node_v"
ok "git、node ${node_v}、npm"

# 2. pi ------------------------------------------------------------------------
# PI is the pi this install uses: PI_ATRIUM_PI_BIN, else pi on PATH, else this checkout's own. A pi that
# is not the one on PATH is written to atrium.env as PI_ATRIUM_PI_BIN, so the launchers run it too.
LOCAL_PI="$SRC/node_modules/.bin/pi"
PI_BIN_FOR_ENV=""
if [ -n "${PI_ATRIUM_PI_BIN:-}" ]; then
  [ -x "$PI_ATRIUM_PI_BIN" ] || die "PI_ATRIUM_PI_BIN=$PI_ATRIUM_PI_BIN 不存在或不能執行"
  PI="$PI_ATRIUM_PI_BIN"; PI_BIN_FOR_ENV="$PI"
elif command -v pi >/dev/null; then
  PI="pi"
elif [ -x "$LOCAL_PI" ]; then
  PI="$LOCAL_PI"; PI_BIN_FOR_ENV="$PI"
  ok "用這個 repo 的 pi：${LOCAL_PI}（不全域安裝）"
else
  global=0
  if [ "$GLOBAL_PI" = 1 ]; then
    global=1
  elif [ "$YES" = 0 ]; then
    echo "    找不到 pi。可以用 npm install -g 全域安裝，或在這個 repo 執行 npm ci，改用 node_modules/.bin/pi。"
    confirm "    要全域安裝 pi（npm install -g @earendil-works/pi-coding-agent）嗎？" && global=1
  fi
  if [ "$global" = 0 ]; then
    die "沒有 pi，也沒有全域安裝。請擇一：
      - 用 repo 本地的 pi：cd $SRC && npm ci，再重跑 ./install.sh
      - 指定已有的 pi：PI_ATRIUM_PI_BIN=<pi 的路徑> ./install.sh
      - 全域安裝：./install.sh --global-pi"
  fi
  say "全域安裝 pi"
  npm install -g --ignore-scripts @earendil-works/pi-coding-agent
  command -v pi >/dev/null || die "pi 安裝後找不到，請確認 npm 全域 bin 在 PATH 裡"
  PI="pi"
fi
pi_v="$("$PI" --version 2>/dev/null | head -n1 || true)"
ok "pi ${pi_v:-（看不出版本）}：$(command -v "$PI")"
# the version this repo is tested with (package.json devDependencies), e.g. ^1.8.0 -> 1.8.0
pi_want="$(node -p 'require(process.argv[1]).devDependencies?.["@earendil-works/pi-coding-agent"] ?? ""' "$SRC/package.json" 2>/dev/null || true)"
pi_min="$(printf '%s' "$pi_want" | sed 's/^[^0-9]*//')"
if [ -n "$pi_min" ] && ! { [[ "$pi_v" =~ ^[0-9]+(\.[0-9]+)*$ ]] && version_ge "$pi_v" "$pi_min"; }; then
  warn "pi ${pi_v:-（看不出版本）}（$(command -v "$PI")）低於這個 repo 要求的 ${pi_want}，可能有功能不能用。改用 repo 本地的 pi：
      cd $SRC && npm ci
      PI_ATRIUM_PI_BIN=$LOCAL_PI ./install.sh   （啟動指令也會用它）
    或更新全域的 pi：npm install -g @earendil-works/pi-coding-agent"
fi

# 3. herdr ---------------------------------------------------------------------
if [ "$SKIP_HERDR" = 0 ]; then
  if command -v hc >/dev/null; then
    ok "herdr-core 已安裝（$(hc --version 2>/dev/null | head -n1)）"
  else
    say "安裝 herdr-core（hc）"
    echo "    將執行官方安裝腳本：curl -fsSL https://releases.herdr.dev/core/install.sh | sh"
    if confirm "    繼續？"; then
      curl -fsSL https://releases.herdr.dev/core/install.sh | sh
      command -v hc >/dev/null || die "hc 安裝後找不到，請確認 ~/.local/bin 在 PATH 裡"
      ok "herdr-core $(hc --version 2>/dev/null | head -n1)"
    else
      warn "略過 herdr-core。總管和負責人需要 hc 才能派工。"
    fi
  fi

  if [ "$WITH_APP" = 0 ] && [ "$YES" = 0 ] && ! command -v herdr-app >/dev/null; then
    confirm "要一起安裝 Herdr App（圖形介面，可看所有 agent 狀態）嗎？" && WITH_APP=1
  fi
  if [ "$WITH_APP" = 1 ] && ! command -v herdr-app >/dev/null; then
    say "安裝 Herdr App"
    if [ "$(uname -s)" = Darwin ] && command -v brew >/dev/null; then
      brew install --cask herdr-app
    else
      curl -fsSL https://releases.herdr.dev/app/install.sh | sh
    fi
    ok "Herdr App"
  fi
fi

# 4. moving from pi-kit (the old name) ----------------------------------------------
OLD_HOME="$HOME/.pi/kit"; OLD_ENV="$HOME/.pi/kit.env"; OLD_STATE="$HOME/.pi/kit-state"
NEW_STATE="$STATE_DIR"
if [ -f "$OLD_ENV" ] || [ -d "$OLD_STATE" ] || [ -d "$OLD_HOME" ]; then
  say "從 pi-kit 搬到 pi-atrium"
  if [ -f "$OLD_ENV" ] && [ ! -f "$ATRIUM_ENV" ]; then
    mkdir -p "$(dirname "$ATRIUM_ENV")"
    sed 's/PI_KIT_/PI_ATRIUM_/g' "$OLD_ENV" > "$ATRIUM_ENV"
    chmod 600 "$ATRIUM_ENV"
    mv "$OLD_ENV" "$OLD_ENV.migrated"
    ok "設定：${OLD_ENV} → ${ATRIUM_ENV}（舊檔改名為 kit.env.migrated）"
  fi
  if [ -d "$OLD_STATE" ] && [ ! -e "$NEW_STATE" ]; then
    mv "$OLD_STATE" "$NEW_STATE"
    ok "核准紀錄：$OLD_STATE → $NEW_STATE"
  fi
  if [ -d "$OLD_HOME" ] && [ "$OLD_HOME" != "$SRC" ]; then
    "$PI" remove "$OLD_HOME" >/dev/null 2>&1 || true
    rm -rf "$OLD_HOME"
    ok "已移除舊的 pi-kit 套件（${OLD_HOME}）"
  fi
  ok "看板、記憶、紀錄和無專案任務的位置不變"
fi

# 5. copy the package ----------------------------------------------------------
say "安裝 pi-atrium 到 $ATRIUM_HOME"
if [ "$SRC" != "$ATRIUM_HOME" ]; then
  mkdir -p "$ATRIUM_HOME"
  if command -v rsync >/dev/null; then
    rsync -a --delete --exclude node_modules --exclude .git --exclude test --exclude '.test-work-*' "$SRC/" "$ATRIUM_HOME/"
  else
    find "$ATRIUM_HOME" -mindepth 1 -maxdepth 1 ! -name node_modules -exec rm -rf {} +
    (cd "$SRC" && tar --exclude node_modules --exclude .git --exclude test --exclude '.test-work-*' -cf - .) | (cd "$ATRIUM_HOME" && tar -xf -)
  fi
  # the commit `pi-atrium engine info` reports (the copy has no .git). Only from a checkout: SRC itself
  # has .git (a file in a worktree). A plain copy inside another repo must not report that repo's commit.
  if [ -e "$SRC/.git" ] && commit="$(git -C "$SRC" rev-parse HEAD 2>/dev/null)"; then
    echo "$commit" >"$ATRIUM_HOME/COMMIT"
  fi
fi
chmod +x "$ATRIUM_HOME"/bin/pi-*
# running agents compare this with the one they loaded and reload when idle (extensions/lifecycle.ts)
printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$$" >"$ATRIUM_HOME/.installed"
ok "檔案已複製"

mkdir -p "$BIN_DIR"
for b in pi-dispatcher pi-owner pi-worker pi-reviewer pi-verifier pi-researcher pi-assistant pi-admin pi-atrium; do ln -sfn "$ATRIUM_HOME/bin/$b" "$BIN_DIR/$b"; done
# remove the launcher of the old single-project layout
if [ -L "$BIN_DIR/pi-lead" ]; then rm -f "$BIN_DIR/pi-lead"; fi
ok "啟動指令：$BIN_DIR/{pi-dispatcher,pi-owner,pi-worker,pi-reviewer,pi-verifier,pi-researcher,pi-assistant,pi-admin}，引擎介面：$BIN_DIR/pi-atrium"
case ":$ORIG_PATH:" in
  *":$BIN_DIR:"*) ;;
  *) warn "$BIN_DIR 不在你的 PATH。請加到 ~/.zprofile（macOS）或 ~/.profile：export PATH=\"$BIN_DIR:\$PATH\"" ;;
esac

# 6. provider + models -----------------------------------------------------------
# Older installs wrote PI_ATRIUM_MAX_AWAITING='3' on their own. It would keep that limit (atrium.env
# wins over atrium.json), so only that exact default is turned off; any other value is yours and stays.
if [ -f "$ATRIUM_ENV" ] && grep -q "^export PI_ATRIUM_MAX_AWAITING='3'$" "$ATRIUM_ENV"; then
  sed -i.bak "s/^export PI_ATRIUM_MAX_AWAITING='3'$/# export PI_ATRIUM_MAX_AWAITING='3'  # 舊版自動寫入的上限，已停用/" "$ATRIUM_ENV"
  rm -f "$ATRIUM_ENV.bak"
  chmod 600 "$ATRIUM_ENV"
  warn "已停用 ${ATRIUM_ENV} 裡的 PI_ATRIUM_MAX_AWAITING='3'：那是舊版自動寫入的預設，現在預設不設上限，改成提醒你目前有幾個 PR 等你驗證。如果 3 是你自己要的，把那一行開頭的 # 拿掉，或在 atrium.json 設 backpressure.maxAwaiting"
fi
if [ -f "$ATRIUM_ENV" ] && [ "$RECONFIGURE" = 0 ]; then
  ok "沿用既有設定 ${ATRIUM_ENV}（要重設請加 --reconfigure）"
  if ! grep -q PI_ATRIUM_PROJECTS_ROOT "$ATRIUM_ENV"; then
    projects="$(ask_value PI_ATRIUM_PROJECTS_ROOT "專案根目錄（底下每個 git repo 就是一個專案，可用 : 分隔多個）" "${PI_ATRIUM_PROJECTS_ROOT:-$HOME/projects}")"
    printf "export PI_ATRIUM_PROJECTS_ROOT='%s'\n" "$projects" >>"$ATRIUM_ENV"
    ok "已加入 PI_ATRIUM_PROJECTS_ROOT=$projects"
  fi
  if [ -n "$PI_BIN_FOR_ENV" ] && ! grep -qxF "export PI_ATRIUM_PI_BIN='$PI_BIN_FOR_ENV'" "$ATRIUM_ENV"; then
    safe PI_ATRIUM_PI_BIN "$PI_BIN_FOR_ENV"
    printf "# The pi the launchers run (not the one on PATH).\nexport PI_ATRIUM_PI_BIN='%s'\n" "$PI_BIN_FOR_ENV" >>"$ATRIUM_ENV"
    ok "已加入 PI_ATRIUM_PI_BIN=$PI_BIN_FOR_ENV"
  fi
else
  say "設定模型來源"
  echo "    常見的 provider：amazon-bedrock、anthropic（Claude 訂閱或 API key）、openai、openrouter"
  echo "    mixed：不同角色用不同 provider，每個模型都寫成 provider/model（例如 anthropic/claude-opus-4-6）"
  echo "    直接按 Enter 或輸入 skip：先跳過，用 pi 自己的預設（之後可以 --reconfigure）"
  # no provider given but a model already says provider/model: that is mixed
  def_provider=skip
  # shellcheck disable=SC2086 # MODEL_VARS is a list of names
  if any_model "$QUALIFIED" PI_LEAD_MODEL $MODEL_VARS; then def_provider=mixed; fi
  provider="$(ask_value PI_ATRIUM_PROVIDER "Provider" "${PI_ATRIUM_PROVIDER:-$def_provider}")"
  case "$provider" in "" | skip | none) provider="" ;; esac
  mixed=0
  if [ "$provider" = mixed ]; then mixed=1; provider=""; fi

  profile=""
  region=""
  owner=""
  dispatcher=""
  worker=""
  fast=""
  review=""
  assistant=""
  admin=""
  # ask_bedrock: the AWS profile and region the agents call Bedrock with (sets profile, region)
  ask_bedrock() {
    profile="$(ask_value AWS_PROFILE "AWS profile" "${AWS_PROFILE:-default}")"
    def_region="${AWS_REGION:-}"
    if [ -z "$def_region" ] && command -v aws >/dev/null; then
      def_region="$(aws configure get region --profile "$profile" 2>/dev/null || true)"
    fi
    region="$(ask_value AWS_REGION "AWS region" "$def_region")"
    [ -n "$region" ] || die "Bedrock 需要 AWS region"
    if command -v aws >/dev/null; then
      if aws configure get sso_session --profile "$profile" >/dev/null 2>&1 \
         || aws configure get sso_start_url --profile "$profile" >/dev/null 2>&1; then
        warn "這是 SSO profile。token 過期時請執行：aws sso login --profile $profile"
      fi
    fi
  }
  if [ "$provider" = "amazon-bedrock" ]; then ask_bedrock; fi

  # model VAR "question" "default": a role's model, provider/model when mixed
  model() { if [ "$mixed" = 1 ]; then ask_value "$@" qualified; else ask_value "$@"; fi; }

  if [ -z "$provider" ] && [ "$mixed" = 0 ]; then
    ok "略過模型設定：所有角色都用 pi 自己的預設模型"
    echo "    第一次執行 pi 時，用 /login 登入、/model 選模型。之後想分角色用不同模型，執行 ./install.sh --reconfigure"
  else
    if [ "$YES" = 0 ] && [ "$mixed" = 1 ]; then
      echo "    每個角色的模型都寫成 provider/model，例如 anthropic/claude-opus-4-6、openai/gpt-5.4。"
      echo "    某個 provider 有哪些模型：pi --list-models <provider>"
    elif [ "$YES" = 0 ]; then
      say "${provider} 上可用的模型"
      AWS_PROFILE="$profile" AWS_REGION="$region" "$PI" --list-models "$provider" 2>/dev/null | head -40 \
        || warn "列不出模型。可能還沒登入（執行 pi 後輸入 /login ${provider}，或設定 API key 環境變數），可以先填，之後再確認。"
      echo "    請填模型 ID，或 pi 能比對到唯一模型的關鍵字。留空就用 pi 的預設模型。"
    fi
    owner="$(model PI_OWNER_MODEL "負責人模型（規劃、盯需求與驗證，建議最強）" "${PI_OWNER_MODEL:-${PI_LEAD_MODEL:-}}")"
    dispatcher="$(model PI_DISPATCHER_MODEL "總管模型（判斷專案、轉達進度，可以用中階）" "${PI_DISPATCHER_MODEL:-$owner}")"
    worker="$(model PI_WORKER_MODEL "Worker 模型（一般實作，建議中階）" "${PI_WORKER_MODEL:-$owner}")"
    fast="$(model PI_FAST_MODEL "Fast worker 模型（機械性工作，建議便宜）" "${PI_FAST_MODEL:-$worker}")"
    review="$(model PI_REVIEW_MODEL "Reviewer 模型（建議跟負責人一樣）" "${PI_REVIEW_MODEL:-$owner}")"
    assistant="$(model PI_ASSISTANT_MODEL "助理模型（無專案任務：查資料、整理、維運）" "${PI_ASSISTANT_MODEL:-$worker}")"
    admin="$(model PI_ADMIN_MODEL "管理員模型（全域設定與 skills，建議跟負責人一樣）" "${PI_ADMIN_MODEL:-$owner}")"
  fi

  # mixed: each provider the models name is logged in once; Bedrock also needs its AWS profile and region
  if [ "$mixed" = 1 ]; then
    providers=""
    for m in "$owner" "$dispatcher" "$worker" "$fast" "$review" "$assistant" "$admin"; do
      p="${m%%/*}"
      case " $providers " in *" $p "*) ;; *) providers="${providers:+$providers }$p" ;; esac
    done
    say "這些模型要登入的 provider：$providers"
    for p in $providers; do
      if [ "$p" = amazon-bedrock ]; then
        echo "    amazon-bedrock：用下面問的 AWS profile 的憑證（也可以在 pi 裡 /login amazon-bedrock）"
      else
        echo "    ${p}：在 pi 裡輸入 /login ${p}，或在終端機執行 pi auth login ${p}"
      fi
    done
    echo "    登入資料都存在同一份 ${PI_AGENT_DIR}/auth.json，每個 provider 一筆，互不覆蓋"
    case " $providers " in *" amazon-bedrock "*) ask_bedrock ;; esac
  fi
  projects="$(ask_value PI_ATRIUM_PROJECTS_ROOT "專案根目錄（底下每個 git repo 就是一個專案，可用 : 分隔多個）" "${PI_ATRIUM_PROJECTS_ROOT:-$HOME/projects}")"

  # keep a limit already set (environment, else the current atrium.env); none by default
  max_awaiting="${PI_ATRIUM_MAX_AWAITING:-$(sed -n "s/^export PI_ATRIUM_MAX_AWAITING='\([^']*\)'$/\1/p" "$ATRIUM_ENV" 2>/dev/null || true)}"
  # the values not asked above, which go into atrium.env as well
  safe PI_ATRIUM_MAX_AWAITING "$max_awaiting"
  safe PI_ATRIUM_ADMIN_ZONES "${PI_ATRIUM_ADMIN_ZONES:-}"
  safe PI_ATRIUM_PI_BIN "$PI_BIN_FOR_ENV"
  mkdir -p "$(dirname "$ATRIUM_ENV")"
  umask 077
  {
    echo "# pi-atrium settings. Edit and restart the agents to apply."
    echo "# Empty provider / model: use pi's own default (set with /login and /model inside pi)."
    if [ "$mixed" = 1 ]; then
      echo "# Mixed providers: the provider stays empty and each model is provider/model."
    fi
    if [ "$provider" = "amazon-bedrock" ] || [ -n "$region" ]; then
      echo "export AWS_PROFILE='$profile'"
      echo "export AWS_REGION='$region'"
    fi
    echo "export PI_ATRIUM_PROVIDER='$provider'"
    echo "export PI_ATRIUM_PROJECTS_ROOT='$projects'"
    echo "export PI_OWNER_MODEL='$owner'"
    echo "export PI_DISPATCHER_MODEL='$dispatcher'"
    echo "export PI_WORKER_MODEL='$worker'"
    echo "export PI_FAST_MODEL='$fast'"
    echo "export PI_REVIEW_MODEL='$review'"
    echo "export PI_ASSISTANT_MODEL='$assistant'"
    echo "export PI_ADMIN_MODEL='$admin'"
    echo "# Extra folders the admin may change (each change still needs your approval), colon-separated."
    echo "export PI_ATRIUM_ADMIN_ZONES='${PI_ATRIUM_ADMIN_ZONES:-}'"
    echo "# How many PRs may wait for your verification before owners stop opening new ones."
    echo "# Empty: no limit (you are reminded of the count instead). Also settable in atrium.json."
    echo "export PI_ATRIUM_MAX_AWAITING='${max_awaiting}'"
    if [ -n "$PI_BIN_FOR_ENV" ]; then
      echo "# The pi the launchers run (not the one on PATH)."
      echo "export PI_ATRIUM_PI_BIN='$PI_BIN_FOR_ENV'"
    fi
  } >"$ATRIUM_ENV"
  umask 022
  ok "已寫入 $ATRIUM_ENV"
fi

# prompt cache lifetimes (extensions/lib/prompt-cache.ts): pi keeps an idle prompt cache warm only for models
# whose catalog entry says how long it lives, and its catalog leaves that out for Claude on Bedrock and OpenRouter.
# For the role models in atrium.env that are, add it to models.json (modelOverrides), once each, after asking:
# models.json is your pi's own file. --yes adds it; with no terminal to answer from, nothing is written.
pc_cli="$ATRIUM_HOME/extensions/lib/prompt-cache-cli.ts"
pc_models="$PI_AGENT_DIR/models.json"
pc_args=()
while IFS= read -r line; do pc_args+=("$line"); done < <(
  # shellcheck disable=SC1090
  . "$ATRIUM_ENV" 2>/dev/null || true
  printf '%s\n' "${PI_ATRIUM_PROVIDER:-}"
  for v in $MODEL_VARS PI_LEAD_MODEL PI_RESEARCH_MODEL PI_VERIFY_MODEL; do printf '%s\n' "${!v:-}"; done
)
pc_plan="$(node --experimental-strip-types --no-warnings "$pc_cli" plan "$pc_models" "${pc_args[@]}" 2>&1)" || pc_plan="!$pc_plan"
if [ "${pc_plan:0:1}" = "!" ]; then
  warn "讀不懂 ${pc_models}，沒有補上 prompt cache 的存活時間：${pc_plan#!}"
elif [ -n "$pc_plan" ]; then
  say "這些模型 pi 不知道 prompt cache 能活多久，所以閒置時不會幫它們續 cache（負責人等 worker 時最常遇到）："
  printf '%s\n' "$pc_plan" | while IFS="$(printf '\t')" read -r p m; do echo "    ${p}/${m}"; done
  echo "    可以在 ${pc_models} 的 modelOverrides 補上 promptCache: {\"short\": 300, \"long\": 3600}（Claude 的 5 分鐘和 1 小時）"
  if [ "$YES" = 0 ] && [ "$HAVE_TTY" = 0 ]; then
    warn "沒有終端機可以回答，沒有改 ${pc_models}；之後執行 ./install.sh 再選"
  elif confirm "要補上嗎？"; then
    if node --experimental-strip-types --no-warnings "$pc_cli" apply "$pc_models" "${pc_args[@]}" >/dev/null; then
      ok "已在 ${pc_models} 補上 prompt cache 的存活時間"
    else
      warn "寫不進 ${pc_models}，沒有補上"
    fi
  else
    ok "沒有改 ${pc_models}"
  fi
fi

# settings file: created once with the defaults, never overwritten
if [ -e "$ATRIUM_CONFIG" ]; then
  ok "沿用既有設定檔 ${ATRIUM_CONFIG}"
else
  mkdir -p "$(dirname "$ATRIUM_CONFIG")"
  cat >"$ATRIUM_CONFIG" <<'CONFIG_EOF'
{
  "backpressure": { "maxAwaiting": null, "remindAt": 1 },
  "herdr": { "layout": null }
}
CONFIG_EOF
  ok "已建立 ${ATRIUM_CONFIG}（背壓、資料夾、herdr layout；說明見 README〈設定檔〉）"
fi

# global allowlist: when atrium.json has no allowCommands, add the default list once and record that exact list
# as approved (extensions/lib/allowlist.ts), so what you installed is never asked about. Your own list, even an
# empty one ("allowCommands": [] turns it off), and every other setting in the file stay as they are.
allow="$(CONFIG="$ATRIUM_CONFIG" DEFAULTS="$ATRIUM_HOME/extensions/lib/default-allow-commands.json" STATE="$STATE_DIR" node -e '
  const fs = require("fs"); const path = require("path"); const crypto = require("crypto");
  const file = process.env.CONFIG;
  let cfg;
  try { cfg = JSON.parse(fs.readFileSync(file, "utf8")); } catch { console.log("unreadable"); process.exit(0); }
  if (!cfg || typeof cfg !== "object" || Array.isArray(cfg)) { console.log("unreadable"); process.exit(0); }
  if (cfg.allowCommands !== undefined) { console.log("kept"); process.exit(0); }
  const list = JSON.parse(fs.readFileSync(process.env.DEFAULTS, "utf8")).map((e) => e.command);
  cfg.allowCommands = list;
  fs.writeFileSync(file, JSON.stringify(cfg, null, 2) + "\n");
  fs.mkdirSync(process.env.STATE, { recursive: true, mode: 0o700 });
  const approvals = path.join(process.env.STATE, "allow-approvals.json");
  let all = {}; try { all = JSON.parse(fs.readFileSync(approvals, "utf8")); } catch {}
  all[path.resolve(file)] = crypto.createHash("sha256").update(JSON.stringify(list)).digest("hex");
  fs.writeFileSync(approvals, JSON.stringify(all, null, 2), { mode: 0o600 });
  console.log("added " + list.length);
' || true)"
case "$allow" in
  added*) ok "已在 ${ATRIUM_CONFIG} 加入全域免確認清單（${allow#added } 個指令，所有專案共用；說明見 README〈全域免確認清單〉）" ;;
  kept) ok "沿用你在 ${ATRIUM_CONFIG} 的 allowCommands" ;;
  *) warn "讀不懂 ${ATRIUM_CONFIG}，沒有加入全域免確認清單" ;;
esac

# allowWrite: folders outside the project that write and edit change without asking. Set once, when atrium.json has
# none yet; a list already there (an empty one too: the person chose none) is never changed, --yes included, and is
# asked about again only with --reconfigure (interactively). The defaults (scripts/allow-write-setup.mjs
# DEFAULT_FOLDERS): ~/pi-tasks, ~/.herdr and ~/.pi (all of it: ~/.pi/agent's global rules and settings, atrium.json,
# the ledger). Interactively Enter keeps them, "n" drops them, more can be added after; --yes writes them (the person
# gave the flag). With no terminal to answer from and no --yes (HAVE_TTY=0: a pipe, CI, another program), nobody saw
# or chose anything: nothing is written and allowWrite stays unset. What is written here is approved here
# (allow-write-setup.mjs write): pi does not ask again.
aw="$ATRIUM_HOME/scripts/allow-write-setup.mjs"
aw_has="$(node "$aw" has "$ATRIUM_CONFIG" 2>/dev/null || echo unreadable)"
aw_defaults=()
while IFS= read -r f; do aw_defaults+=("$f"); done < <(node "$aw" defaults 2>/dev/null || true)
aw_list="$(printf '%s、' ${aw_defaults[@]+"${aw_defaults[@]}"})"
aw_list="${aw_list%、}"
# aw_write FOLDER...: sets allowWrite to these and approves them; prints what was written
aw_write() {
  local done_
  done_="$(node "$aw" write "$ATRIUM_CONFIG" "$STATE_DIR" "$@" 2>/dev/null || true)"
  case "$done_" in
    "written 0") ok "沒有設定免確認寫入的資料夾；之後要加，改 ${ATRIUM_CONFIG} 的 allowWrite 或執行 ./install.sh --reconfigure" ;;
    written*) ok "已在 ${ATRIUM_CONFIG} 設定 allowWrite（${done_#written } 個資料夾，已核准，不會再問）" ;;
    *) warn "讀不懂 ${ATRIUM_CONFIG}，沒有設定 allowWrite" ;;
  esac
}
if [ "$aw_has" = unreadable ]; then
  : # the allowlist step above already said the file cannot be read
elif [ "$aw_has" != unset ] && { [ "$YES" = 1 ] || [ "$HAVE_TTY" = 0 ] || [ "$RECONFIGURE" = 0 ] \
  || ! confirm "要重新設定免確認寫入的資料夾（allowWrite，目前 ${aw_has#set } 個）嗎"; }; then
  ok "沿用 ${ATRIUM_CONFIG} 的 allowWrite（${aw_has#set } 個資料夾）"
elif [ "$YES" = 1 ]; then
  aw_write ${aw_defaults[@]+"${aw_defaults[@]}"}
  echo "    --yes：免確認寫入的資料夾用預設 ${aw_list}（整個資料夾，含 ~/.pi/agent 的全域規則與設定、atrium.json、ledger）。"
  echo "    要改：編輯 ${ATRIUM_CONFIG} 的 allowWrite，或在終端執行 ./install.sh --reconfigure。"
elif [ "$HAVE_TTY" = 0 ]; then
  warn "沒有終端可以回答，沒有設定免確認寫入的資料夾（allowWrite）；之後在終端執行 ./install.sh --reconfigure 設定，或用 ./install.sh --yes 寫入預設（${aw_list}）"
else
  say "免確認寫入的資料夾（allowWrite）"
  echo "    agent 用 write、edit 寫入目前專案以外的檔案時，會先問你；列在這裡的資料夾不用再問。"
  echo "    預設：${aw_list}，都是整個資料夾。~/.pi 包括 ~/.pi/agent 的全域規則（AGENTS.md）和 settings.json、"
  echo "    ~/.pi/atrium.json 的設定、~/.pi/ledger 的稽核紀錄，agent 改它們不會再問。"
  echo "    pi-atrium 本身、看板、記憶、核准紀錄、確認紀錄（flow/）、機密檔照舊受保護；bash 指令不受影響。"
  echo "    之後要改：編輯 ${ATRIUM_CONFIG} 的 allowWrite，或 ./install.sh --reconfigure。"
  aw_folders=()
  if [[ "$(ask "    用這些預設嗎？直接按 Enter＝用，n＝不要" "Y")" =~ ^[Nn] ]]; then
    ok "不用預設"
  else
    for f in ${aw_defaults[@]+"${aw_defaults[@]}"}; do
      if where="$(node "$aw" check "$f")"; then
        aw_folders+=("$f")
        ok "$where"
      else
        warn "略過 ${f}：${where}"
      fi
    done
  fi
  echo "    要再加的資料夾：一行一個，/ 或 ~/ 開頭；直接按 Enter 結束。不能是 / 或整個家目錄。"
  while :; do
    f="$(ask "    資料夾" "")"
    [ -z "$f" ] && break
    if where="$(node "$aw" check "$f")"; then
      aw_folders+=("$f")
      ok "$where"
    else
      warn "略過 ${f}：${where}"
    fi
  done
  aw_write ${aw_folders[@]+"${aw_folders[@]}"}
fi

# 7. register the pi package ---------------------------------------------------
say "註冊 pi package"
if grep -qF "$ATRIUM_HOME" <<<"$("$PI" list 2>/dev/null || true)"; then
  ok "已註冊（檔案已更新，執行中的 pi 用 /reload 套用）"
else
  "$PI" install "$ATRIUM_HOME"
  ok "pi install $ATRIUM_HOME"
fi

# 8. herdr templates -----------------------------------------------------------
if command -v hc >/dev/null || [ -d "$(dirname "$HC_TEMPLATES")" ]; then
  say "寫入 herdr templates 到 $HC_TEMPLATES"
  mkdir -p "$HC_TEMPLATES"
  for t in "$ATRIUM_HOME"/herdr-templates/*.md; do
    dest="$HC_TEMPLATES/$(basename "$t")"
    tmp="$(mktemp)"
    sed "s#@KIT_BIN@#$ATRIUM_HOME/bin#g" "$t" >"$tmp"
    if [ -f "$dest" ] && ! cmp -s "$tmp" "$dest" && ! grep -qF "$ATRIUM_HOME/bin" "$dest"; then
      cp "$dest" "$dest.bak"
      warn "已備份你原本的 $(basename "$dest") 為 .bak"
    fi
    mv "$tmp" "$dest"
  done
  ok "templates：pi-owner、pi-worker、pi-worker-fast、pi-reviewer、pi-verifier、pi-assistant、pi-admin"
fi

# 8b. Herdr App layout and atrium mod --------------------------------------------
# Only with the Herdr App (its folder or its command) and without --skip-herdr. A pi-atrium.json that is not
# the copy this installed (kept in the state folder) is the person's: backed up as .bak first, or as .bak.<time>
# when a different .bak is already there (that one, restored by uninstall.sh, is never overwritten). Then atrium.json's
# herdr.layout becomes "pi-atrium" (the dispatcher switches to it); nothing else in the file changes.
# Layouts are compared apart from the dispatcher pin (the mod writes the dispatcher's address there), mods apart from
# the files Herdr writes itself (scripts/herdr-app.mjs). The mod folder follows the same rules as the layout.
if [ "$SKIP_HERDR" = 0 ] && { [ -d "$HERDR_APP_DIR" ] || command -v herdr-app >/dev/null; }; then
  say "安裝 Herdr App layout 到 $HERDR_APP_DIR/layouts"
  layout_src="$ATRIUM_HOME/herdr-layouts/pi-atrium.json"
  layout_dest="$HERDR_APP_DIR/layouts/pi-atrium.json"
  layout_mine="$STATE_DIR/herdr-layout-installed.json"
  mkdir -p "$HERDR_APP_DIR/layouts" "$STATE_DIR"
  same="$ATRIUM_HOME/scripts/herdr-app.mjs"
  if [ -f "$layout_dest" ] && ! node "$same" same-layout "$layout_dest" "$layout_src" && ! node "$same" same-layout "$layout_dest" "$layout_mine"; then
    bak="$layout_dest.bak"
    if [ -e "$bak" ] && ! cmp -s "$layout_dest" "$bak"; then bak="$layout_dest.bak.$(date +%Y%m%d%H%M%S).$$"; fi
    cp "$layout_dest" "$bak"
    warn "已備份你原本的 pi-atrium.json 為 $(basename "$bak")"
  fi
  cp "$layout_src" "$layout_dest"
  cp "$layout_src" "$layout_mine"
  ok "layout：${layout_dest}"
  mod_src="$ATRIUM_HOME/herdr-mods/pi-atrium"
  mod_dest="$HERDR_APP_DIR/mods/pi-atrium"
  mod_mine="$STATE_DIR/herdr-mod-installed/pi-atrium"
  # Before 0.8 the mod was installed as mods/atrium, the name the atrium project's own mod has. That copy goes
  # when it is still the one an older install put there (as its state folder kept it); anything else there
  # (atrium's mod, or a copy you changed) is left alone. A .bak an older install made of yours comes back.
  old_dest="$HERDR_APP_DIR/mods/atrium"
  old_mine="$STATE_DIR/herdr-mod-installed/atrium"
  if [ -d "$old_dest" ] && [ -d "$old_mine" ] && node "$same" same-mod "$old_dest" "$old_mine"; then
    rm -rf "$old_dest" "$old_mine"
    [ -d "$old_dest.bak" ] && mv "$old_dest.bak" "$old_dest"
    ok "移除舊名稱的 mod：${old_dest}（現在叫 pi-atrium）"
  elif [ -d "$old_mine" ]; then
    rm -rf "$old_mine"
    [ -d "$old_dest" ] && warn "${old_dest} 不是 pi-atrium 上次裝的那份，沒有動它（pi-atrium 的 mod 現在裝在 mods/pi-atrium）"
  fi
  if [ -d "$mod_dest" ] && ! node "$same" same-mod "$mod_dest" "$mod_src" && ! node "$same" same-mod "$mod_dest" "$mod_mine"; then
    bak="$mod_dest.bak"
    if [ -e "$bak" ] && ! node "$same" same-mod "$mod_dest" "$bak"; then bak="$mod_dest.bak.$(date +%Y%m%d%H%M%S).$$"; fi
    rm -rf "$bak"
    cp -R "$mod_dest" "$bak"
    warn "已備份你原本的 mods/pi-atrium 為 $(basename "$bak")"
  fi
  mkdir -p "$mod_dest" "$mod_mine"
  for f in "$mod_src"/*; do
    cp "$f" "$mod_dest/"
    cp "$f" "$mod_mine/"
  done
  # files an older pi-atrium shipped and this one no longer does
  for f in "$mod_mine"/*; do
    [ -e "$mod_src/$(basename "$f")" ] && continue
    rm -f "$f" "$mod_dest/$(basename "$f")"
  done
  ok "mod：${mod_dest}"
  prev="$(CONFIG="$ATRIUM_CONFIG" node -e '
    const fs = require("fs"); const file = process.env.CONFIG;
    let cfg;
    try { cfg = JSON.parse(fs.readFileSync(file, "utf8")); } catch { console.log("unreadable"); process.exit(0); }
    const ok = (o) => o && typeof o === "object" && !Array.isArray(o);
    if (!ok(cfg) || (cfg.herdr !== undefined && !ok(cfg.herdr))) { console.log("unreadable"); process.exit(0); }
    const before = cfg.herdr?.layout;
    if (before !== "pi-atrium") {
      cfg.herdr = { ...cfg.herdr, layout: "pi-atrium" };
      fs.writeFileSync(file, JSON.stringify(cfg, null, 2) + "\n");
    }
    console.log(before === undefined ? "沒有設定" : JSON.stringify(before));
  ' || true)"
  case "$prev" in
    unreadable | "") warn "讀不懂 ${ATRIUM_CONFIG}，沒有設定 herdr.layout" ;;
    *) ok "${ATRIUM_CONFIG} 的 herdr.layout 設為 \"pi-atrium\"（原本：${prev}）；不要切換就改回 null" ;;
  esac
fi

# 9. global AGENTS.md, memory, ledger, safer pi settings ---------------------------
mkdir -p "$PI_AGENT_DIR"
mkdir -p "$MEMORY_DIR" "$LEDGER_DIR" "$STATE_DIR" "$BOARD_DIR" "$TASKS_DIR"
chmod 700 "$MEMORY_DIR" "$LEDGER_DIR" "$STATE_DIR" "$BOARD_DIR"
CREDS="${PI_ATRIUM_CREDENTIALS:-$HOME/.pi/atrium-credentials.env}"
if [ ! -f "$CREDS" ]; then
  (umask 077; cat >"$CREDS" <<'CREDS_EOF'
# Tokens for PR providers. Only the providers read this file; agents need your approval to read it.
# Bitbucket Cloud: an Atlassian API token with pull request read/write
# BITBUCKET_EMAIL=you@example.com
# BITBUCKET_API_TOKEN=
# Bitbucket Data Center / Server: an HTTP access token with repository write
# BITBUCKET_DC_TOKEN=
CREDS_EOF
  )
  ok "已建立 ${CREDS}（權限 600，用 Bitbucket 時填 token）"
fi
chmod 600 "$CREDS"

# /share uploads the whole session (client code, command output) without asking.
# Pointing it at "radius" (which needs a separate login and never falls back to a gist)
# turns it off unless you deliberately sign in. Only changed when still on the default.
share="$(SETTINGS="$PI_AGENT_DIR/settings.json" node -e '
  const fs = require("fs"); const f = process.env.SETTINGS;
  let s = {}; try { s = JSON.parse(fs.readFileSync(f, "utf8")); } catch {}
  if (s.sessionShareDestination === undefined || s.sessionShareDestination === "auto") {
    s.sessionShareDestination = "radius";
    fs.writeFileSync(f, JSON.stringify(s, null, 2) + "\n");
    console.log("changed");
  }' || true)"
if [ "$share" = changed ]; then ok "已停用 /share 自動上傳成 gist（sessionShareDestination=radius）"; fi
if [ ! -f "$PI_AGENT_DIR/AGENTS.md" ]; then
  cp "$ATRIUM_HOME/agents/AGENTS.md" "$PI_AGENT_DIR/AGENTS.md"
  ok "已建立 $PI_AGENT_DIR/AGENTS.md"
elif ! cmp -s "$ATRIUM_HOME/agents/AGENTS.md" "$PI_AGENT_DIR/AGENTS.md"; then
  cp "$ATRIUM_HOME/agents/AGENTS.md" "$PI_AGENT_DIR/AGENTS.pi-atrium.md"
  warn "你已經有 AGENTS.md，沒有覆蓋。pi-atrium 版本放在 AGENTS.pi-atrium.md，需要的話自己合併。"
fi
ok "記憶：${MEMORY_DIR}　看板：${BOARD_DIR}　紀錄：${LEDGER_DIR}　狀態：${STATE_DIR}　無專案任務：${TASKS_DIR}"

# 9b. development skills and webwright ---------------------------------------------
# webwright's browser: a venv of its own (never the system Python's packages), pinned with hashes.
if [ -x "$WEBWRIGHT_DIR/bin/python" ] && [ "$WITH_WEBWRIGHT" = 0 ]; then
  ok "webwright：沿用 ${WEBWRIGHT_DIR}（要重新安裝請加 --with-webwright）"
else
  want_ww=0
  if [ "$WITH_WEBWRIGHT" = 1 ]; then want_ww=1
  elif [ "$YES" = 0 ] && [ "$NO_SKILLS" = 0 ] && confirm "要安裝 webwright 的瀏覽器嗎（驗收網頁用；Python venv + Playwright + Firefox，約 300 MB）"; then want_ww=1
  fi
  if [ "$want_ww" = 1 ]; then
    say "安裝 webwright 到 $WEBWRIGHT_DIR"
    ww_ok=0
    if command -v uv >/dev/null; then
      uv venv --python-preference only-system "$WEBWRIGHT_DIR" >/dev/null \
        && uv pip install --python "$WEBWRIGHT_DIR/bin/python" --require-hashes -r "$ATRIUM_HOME/tools/webwright/requirements.txt" \
        && ww_ok=1
    elif command -v python3 >/dev/null; then
      python3 -m venv "$WEBWRIGHT_DIR" \
        && "$WEBWRIGHT_DIR/bin/python" -m pip install --quiet --require-hashes -r "$ATRIUM_HOME/tools/webwright/requirements.txt" \
        && ww_ok=1
    else
      warn "沒有 python3 也沒有 uv，webwright 沒有安裝"
    fi
    if [ "$ww_ok" = 1 ] && "$WEBWRIGHT_DIR/bin/python" -m playwright install firefox; then
      ok "webwright：${WEBWRIGHT_DIR}/bin/python"
    elif [ "$ww_ok" = 1 ]; then
      warn "Playwright 裝好了，但 Firefox 下載失敗：之後執行 ${WEBWRIGHT_DIR}/bin/python -m playwright install firefox"
    else
      warn "webwright 安裝失敗，其他部分照常；之後可再執行 ./install.sh --with-webwright"
    fi
  fi
fi

if [ "$NO_SKILLS" = 1 ]; then
  ok "skills：依 --no-skills 沒有安裝"
else
  say "安裝開發用 skills 到 $SKILLS_DIR"
  if skills_out="$(node "$ATRIUM_HOME/scripts/install-skills.mjs" install --from "$ATRIUM_HOME/skills" --to "$SKILLS_DIR" \
      --manifest "$STATE_DIR/skills-installed.json" --var "WEBWRIGHT_PYTHON=$WEBWRIGHT_DIR/bin/python")"; then
    added="$(grep -c '^\(installed\|updated\) ' <<<"$skills_out" || true)"
    current="$(grep -c '^current ' <<<"$skills_out" || true)"
    ok "skills：新裝或更新 ${added} 個，已是最新 ${current} 個"
    while IFS= read -r line; do
      case "$line" in kept\ *|removed\ *) echo "    ${line}" ;; esac
    done <<<"$skills_out"
  else
    warn "skills 安裝失敗，其他部分照常；之後可再執行 ./install.sh"
  fi
fi

# 10. verify ----------------------------------------------------------------------
say "驗證"
# shellcheck disable=SC1090
. "$ATRIUM_ENV"
# shellcheck disable=SC2086 # MODEL_VARS is a list of names
mixed_env=0; if any_model "$QUALIFIED" $MODEL_VARS; then mixed_env=1; fi
if [ -n "${PI_ATRIUM_PROVIDER:-}" ]; then
  models="$("$PI" --list-models "$PI_ATRIUM_PROVIDER" 2>/dev/null || true)"
  for var in $MODEL_VARS; do
    val="${!var:-}"
    [ -z "$val" ] && continue
    if grep -qiF "$val" <<<"$models"; then ok "$var=$val"
    else warn "$var=$val 沒出現在 pi --list-models ${PI_ATRIUM_PROVIDER}，請確認模型 ID、登入狀態和存取權限"; fi
  done
elif [ "$mixed_env" = 1 ]; then
  # mixed: each model's provider comes from its prefix. auth check --no-refresh only looks for a login pi
  # has stored (or the provider's environment variables): no network, no model call, and an expired OAuth
  # token still counts as ready (pi refreshes it when an agent starts; /login again if that fails).
  for var in $MODEL_VARS; do
    val="${!var:-}"
    [ -z "$val" ] && continue
    if ! qualified "$val"; then
      warn "$var=$val 沒有 provider/ 前綴：PI_ATRIUM_PROVIDER 是空的，pi 會用自己的預設 provider 找這個模型"
      continue
    fi
    p="${val%%/*}"
    st="$("$PI" auth check --model "$val" --json --no-refresh 2>/dev/null || true)"
    if grep -Eq '"status"[[:space:]]*:[[:space:]]*"ready"' <<<"$st"; then
      ok "$var=${val}（${p} 已登入）"
    elif grep -Eq '"status"[[:space:]]*:[[:space:]]*"invalid"' <<<"$st"; then
      warn "$var=${val}：pi 認不出 provider ${p}，或讀不出它的登入資料。請確認 provider 名稱（pi --list-models ${p}），必要時重新 /login ${p}"
    else
      warn "$var=${val}：${p} 還沒登入。執行 pi 後輸入 /login ${p}，或在終端機執行 pi auth login ${p}"
    fi
  done
else
  ok "模型：用 pi 自己的預設（在 pi 裡用 /login、/model 設定）"
fi
if command -v hc >/dev/null; then ok "hc $(hc --version 2>/dev/null | head -n1)"; else warn "沒有 hc，總管和負責人無法派工"; fi

# The single most effective safeguard: the agents' AWS identity can only call Bedrock.
# (also when the provider is empty and a model is amazon-bedrock/...: pi then uses Bedrock for it)
bedrock=0
if [ "${PI_ATRIUM_PROVIDER:-}" = "amazon-bedrock" ]; then bedrock=1; fi
# shellcheck disable=SC2086 # MODEL_VARS is a list of names
if [ -z "${PI_ATRIUM_PROVIDER:-}" ] && any_model '^amazon-bedrock/.' $MODEL_VARS; then bedrock=1; fi
if [ "$bedrock" = 1 ] && command -v aws >/dev/null; then
  who="$(aws sts get-caller-identity --query Arn --output text 2>/dev/null || true)"
  if [ -n "$who" ]; then
    ok "agent 使用的 AWS 身分：$who"
    case "$who" in
      *:root) warn "這是 root 帳號！請改用只有 Bedrock 權限的 profile（見 README 安全性一節）" ;;
      *) echo "    請確認這個身分只有 bedrock:InvokeModel* 權限（見 README 安全性一節）" ;;
    esac
  else
    warn "取不到 AWS 身分。SSO 的話先執行 aws sso login --profile ${AWS_PROFILE:-default}"
  fi
fi

IFS=: read -r first_root _ <<<"${PI_ATRIUM_PROJECTS_ROOT:-$HOME/projects}"
if [ -d "$first_root" ]; then
  n=$(find "$first_root" -mindepth 2 -maxdepth 2 -name .git -type d 2>/dev/null | wc -l | tr -d ' ')
  ok "專案根目錄 ${first_root}：找到 $n 個 git repo"
else
  warn "專案根目錄 $first_root 不存在"
fi

cat <<DONE

完成。開始使用：
  1. 在 Herdr App 開一個分頁執行 pi-dispatcher（總管）
     （或在終端機：hc run --name dispatcher pi-dispatcher，再用 hc attach dispatcher 接上）
  2. 直接跟總管說需求。專案的事交給該專案的負責人（owner-<專案>）；
     不屬於任何專案的事（查資料、整理檔案、腳本、維運）由助理在 ${TASKS_DIR}/ 裡直接做；
     全域設定與 skills 由管理員處理，每個變更都要你核准
  3. 負責人每次切換階段、卡住或需要你決定時，都會經由總管回報
  4. staging 驗證沒問題時告訴總管，它會請你確認，之後才會開 prod PR
  5. /status 先看等你處理的事；/metrics 每週看一次三個訊號；/impossible 看 agent 還做不到的事

設定檔：$ATRIUM_ENV
DONE
