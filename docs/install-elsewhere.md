# 在另一台機器使用 pi-atrium

這份文件說明怎麼在一台全新的機器上，從零開始把 pi-atrium 裝好、設定好、確認可以用，以及怎麼移除。步驟都由 [`scripts/verify-fresh-install.sh`](../scripts/verify-fresh-install.sh) 在暫存的 HOME 裡實際跑過，`npm run test:slow` 每次都會跑（見最後的〈自動驗證〉）。

## 1. 前置需求

| 工具 | 必要嗎 | 用途 | 怎麼取得 |
| --- | --- | --- | --- |
| Node.js 22.19 以上 | 必要 | 執行 pi、pi-atrium 的擴充和 `pi-atrium` 指令。install.sh 會檢查版本，太舊就停下來。atrium 的下限也是 22.19 | [nodejs.org](https://nodejs.org/)、Homebrew（`brew install node`）、asdf、nvm 都可以 |
| npm | 必要 | 隨 Node 一起裝。用 repo 本地的 pi 時要 `npm ci`；你同意全域安裝 pi 時，install.sh 用它 `npm install -g` | 隨 Node |
| git | 必要 | 取得 repo；install.sh 一開始就檢查 git，沒有就停下來；需求的 worktree 和分支也靠它 | macOS：`xcode-select --install` 或 `brew install git`；Linux：套件管理員 |
| pi（`@earendil-works/pi-coding-agent`） | 跑 agent 時必要 | 總管、負責人、worker 都是 pi。只用 `pi-atrium` 讀狀態時不需要 | 建議用 repo 本地的（`npm ci`），見下面〈pi 從哪裡來〉。install.sh 不會擅自全域安裝 |
| herdr-core（`hc`） | 派工時必要 | 總管啟動負責人、負責人派 worker 都用 `hc` | install.sh 會先問你，再用官方腳本 `curl -fsSL https://releases.herdr.dev/core/install.sh \| sh` 裝到 `~/.local/bin`。加 `--skip-herdr` 就不裝 |
| Herdr App | 可選 | 圖形介面，看所有 agent 的狀態 | `./install.sh --with-app` |
| GitHub CLI（`gh`） | GitHub 專案開 PR 時必要 | `open_pr` 用它開 PR | `brew install gh`，再 `gh auth login`。沒有的話，install.sh 只會警告 |
| GitLab CLI（`glab`） | 只有 GitLab 專案需要 | 開 MR | `brew install glab`，再 `glab auth login` |
| rsync | 可選 | 複製程式到 `~/.pi/atrium`；沒有就改用 tar | 系統內建 |
| AWS CLI | 只有用 Amazon Bedrock 時需要 | 確認 profile、SSO 登入 | `brew install awscli` |

模型的登入（Claude 訂閱、API key、AWS profile）不在 pi-atrium 裡，要在新機器上自己做，見〈第一次啟動〉。

### 沒有 pi 時能做什麼

只要有 Node，`pi-atrium` 引擎介面就能用：`engine info`、`status`、`board`、`req get`、`events` 都只讀檔案，不需要 pi。這時 `engine info` 的 `pi.version` 是 `null`。

啟動任何角色（`pi-dispatcher` 等）、確認視窗和派工都需要 pi。

### pi 從哪裡來

install.sh 依序找：

1. `PI_ATRIUM_PI_BIN` 指定的 pi；
2. PATH 上的 `pi`；
3. 這個 clone 的 `node_modules/.bin/pi`（先在 clone 裡執行 `npm ci`）。

用的不是 PATH 上的 pi 時（第 1、3 種），install.sh 會把它寫進 atrium.env 的 `PI_ATRIUM_PI_BIN`，啟動指令和 `pi-atrium engine info` 也會用同一個 pi。所以不必改 PATH，但 clone 要留著。

三個都找不到時：

| 怎麼執行 | 結果 |
| --- | --- |
| `./install.sh`（互動式） | 先問「要全域安裝 pi 嗎？」。回答 y 才 `npm install -g @earendil-works/pi-coding-agent`；回答 n 就停下來，列出其他做法 |
| `./install.sh --yes` | **不全域安裝**，停下來列出三種做法：`npm ci`、`PI_ATRIUM_PI_BIN=<pi 的路徑>`、`--global-pi` |
| `./install.sh --yes --global-pi` | 明確要求，才全域安裝 |

最簡單、不動全域的做法：

```sh
cd ~/src/pi-atrium
npm ci           # pi 裝在 node_modules/（需要網路）
./install.sh     # 找到 node_modules/.bin/pi，寫進 atrium.env
```

**版本**：install.sh 會比對 pi 的版本和 `package.json` 要求的版本（目前是 `^1.8.0`）。比較舊時（例如機器上原本就有全域的 1.5.2），會警告，並印出改用 repo 本地 pi 的指令：

```sh
cd ~/src/pi-atrium && npm ci
PI_ATRIUM_PI_BIN=$PWD/node_modules/.bin/pi ./install.sh   # 啟動指令也會用它
```

或更新全域的 pi：`npm install -g @earendil-works/pi-coding-agent`。

## 2. 取得 repo

```sh
git clone <pi-atrium 的 git 網址> ~/src/pi-atrium
cd ~/src/pi-atrium
```

repo 是私有的話，新機器要先能存取它，否則 `git clone` 會要求帳號密碼，或回 `Repository not found`、`Permission denied (publickey)`：

- 用 SSH 網址（`git@github.com:…`）：在新機器產生 SSH key（`ssh-keygen -t ed25519`），把公鑰加到 GitHub 帳號（或 repo 的 deploy key），再用 `ssh -T git@github.com` 確認；
- 用 HTTPS 網址：先 `gh auth login`，它會順便設定 git 的登入（或用 `gh repo clone <owner>/<repo> ~/src/pi-atrium`）。

之後的 `git pull` 也用同一組權限。

放在哪裡都可以：install.sh 會把程式複製到 `~/.pi/atrium/`，之後執行的是那一份。要更新時，在這裡 `git pull` 再重跑 `./install.sh`。

`npm ci` 只在兩種情況需要：要跑測試或型別檢查（`npm test`、`npm run typecheck`），或想用 repo 裡的 pi（見〈pi 從哪裡來〉）。除了 pi，執行 pi-atrium 本身不需要 `node_modules`。

## 3. 安裝

```sh
./install.sh              # 互動式：問模型來源、各角色的模型、專案根目錄，以及要不要裝 herdr
./install.sh --skip-herdr # 不裝 herdr（之後可以再跑一次）
./install.sh --yes        # 不問問題，從環境變數讀（見 install.sh 開頭的說明）；沒有 pi 時不全域安裝
./install.sh --global-pi  # 沒有 pi 時直接全域安裝，不先問（可以跟 --yes 一起用）
```

重複執行沒關係：會更新程式，保留 atrium.env、看板和記憶。

install.sh 會寫到這些地方（都在你的 HOME 底下；設了 `PI_ATRIUM_DATA` 時，資料改放在那裡，見第 4 節）：

| 位置 | 內容 |
| --- | --- |
| `~/.pi/atrium/` | pi-atrium 本體（註冊為 pi package），加上 `COMMIT`（從 git checkout 安裝時才有） |
| `~/.local/bin/` | `pi-dispatcher`、`pi-owner`、`pi-worker`、`pi-reviewer`、`pi-verifier`、`pi-researcher`、`pi-assistant`、`pi-admin`、`pi-atrium` 的連結 |
| `~/.pi/atrium.env` | 模型來源和模型（權限 600）；用的不是 PATH 上的 pi 時，加上 `PI_ATRIUM_PI_BIN` |
| `~/.pi/atrium.json` | 背壓、資料夾、herdr layout。只在第一次建立，之後不會覆蓋 |
| `~/.pi/atrium-credentials.env` | Bitbucket 的 token 欄位（權限 600，預設是空的） |
| `~/.pi/agent/` | pi 自己的設定：註冊 package、`AGENTS.md`（已存在就不覆蓋）、關掉 `/share` 自動上傳 |
| `~/.pi/memory`、`ledger`、`board`、`atrium-state`，`~/pi-tasks` | 空的資料夾 |
| `~/.config/herdr-core/templates/` | herdr templates（有 hc，或這個資料夾已經存在時才寫） |

`~/.local/bin` 不在 PATH 裡時，install.sh 會提醒你加到 `~/.zprofile`（macOS）或 `~/.profile`。install.sh 自己不會改 shell 設定檔。

## 4. 設定

### atrium.env

install.sh 會寫好 `~/.pi/atrium.env`，之後可以直接編輯，改完要重開 agent 才會生效：

```sh
export PI_ATRIUM_PROVIDER=''          # 空的：用 pi 自己的預設（/login、/model），或混用（見下面）
export PI_ATRIUM_PROJECTS_ROOT='/Users/you/projects'   # 底下每個 git repo 就是一個專案，可以用 : 分隔多個
export PI_OWNER_MODEL=''              # 各角色的模型，空的就用 pi 的預設
export PI_DISPATCHER_MODEL=''
export PI_WORKER_MODEL=''
export PI_FAST_MODEL=''
export PI_REVIEW_MODEL=''
export PI_ASSISTANT_MODEL=''
export PI_ADMIN_MODEL=''
export PI_ATRIUM_ADMIN_ZONES=''       # 管理員可以改的額外資料夾
export PI_ATRIUM_MAX_AWAITING=''      # 等你驗證的 PR 上限，空的就是不設上限
# 用 Amazon Bedrock 時還有 AWS_PROFILE、AWS_REGION
# pi 不是 PATH 上那個時，還有 PI_ATRIUM_PI_BIN（見〈pi 從哪裡來〉）
```

atrium.env 不存任何金鑰。登入在 pi 裡做（`/login`），或用 provider 的 API key 環境變數。

寫進 atrium.env 的每個值（provider、各角色的模型、AWS profile 和 region、專案根目錄、`PI_ATRIUM_ADMIN_ZONES` 等）都不能有單引號、換行或其他控制字元，否則 atrium.env 會被寫壞，甚至夾帶指令。單一 provider 和 `mixed` 都一樣：`--yes` 會指出是哪個變數並以非 0 結束，不寫 atrium.env；互動模式會重問。

注意：`./install.sh --reconfigure` 會重新問一次，然後用新內容**整份覆蓋** atrium.env，你手改的設定都會不見。只是重跑 `./install.sh`（不加 `--reconfigure`）會沿用既有的 atrium.env。

### 混用多個 provider

不同角色可以用不同 provider，例如負責人用 Claude 訂閱、總管用 OpenAI、worker 用 Bedrock。install.sh 問 provider 時回答 `mixed`，或者：

```sh
PI_ATRIUM_PROVIDER=mixed \
PI_OWNER_MODEL=anthropic/claude-opus-4-6 PI_DISPATCHER_MODEL=openai/gpt-5.4 \
PI_WORKER_MODEL=amazon-bedrock/us.anthropic.claude-sonnet-4-5-20250929-v1:0 \
AWS_PROFILE=bedrock-only AWS_REGION=us-east-1 \
./install.sh --yes
```

- 每個角色的模型都要寫成 `provider/model`，斜線前後都不能空。沒設定的角色照平常的順序沿用別的角色（總管、Reviewer、管理員沿用負責人，Fast worker、助理沿用 worker）。
- 格式不對時，互動模式會重問；`--yes` 會指出是哪個變數，並以非 0 結束，不寫 atrium.env。
- `--yes` 時，不設 `PI_ATRIUM_PROVIDER`，但模型帶 `provider/` 前綴，也算混用。
- 寫出來的 atrium.env 裡，`PI_ATRIUM_PROVIDER` 是空的，各角色的模型字串照你給的原樣：

  ```sh
  # Mixed providers: the provider stays empty and each model is provider/model.
  export AWS_PROFILE='bedrock-only'      # 有 amazon-bedrock/ 模型時才有這兩行
  export AWS_REGION='us-east-1'
  export PI_ATRIUM_PROVIDER=''           # 一定要空的：有值時，啟動腳本會對所有角色加 --provider，就混不了
  export PI_OWNER_MODEL='anthropic/claude-opus-4-6'
  export PI_DISPATCHER_MODEL='openai/gpt-5.4'
  export PI_WORKER_MODEL='amazon-bedrock/us.anthropic.claude-sonnet-4-5-20250929-v1:0'
  export PI_FAST_MODEL='amazon-bedrock/us.anthropic.claude-sonnet-4-5-20250929-v1:0'
  export PI_REVIEW_MODEL='anthropic/claude-opus-4-6'
  export PI_ASSISTANT_MODEL='amazon-bedrock/us.anthropic.claude-sonnet-4-5-20250929-v1:0'
  export PI_ADMIN_MODEL='anthropic/claude-opus-4-6'
  ```

- 啟動腳本把模型原樣用 `--model` 交給 pi，不帶 `--provider`，pi 依前綴選 provider。
- 模型 ID 以 `pi --list-models <provider>` 列出的為準，上面只是格式範例。
- 用到的每個 provider 都要各登入一次：在 pi 裡輸入 `/login <provider>`，或在終端機執行 `pi auth login <provider>`。install.sh 會列出要登入哪些。
- 登入資料都存在同一份 `~/.pi/agent/auth.json`，一個 provider 一筆，登入一個不會蓋掉其他的。這份是整台機器共用的，**不是每個 office 各一份**：`PI_ATRIUM_DATA`、`PI_ATRIUM_ENV` 都不會搬動它。
  - pi 的規則：auth.json 已經存了某個 provider，就不會再看那個 provider 的 API key 環境變數。
- 只有某個模型以 `amazon-bedrock/` 開頭時，才會問 AWS profile 和 region、寫進 atrium.env，並檢查 agent 的 AWS 身分。
- 驗證那一步，會對每個角色的模型跑 `pi auth check --model <模型> --json --no-refresh`。它只檢查本機有沒有這個 provider 的登入資料（`~/.pi/agent/auth.json`，或 provider 的 API key 環境變數），不連線、不呼叫模型，也不刷新 OAuth token。OAuth token 過期時仍然回報 `ready`：這一步不看有沒有過期，pi 實際用到時才會自己刷新，刷新失敗再重新 `/login <provider>`。回報 `not_ready` 的會警告「還沒登入」並提示 `/login <provider>`；回報 `invalid`（例如 pi 認不出 provider 名稱）的會警告認不出這個 provider。
- 自己手改 atrium.env 也可以。不過改完不要再跑 `--reconfigure`，否則會被整份覆蓋。

找不到設定檔時：

| 情況 | 結果 |
| --- | --- |
| 有設定 `PI_ATRIUM_ENV`，但那個檔案不存在 | 啟動腳本和 `pi-atrium` 都印出 `{"protocol":1,"error":{"kind":"config_missing",…}}`，exit 6。不會改用 `~/.pi/atrium.env` |
| 沒設定 `PI_ATRIUM_ENV`，`~/.pi/atrium.env` 也不存在 | 啟動腳本印出「找不到…請先執行 install.sh」，exit 1；`pi-atrium` 照常執行（它只讀狀態） |

### PI_ATRIUM_DATA

一台機器上有好幾份資料（例如 atrium 的每個 office 各一份）時，設定 `PI_ATRIUM_DATA=<資料夾>`。看板、紀錄、事件、記憶、無專案任務、`impossible.json`、`atrium.json` 和 pi 的對話紀錄，都會改放在那個資料夾底下，不會寫進 `~/.pi`。完整對照見 [engine-protocol.md](engine-protocol.md) 的〈資料位置〉。

引擎模式（`PI_ATRIUM_ENGINE=1`）的 pi 一定在 macOS 的 `sandbox-exec` 裡執行：Linux、容器裡或沒有 `/usr/bin/sandbox-exec` 的機器，啟動腳本會回 `sandbox_unavailable`（exit 10）而不啟動 pi。`pi-atrium` 的唯讀子指令不受影響。見 [engine-protocol.md](engine-protocol.md) 的〈引擎模式的沙箱〉。

install.sh 和 `uninstall.sh --purge` 用同樣的規則決定位置（跟 `extensions/lib/config.ts` 的 `dataPath` 一致）：個別的環境變數優先，其次是 `PI_ATRIUM_DATA` 底下，最後才是 `~/.pi`。

| 資料 | 個別的環境變數 | 有 `PI_ATRIUM_DATA` | 都沒有 |
| --- | --- | --- | --- |
| 記憶 | `PI_ATRIUM_MEMORY` | `<資料夾>/memory` | `~/.pi/memory` |
| 紀錄 | `PI_ATRIUM_LEDGER` | `<資料夾>/ledger` | `~/.pi/ledger` |
| 看板 | `PI_ATRIUM_BOARD` | `<資料夾>/board` | `~/.pi/board` |
| 狀態和核准紀錄 | `PI_ATRIUM_STATE` | `<資料夾>/atrium-state` | `~/.pi/atrium-state` |
| 無專案任務 | `PI_ATRIUM_TASKS_ROOT` | `<資料夾>/tasks` | `~/pi-tasks` |
| 設定檔 | `PI_ATRIUM_CONFIG` | `<資料夾>/atrium.json` | `~/.pi/atrium.json` |

```sh
PI_ATRIUM_DATA=~/offices/acme PI_ATRIUM_ENV=~/offices/acme/atrium.env ./install.sh
```

- 設了 `PI_ATRIUM_DATA`，install.sh 不會在 `~/.pi` 建 `memory`、`ledger`、`board`、`atrium-state`、`atrium.json`，也不會建 `~/pi-tasks`。
- atrium.env 不跟著 `PI_ATRIUM_DATA` 走（啟動指令預設讀 `~/.pi/atrium.env`）。每個 office 要用自己的 atrium.env 時，另外設 `PI_ATRIUM_ENV`，像上面那樣。
- pi 本身的設定（`~/.pi/agent/`）和程式（`~/.pi/atrium/`）每台機器只有一份，不跟著 `PI_ATRIUM_DATA` 走。
- 沒設 `PI_ATRIUM_DATA` 時，一切跟以前一樣。

## 5. 第一次啟動

1. 開一個新的終端機，確認 `~/.local/bin` 在 PATH 上：`command -v pi-dispatcher`。
2. 建立專案根目錄，把要交給 pi-atrium 的 git repo 放進去。install.sh 不會建立它，不存在時只會警告「專案根目錄 … 不存在」：

   ```sh
   mkdir -p ~/projects                                   # 或你在 install.sh 回答的路徑（atrium.env 的 PI_ATRIUM_PROJECTS_ROOT）
   git clone <專案的 git 網址> ~/projects/<專案名稱>        # 根目錄底下每個 git repo 就是一個專案
   ```

   再跑一次 `./install.sh`，最後會顯示「專案根目錄 …：找到 N 個 git repo」。
3. 模型來源選 skip 的話，先執行一次 `pi`，用 `/login` 登入、`/model` 選模型，然後離開。用 Bedrock 的話，確認 `aws sts get-caller-identity --profile <profile>` 可以用（SSO 要先 `aws sso login`）。
4. GitHub 專案：執行 `gh auth login`。
5. 啟動總管：在 Herdr App 開一個分頁執行 `pi-dispatcher`，或在終端機執行 `hc run --name dispatcher pi-dispatcher`，再用 `hc attach dispatcher` 接上。直接在終端機執行 `pi-dispatcher`（不在 herdr 裡）會拒絕啟動；只想唯讀看看板時用 `PI_ATRIUM_ALLOW_NO_HERDR=1 pi-dispatcher`。
6. 跟總管說一個小需求，確認它能找到專案、交給負責人。

## 6. 確認裝好了

```sh
pi-atrium engine info
```

exit 0，輸出一行 JSON，其中 `"protocol":1`、`"engine":"pi-atrium"`。`commit` 是你安裝的 commit，`pi.version` 是啟動指令會跑的那個 pi 的版本：atrium.env 有 `PI_ATRIUM_PI_BIN` 就是它，否則是 PATH 上的 pi（都沒有時是 `null`）。

```sh
pi list                     # 列出 ~/.pi/atrium：已註冊為 pi package（用 repo 本地的 pi 時，改成 node_modules/.bin/pi list）
pi-atrium status            # exit 0；新裝好時沒有需求，也沒有等你處理的事
PI_ATRIUM_ENV=/no/such/file pi-atrium engine info; echo $?   # 6，錯誤是 config_missing
```

## 7. 移除

```sh
~/.pi/atrium/uninstall.sh          # 移除本體、啟動指令和 herdr templates；保留記憶、看板、紀錄和設定
~/.pi/atrium/uninstall.sh --purge  # 連記憶、看板、紀錄、核准紀錄、atrium.env、atrium.json、atrium-credentials.env 一起刪
```

設了 `PI_ATRIUM_DATA` 時，`--purge` 只刪這次安裝的資料：`PI_ATRIUM_DATA` 底下的 `memory`、`ledger`、`board`、`atrium-state`、`atrium.json`（個別的環境變數指定的位置優先），以及你用 `PI_ATRIUM_ENV`、`PI_ATRIUM_CREDENTIALS` 指定的檔案。`~/.pi` 底下的資料、`PI_ATRIUM_DATA` 裡的其他東西（例如 `sessions/`）都不會動。安裝時設了哪些環境變數，移除時就要設一樣的：

```sh
PI_ATRIUM_DATA=~/offices/acme PI_ATRIUM_ENV=~/offices/acme/atrium.env ./uninstall.sh --purge
```

uninstall.sh 會用 pi 取消 pi package 的註冊（`pi remove`），找 pi 的順序跟 install.sh 一樣：`PI_ATRIUM_PI_BIN`（環境變數，或 install.sh 寫在 atrium.env 的那一行）、PATH 上的 `pi`、clone 的 `node_modules/.bin/pi`。所以用 repo 本地的 pi 安裝時，`~/.pi/agent/settings.json` 也會清乾淨，不會留下指向已刪除資料夾的項目。都找不到 pi 時，會提醒你之後自己執行 `pi remove`。

一般的 `uninstall.sh` 會連 `~/.pi/atrium/` 一起刪掉，所以之後想再加 `--purge` 時，`~/.pi/atrium/uninstall.sh` 已經不在了。這時改用 clone 裡的那一份，效果一樣：

```sh
cd ~/src/pi-atrium && ./uninstall.sh --purge
```

uninstall.sh 不會移除這些，要的話自己處理：

- pi 本身：`npm uninstall -g @earendil-works/pi-coding-agent`（如果是 install.sh 全域裝的），以及 `~/.pi/agent/`（pi 自己的設定和對話紀錄）。
- herdr-core 和 Herdr App。
- 無專案任務的資料夾（`~/pi-tasks/` 或 `<PI_ATRIUM_DATA>/tasks`），以及 `PI_ATRIUM_DATA` 資料夾本身和裡面其他的東西（例如對話紀錄 `sessions/`）。
- 你加到 shell 設定檔的 PATH。
- 原始碼的 clone（例如 `~/src/pi-atrium`）。

## 8. 自動驗證

```sh
scripts/verify-fresh-install.sh                  # 在這台機器
scripts/verify-fresh-install.sh --docker IMAGE   # 再到容器裡跑一次（映像要有 node 22.19 以上和 bash；不連網路）
```

它會：

1. 用 `mktemp` 建一個暫存資料夾，用 `git clone` 取得這個 repo 的 HEAD。這個 checkout 有還沒 commit 的變更時，也會套上去（`git diff` 和沒被忽略的新檔案），所以測的是你現在的程式。
2. 把 HOME、`PI_ATRIUM_DATA`、`TMPDIR`、XDG 資料夾和 npm cache 都指到暫存資料夾，在乾淨的環境變數下照第 3 節執行 `install.sh --yes --skip-herdr`（模型用 pi 的預設）。
3. 檢查這些事：
   - 安裝的檔案；atrium.env 的權限是 600；`pi list` 有列出；`COMMIT` 是 HEAD。
   - 有 `PI_ATRIUM_DATA` 時，資料只建在它底下，暫存 HOME 的 `~/.pi` 沒有 `memory`、`ledger`、`board`、`atrium-state`、`atrium.json`，也沒有 `~/pi-tasks`。另外在一個沒有 `PI_ATRIUM_DATA` 的 HOME 再裝一次，確認一切照舊在 `~/.pi`。
   - `engine info` 在有 pi 和沒有 pi 時都是 exit 0、protocol 1；沒有 pi 時，`pi.version` 是 `null`。
   - `status` 是 exit 0。
   - `PI_ATRIUM_ENV` 指到不存在的檔案時，`pi-atrium` 和 `pi-dispatcher` 都是 exit 6（`config_missing`）。
   - `uninstall.sh` 會移除本體，並保留 atrium.env 和資料。clone 裡的 `uninstall.sh --purge` 有 `PI_ATRIUM_DATA` 時只刪它底下的資料（`~/.pi` 和 `sessions/` 都留著），沒有時跟以前一樣刪 `~/.pi` 的資料和 atrium.env。
   - PATH 上沒有 pi 時：
     - `--yes` 不全域安裝。npm 的全域 prefix 指到暫存資料夾、而且離線，安裝後那裡是空的；
     - 有 `PI_ATRIUM_PI_BIN` 就用它安裝，並寫進 atrium.env；
     - `--global-pi` 才呼叫 `npm install -g`（用一個記錄呼叫的假 npm）；
     - 互動模式先問：回答 n 不安裝，回答 y 才安裝。答案由 `PI_ATRIUM_TTY` 指定的檔案提供，代替終端機。
   - PATH 上沒有 pi 時的 uninstall：用 `PI_ATRIUM_PI_BIN` 安裝的，從 atrium.env 找到 pi；用 clone 的 `node_modules/.bin/pi` 安裝的，clone 裡的 uninstall.sh 會用它。兩種都確認 `~/.pi/agent/settings.json` 不再有指向 atrium 的項目。
   - 舊版的 pi（一個回報 1.5.2 的假 pi）會印出警告，以及改用 repo 本地 pi 的指令；版本夠新時不會警告。
   - 混用 provider（用一個記錄呼叫的假 pi，只對 `anthropic/` 回 ready，以及一個假的 aws）：
     - `--yes` 寫出的 atrium.env：`PI_ATRIUM_PROVIDER` 是空的，模型字串照原樣；
     - 有模型缺 `provider/` 前綴，或斜線後是空的：非 0 結束並指出變數；互動模式會重問；
     - 只有 `amazon-bedrock/` 模型時才寫 AWS 設定、才呼叫 `aws sts get-caller-identity`；
     - 驗證那一步對七個模型各跑一次 `pi auth check --model <m> --json --no-refresh`（每一次都帶 `--no-refresh`），不是 ready 的提示 `/login <provider>`，回 invalid 時說認不出 provider；
     - 值有單引號、換行或 tab 時（模型、provider、`AWS_PROFILE`、`PI_ATRIUM_ADMIN_ZONES`、補寫的專案根目錄；mixed 和單一 provider 都測）：非 0、指出變數、不寫壞 atrium.env、值裡夾帶的 `touch` 沒有執行，互動模式重問；`$( )` 和反引號照原樣保存；
     - 七個啟動腳本都只帶 `--model`，不帶 `--provider`（`pi-dispatcher` 帶 `HC_TERMINAL_ID=t1`，像在 herdr 裡一樣）；
     - 沒有 `HC_TERMINAL_ID` 時 `pi-dispatcher` exit 1 拒絕啟動、說明要在 Herdr App 執行，沒有呼叫 pi；
     - 單一 provider（anthropic、amazon-bedrock）和 skip 寫出的 atrium.env，跟加入混用之前逐字相同。
4. 確認沒有寫到暫存資料夾以外的地方，用兩種方法：
   - 每個 node 行程都載入一個記錄寫入的 guard，寫到暫存資料夾以外的任何地方都算失敗；
   - 執行前後比對你自己的 `~/.pi`、`~/.local/bin`、`~/.config/herdr-core`、`~/pi-tasks`，只比對路徑、大小、修改時間和權限，不讀內容。
5. 刪掉暫存資料夾，並確認它已經不在。

它不會下載任何東西，也不會全域安裝 pi：用的是這個 checkout 的 `node_modules/.bin/pi`（要先 `npm ci`）。herdr 一律略過。真的從網路全域安裝 pi 的那一步沒有實際跑過，只確認了 install.sh 什麼時候會呼叫 `npm install -g`。

**沒有驗證到的事**（需要模型、herdr 或 PR 平台，要在新機器上自己確認，見第 5 節）：

- 角色真的能啟動和對話；
- `hc` 派工；
- 開 PR。

**容器**：容器裡沒有 git 時，install.sh 會在一開始就停下來，所以腳本會略過安裝，直接用 clone 的 `bin/` 檢查 `engine info`、`status` 和 exit 6。這樣至少確認了引擎介面在 Linux 和另一個 Node 版本上可以跑。要在容器裡跑完整的安裝，映像要有 git。

## 9. provenflow 拆成獨立 repo 之後要多做的事（預留）

目前 provenflow 在這個 repo 的 `packages/provenflow/`，clone 一次就有，install.sh 也會一起複製，所以上面的步驟都不用為它多做什麼。拆成獨立 repo 之後，這一節要補上：

- **怎麼取得 provenflow**：要決定是另外 `git clone`、用 git submodule、從 npm 安裝，還是由 pi-atrium vendor 一份固定的版本（atrium 預計 vendor）。決定之後寫出確切的指令。
- **版本對應**：要寫出這版 pi-atrium 需要哪一版 provenflow。另外，`pi-atrium engine info` 最好也回報 provenflow 的版本或 commit，這樣出問題時查得到裝的是哪一版。
- **install.sh**：確認 provenflow 有一起被複製或安裝到 `~/.pi/atrium`。殼現在用相對路徑 `../../packages/provenflow/src/` import 它，這條路徑要跟著改。
- **驗證腳本**：`verify-fresh-install.sh` 要跟著從新的來源取得 provenflow，並檢查版本對得上。
- **離線安裝**：如果改成從 npm 安裝，乾淨的機器就需要網路或本地的 registry 鏡像，這一點要寫進前置需求。

## 已知問題

這些是實際驗證時發現的，還沒修：

- 只要安裝就需要 git，即使只是複製程式也一樣：install.sh 一開始就檢查 git。
- 根目錄 README 把 `gh` 列為需求，但 install.sh 沒有 gh 時只會警告。只有 GitHub 專案開 PR 時才真的需要 gh。
