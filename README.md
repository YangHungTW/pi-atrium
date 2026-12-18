# pi-atrium

用 pi + herdr 同時管理多個專案。模型可以用 pi 支援的任何來源（Amazon Bedrock、Anthropic、OpenAI、OpenRouter…），也可以不設定，直接用 pi 自己的預設。

- **你只跟總管對話**。agent 停在權限確認時，總管會直接告訴你是誰、在哪個終端、要執行什麼指令，你不用自己去找；在總管輸入 `/asks` 就能逐筆同意或拒絕，不用走到那個終端（見〈確認閘會攔什麼〉）。總管會判斷需求屬於哪個專案，交給該專案的負責人；不屬於任何專案的事（查資料、整理檔案、一次性腳本、維運）交給助理直接做。總管自己只讀、只分派：它沒有 bash、edit、write，改不了檔案、也不執行指令。
- **每個專案有一個負責人**，常駐在 herdr 裡，從規劃一路盯到 prod PR。每個需求都有自己的分支、worktree 和一個 worker。
- **先寫合約再寫程式**：每個需求都有目標、護欄、完成定義和檢查指令。worker 只拿到合約，做法自己決定。
- **PR 帶著證據**：專案閘門加上需求自己的檢查都過了才能開 PR，結果記在看板和 PR 內文裡。
- **PR 依環境分階段**：預設先開 staging PR，你確認 staging 驗證通過後，才開 prod PR。PR 有大小上限。每個專案可以用 `flow` 自訂關卡順序。
- **驗證是瓶頸，所以隨時告訴你有幾個在等**：每開一個 PR、每次 `/status`、總管每次啟動，都會告訴你目前有幾個 PR 等你驗證。要的話可以設上限，超過就不再開新的。
- **實驗要能殺掉**：不確定的點子用實驗的方式做，附指標、殺掉日期和影響範圍，到期由你決定留或殺。
- 負責人每次切換階段、卡住或需要你決定時，都會經由總管回報。所有需求都在跨專案看板上。
- **全域設定與 skills 由管理員處理**，它做的每一件事都要你核准。
- 危險操作、開 prod PR、進 prod 前的驗證、記憶寫入，一律由你核准。計畫核准後，閘門和檢查指令就算一起核准，staging PR 自動開，其他關卡你跟總管說一次就算數（都可以關掉，見〈確認次數〉）。

```
你 ⇄ 總管（pi-dispatcher）
        ├─ owner-shop（pi-owner）─ 需求 A：req/A worktree ─ worker、reviewer
        │                         └ 需求 B：req/B worktree ─ worker、reviewer
        ├─ owner-blog（pi-owner）─ 需求 C …
        ├─ 助理（pi-assistant）── 無專案任務：~/pi-tasks/<id>/
        └─ 管理員（pi-admin）──── 全域設定與 skills，每個動作都要你核准
```

## 設計理念

建造已經很便宜，瓶頸轉移到三件事：**驗證做對了沒、決定要不要上線、決定要不要殺掉**。pi-atrium 的設計都是為了讓這三件事又快又清楚，而不只是把舊流程跑快一點。

| 原則 | 在 pi-atrium 裡怎麼做 |
| --- | --- |
| 給目標、護欄、完成定義和檢查方式，不要預先寫好步驟 | 負責人用 `req_define` 寫合約，worker 只拿到合約，做法自己決定 |
| 垃圾也會規模化；真正的速度是你能負責上線的數量 | 每個需求都要有可檢查的完成定義；檢查指令跟計畫一起經你核准才會執行；PR 附上證據 |
| 驗證是瓶頸 | 開 PR、`/status`、總管啟動時都會提醒目前有幾個 PR 等你驗證；預設不擋，要的話可以設上限（`atrium.json` 的 `backpressure.maxAwaiting`），超過就不再開新 PR；總管每次都先列出等你處理的事 |
| 把估計除以 30，問「明天要上線需要什麼」 | 合約要寫「真正的約束 / 假設的約束 / 缺少的驗證」；真正的約束（安全審查、客戶簽核）在計畫確認時就請你開始處理 |
| 先定指標、殺掉日期和影響範圍，並慶祝殺掉 | 實驗型需求必須有 metric、killBy、scope；過期會一直列在最上面；`req_kill` 由你決定 |
| 追蹤三個訊號 | `/metrics`：回退率、從證據到決策的時間、準時殺掉的比例。回退率上升就先補驗證，再加野心 |
| 記下 agent 做不到的事，定期重跑 | `impossible` 記錄任務、prompt、檢查方式和當時的模型；換模型後總管會提醒重試 |
| 模型會低估自己 | 角色提示要求不用人類的時間估計、不自行縮小範圍、卡住時先換做法 |

## 安裝

```sh
./install.sh              # 互動式：裝 pi、herdr-core，選模型來源和專案根目錄
./install.sh --with-app   # 加裝 Herdr App（圖形介面）
./install.sh --reconfigure  # 重設模型來源、模型、專案根目錄
./install.sh --no-skills     # 不裝開發用 skill
./install.sh --with-webwright  # 一併裝 webwright 的瀏覽器（Playwright + Firefox）
```

需求：Node 22.19 以上、git、GitHub CLI（`gh auth login`）。重複執行沒關係，會更新程式，保留你的設定、看板和記憶。

**開發用 skill**：安裝時把 `skills/` 裡的 10 個 skill 裝進 `~/.agents/skills/`（pi 會讀這裡，`PI_ATRIUM_SKILLS_DIR` 可改）：`code-review`、`debug`、`testing`、`commit-pr`、`rails-conventions`、`node-conventions`、`python-conventions`、`go-conventions`、`write-doc`、`webwright`。
- 同名的 skill 已經存在、而且不是上次 pi-atrium 裝的那份，就**不碰**，安裝結束時列出來。你改過 pi-atrium 裝的 skill 也一樣：之後重跑 `install.sh` 不會蓋掉。
- 裝了哪些記在 `~/.pi/atrium-state/skills-installed.json`。`uninstall.sh` 只移除這份紀錄裡、而且內容沒被改過的 skill。
- `webwright` 讓 agent 用真的瀏覽器操作頁面（驗收員驗畫面時用）。它需要 Python 3 和 Playwright 的 Firefox，所以預設不裝瀏覽器：互動模式會問你（預設不裝），`--yes` 只有加 `--with-webwright` 才裝。裝在 `~/.pi/webwright/`（`PI_ATRIUM_WEBWRIGHT` 可改），套件版本用雜湊鎖住（`tools/webwright/requirements.txt`）。沒裝瀏覽器時 skill 一樣在，用到時會說沒有瀏覽器。
- `--no-skills`：完全不裝，也不動已經裝的。

**在另一台機器使用**：從 git clone 開始的完整步驟（前置需求、安裝、設定、確認、移除，以及不想全域安裝 pi 時怎麼做）見 [docs/install-elsewhere.md](docs/install-elsewhere.md)。`scripts/verify-fresh-install.sh` 會在暫存的 HOME 裡照著跑一次，`npm test` 也會跑。

安裝時會先問模型來源（provider）：
- **直接按 Enter（skip）**：不設定，所有角色都用 pi 自己的預設。第一次打開 pi 時用 `/login` 登入（例如 Claude 訂閱或 API key）、`/model` 選模型。
- **`amazon-bedrock`**：會再問 AWS profile 和 region。
- **其他 provider**（`anthropic`、`openai`、`openrouter`…）：只問各角色的模型；登入用 pi 的 `/login <provider>` 或對應的 API key 環境變數，atrium.env 不存任何金鑰。
- **`mixed`（混用）**：不同角色用不同 provider，見下面〈混用多個 provider〉。

各角色的模型都可以留空，留空就用 pi 的預設（`mixed` 除外：七個角色都要填）。之後想改，執行 `./install.sh --reconfigure`。

寫進 atrium.env 的每個值（provider、各角色的模型、AWS profile 和 region、專案根目錄、`PI_ATRIUM_ADMIN_ZONES` 等）都不能有單引號、換行或其他控制字元，否則 atrium.env 會被寫壞，甚至夾帶指令。單一 provider 和 `mixed` 都一樣：`--yes` 會指出是哪個變數並以非 0 結束，不寫 atrium.env；互動模式會重問。

**混用多個 provider**：例如負責人用 Claude 訂閱、總管用 OpenAI、worker 用 Bedrock。provider 選 `mixed` 之後：
- 七個角色的模型都要寫成 `provider/model`（例如 `anthropic/claude-opus-4-6`），斜線前後都不能空。格式不對時，互動模式會重問；`--yes` 會指出是哪個變數，然後以非 0 結束。
- `--yes` 時，設 `PI_ATRIUM_PROVIDER=mixed`，或者不設 provider 但模型帶 `provider/` 前綴，都算混用。
- atrium.env 的 `PI_ATRIUM_PROVIDER` 會是空的。有值的話，啟動腳本會對所有角色加上 `--provider`，就沒辦法混用了。啟動腳本把每個模型原樣用 `--model` 交給 pi，pi 依前綴選 provider。
- install.sh 會列出這些模型用到的 provider，提示每個各登入一次：在 pi 裡輸入 `/login <provider>`，或在終端機執行 `pi auth login <provider>`。
- 登入資料都存在同一份 `~/.pi/agent/auth.json`，一個 provider 一筆，登入一個不會蓋掉其他的。這份是整台機器共用的，不是每個 office 各一份：`PI_ATRIUM_DATA`、`PI_ATRIUM_ENV` 都不會搬動它。
- 只有某個模型以 `amazon-bedrock/` 開頭時，才會問 AWS profile 和 region、寫進 atrium.env，並做〈安全性〉提到的 Bedrock 身分檢查。
- 最後的驗證會對每個模型跑 `pi auth check --model <模型> --json --no-refresh`。它只檢查本機有沒有這個 provider 的登入資料（`~/.pi/agent/auth.json`，或 provider 的 API key 環境變數），不連線、不呼叫模型，也不刷新 OAuth token。OAuth token 過期時仍然回報 `ready`：這一步不看有沒有過期，pi 實際用到時才會自己刷新，刷新失敗再重新 `/login <provider>`。回報 `not_ready` 的會警告「還沒登入」並提示 `/login <provider>`；回報 `invalid`（例如 pi 認不出 provider 名稱）的會警告認不出這個 provider。

```sh
export PI_ATRIUM_PROVIDER=''        # 一定要空的
export AWS_PROFILE='bedrock-only'   # 有 amazon-bedrock/ 模型時才有這兩行
export AWS_REGION='us-east-1'
export PI_OWNER_MODEL='anthropic/claude-opus-4-6'
export PI_DISPATCHER_MODEL='openai/gpt-5.4'
export PI_WORKER_MODEL='amazon-bedrock/us.anthropic.claude-sonnet-4-5-20250929-v1:0'
export PI_FAST_MODEL='openrouter/~anthropic/claude-haiku-latest'
export PI_REVIEW_MODEL='anthropic/claude-opus-4-6'
export PI_ASSISTANT_MODEL='openai/gpt-5.4'
export PI_ADMIN_MODEL='anthropic/claude-opus-4-6'
```

模型 ID 以 `pi --list-models <provider>` 列出的為準，上面只是格式範例；可以加 `:high` 這類 thinking 後綴。也可以自己把 atrium.env 改成這樣。不過**之後不要再執行 `./install.sh --reconfigure`**：它會用新內容整份覆蓋 atrium.env，手改的設定都會不見。一般重跑 `./install.sh`（不加 `--reconfigure`）會沿用既有的 atrium.env。

| 項目 | 位置 |
| --- | --- |
| pi-atrium 本體 | `~/.pi/atrium/`（註冊為 pi package） |
| 模型來源、模型 | `~/.pi/atrium.env` |
| 其他設定（背壓、資料夾、herdr layout、確認次數） | `~/.pi/atrium.json`（`PI_ATRIUM_CONFIG` 可改），見〈設定檔〉 |
| 啟動指令 | `~/.local/bin/pi-dispatcher`、`pi-owner`、`pi-worker`、`pi-reviewer`、`pi-verifier`、`pi-researcher`、`pi-assistant`、`pi-admin` |
| 引擎介面（給 atrium 等前端讀狀態） | `~/.local/bin/pi-atrium`，見 [docs/engine-protocol.md](docs/engine-protocol.md) |
| herdr templates | `~/.config/herdr-core/templates/pi-owner.md`、`pi-worker*.md`、`pi-reviewer.md`、`pi-verifier.md`、`pi-assistant.md`、`pi-admin.md` |
| 需求看板 | `~/.pi/board/<專案>/<需求 id>.json` |
| 做不到的事 | `~/.pi/impossible.json` |
| 無專案任務的資料夾 | `~/pi-tasks/<任務 id>/`（設定檔的 `tasksRoot` 可改） |
| 管理員改過的檔案備份 | `~/.pi/atrium-state/backups/<時間>/` |
| 專案記憶 | `~/.pi/memory/<git remote>/` |
| 全域規則 | `~/.pi/agent/AGENTS.md`（已存在就不覆蓋） |
| 開發用 skill | `~/.agents/skills/<名稱>/`（已存在就不覆蓋），紀錄在 `~/.pi/atrium-state/skills-installed.json` |
| webwright 的瀏覽器（選裝） | `~/.pi/webwright/` |
| Herdr App 的 layout 和 pi-atrium mod（有 Herdr App 時） | `~/.config/herdr-app/layouts/pi-atrium.json`、`~/.config/herdr-app/mods/pi-atrium/`，紀錄在 `~/.pi/atrium-state/herdr-layout-installed.json`、`herdr-mod-installed/` |
| 成本與操作紀錄 | `~/.pi/ledger/YYYY-MM.jsonl` |
| 看板事件（給 `pi-atrium events`） | `~/.pi/atrium-state/events.jsonl`（每行有流水號 `seq`） |

專案根目錄（設定檔的 `projectsRoot`，預設 `~/projects`，可以是多個）底下，每個 git repo 就是一個專案。

**每個 office 一份資料**（atrium 用）：設定 `PI_ATRIUM_DATA=<資料夾>` 後，上表的狀態、看板、紀錄、事件、專案記憶、無專案任務、`impossible.json`、`atrium.json` 都改放在那個資料夾底下（`atrium-state/`、`board/`、`ledger/`、`memory/`、`tasks/`…），agent 的對話紀錄放 `sessions/`（啟動腳本會傳 `--session-dir` 給 pi），不再寫進 `~/.pi`。個別的環境變數（`PI_ATRIUM_BOARD`、`PI_ATRIUM_MEMORY`、`PI_ATRIUM_CONFIG`…）仍然優先；沒設定 `PI_ATRIUM_DATA` 時一切照舊。
- `PI_ATRIUM_ENV=<檔案>`：這個 office 的 atrium.env（模型、帳號）。有設定但檔案不存在時，啟動腳本和 `pi-atrium` 都會以 `config_missing` 錯誤結束，不會改用 `~/.pi/atrium.env`。
- `PI_ATRIUM_PI_BIN=<路徑>`：啟動腳本要執行的 pi（預設 PATH 上的 `pi`）。
- 完整的對照表見 [docs/engine-protocol.md](docs/engine-protocol.md) 的〈資料位置〉。

### 設定檔

`~/.pi/atrium.json`（環境變數 `PI_ATRIUM_CONFIG` 可以指到別的檔案）。沒有這個檔案就全部用預設；每個欄位都可以省略。

```json
{
  "backpressure": { "maxAwaiting": null, "remindAt": 1 },
  "projectsRoot": ["~/projects", "~/work"],
  "worktrees": null,
  "tasksRoot": "~/pi-tasks",
  "adminZones": [],
  "herdr": { "layout": null },
  "gate": { "reuseMinutes": 60 },
  "owner": { "compactAtTokens": 80000, "maxActive": 3 },
  "dispatcher": { "compactAtTokens": 60000 },
  "review": { "smallChangeLines": null },
  "confirm": { "gateCmdsWithPlan": true, "autoStagingPr": true, "doubleConfirm": "prod" },
  "shellEnv": { "allow": [] },
  "sandbox": { "hubPorts": [], "denyRead": [] },
  "allowCommands": ["rm -rf node_modules", "RAILS_ENV=test bin/rails db:reset"],
  "allowWrite": ["~/notes"]
}
```

| 欄位 | 預設 | 意思 | 環境變數 |
| --- | --- | --- | --- |
| `prLimit.maxLines`、`prLimit.maxFiles` | `400`、`20` | PR 大小上限的全域預設：專案的設定檔沒有寫 `prLimit` 的那一項時用這裡的。專案自己的 `prLimit`、流程裡個別 PR 的 `maxLines` / `maxFiles` 優先 | `PI_ATRIUM_PR_MAX_LINES`、`PI_ATRIUM_PR_MAX_FILES` |
| `prLimit.countTests` | `false` | `false`：測試檔不算進 PR 大小，行數和檔案數都不算（`test/`、`tests/`、`spec/`、`__tests__/`、`e2e/` 底下，以及 `*.test.*`、`*.spec.*`、`*_test.go|py|rb`、`*_spec.rb`、`test_*.py`）。`true`：照算。專案也可以在自己的 `prLimit` 裡設 | `PI_ATRIUM_PR_COUNT_TESTS`（`true` / `false`） |
| `backpressure.maxAwaiting` | `null`（無上限） | 等你驗證的 PR 到這個數量，就不再開新的 | `PI_ATRIUM_MAX_AWAITING`（`none` 是無上限） |
| `backpressure.remindAt` | `1` | 等你驗證的 PR 到這個數量，開 PR 時和總管啟動時就提醒你（`/status` 一律顯示） | `PI_ATRIUM_REMIND_AT` |
| `projectsRoot` | `~/projects` | 放專案的資料夾，一個或多個 | `PI_ATRIUM_PROJECTS_ROOT`（`:` 分隔） |
| `worktrees` | `null`（herdr 的 worktree 資料夾） | 需求 worktree 放哪裡 | `PI_ATRIUM_WORKTREES` |
| `tasksRoot` | `~/pi-tasks` | 無專案任務的資料夾 | `PI_ATRIUM_TASKS_ROOT` |
| `adminZones` | `[]` | 管理員另外可以改的資料夾（每次仍要你核准） | `PI_ATRIUM_ADMIN_ZONES`（`:` 分隔） |
| `herdr.layout` | `null`（不切換）；有 Herdr App 時 `install.sh` 設成 `"pi-atrium"` | 總管啟動時把 Herdr App 切到這個 layout，見〈Herdr App 的 layout〉 | `PI_ATRIUM_HERDR_LAYOUT` |
| `watchdog.stallMinutes` | `120` | 進行中（規劃、實作、驗證）的需求，看板這麼多分鐘沒變化，總管就跟你說可能卡住了。`null`：不檢查 | `PI_ATRIUM_STALL_MINUTES`（`none` 是不檢查） |
| `watchdog.goneMinutes` | `10` | 進行中的需求，負責人或 worker 的終端不見了，而且看板這麼多分鐘沒變化，總管就跟你說（剛開的 worker 不會被誤報） | `PI_ATRIUM_GONE_MINUTES` |
| `watchdog.idleMinutes` | `15` | 進行中的需求，負責人和它的 worker、reviewer、驗收員全都閒著（在等輸入）這麼多分鐘，看門狗先直接提醒負責人；再過同樣久還是沒動，總管才跟你說。`null`：不檢查 | `PI_ATRIUM_IDLE_MINUTES`（`none` 是不檢查） |
| `load.maxPerCpu` | `null` | 機器忙的時候先等再開 agent：1 分鐘平均負載除以 CPU 數超過這個值時，`worker_start`、`reviewer_start`、`verifier_start` 先等它降下來（每 15 秒看一次），不會拒絕。`null`：不等（預設）。想開的話從 `2` 試起 | `PI_ATRIUM_LOAD_MAX_PER_CPU`（`none` 是不等） |
| `load.maxWaitMinutes` | `5` | 上面那個等待最久等多久；到了還是很忙就照常啟動，並在回覆裡說明 | `PI_ATRIUM_LOAD_MAX_WAIT_MINUTES` |
| `gate.reuseMinutes` | `60` | 需求的閘門和檢查在同一個 commit、同樣的指令、乾淨的工作目錄已經全過時，這麼多分鐘內再跑就沿用那次結果，不重跑（見〈閘門結果的沿用〉）。`null`：每次都重跑 | `PI_ATRIUM_GATE_REUSE_MINUTES`（`none` 是每次都重跑） |
| `owner.compactAtTokens` | `80000` | 負責人跑完一輪、閒下來時，context 超過這麼多 token 就主動壓縮（compact）。需求的狀態都在看板和 REQ.md，壓縮後它會重讀，摘要只留那裡沒有的事（`extensions/owner-context.ts`，ledger 記成 `owner-compact`）。`null`：只用 pi 自己在 context 快滿時的壓縮 | `PI_ATRIUM_OWNER_COMPACT_TOKENS`（`none` 是不提早壓縮） |
| `owner.maxActive` | `3` | 一個專案同時進行的需求數（planning、plan_review、implementing、verifying）。到了這個數量，`req_update` 不讓新的或排隊中的需求開始，負責人改用 queued 排隊；有需求開了 PR、完成或卡住就空出位置。已經在做的（例如卡住後回來）不受限。`null`：不限 | `PI_ATRIUM_MAX_ACTIVE`（`none` 是不限） |
| `owner.preflight` | `true` | 開工前檢查：需求第一次派 worker 前，先在還沒改過的 worktree 跑專案的 `preflight` 指令和專案閘門，全部跑完；有沒過的就不啟動 worker，一次列出全部失敗。專案兩者都沒設就什麼都不跑。`false`：不檢查 | `PI_ATRIUM_PREFLIGHT`（`true` / `false`） |
| `owner.interruptBudget` | `3` | 插斷預算：小的改動全程可以讓你確認幾次（權限確認、計畫、閘門指令、開 PR 都算）。`open_pr` 開 PR 時統計，記進 ledger（`interrupt-budget`）；超過時告訴負責人，它要在回報裡說明原因。不會擋 PR。`null`：不設 | `PI_ATRIUM_INTERRUPT_BUDGET`（`none` 是不設） |
| `owner.simpleChangeLines` | `200` | 改動少於這麼多行（照 PR 大小的算法，預設不計測試檔）才算小的改動、才套用插斷預算。`null`：都不算 | `PI_ATRIUM_SIMPLE_CHANGE_LINES`（`none`） |
| `dispatcher.compactAtTokens` | `60000` | 總管也一樣：跑完一輪、閒下來時，context 超過這麼多 token 就主動壓縮。總管活得跟 office 一樣久，每一則回報都進它的 context，而需求和任務的狀態都在看板，所以摘要只留看板沒有的事：你交代過還沒做完的、你和它互相還沒回答的問題、正在等你處理的事、你說過的偏好（ledger 記成 `dispatcher-compact`）。`null`：只用 pi 自己的壓縮 | `PI_ATRIUM_DISPATCHER_COMPACT_TOKENS`（`none` 是不提早壓縮） |
| `review.smallChangeLines` | `null` | 設成數字（例如 `30`）之後，分支相對 `origin/main` 的變更不超過這麼多行（新增加刪除）、沒有改到敏感路徑、測試也沒有被放寬時，`reviewer_start` 不啟動 reviewer，由閘門和驗收員把關；負責人判斷需要時用 `force=true` 照樣啟動。敏感路徑：檔名或路徑裡有 auth、login、session、permission、policy、secret、credential、token、password、crypt、payment、billing、sandbox，以及 migration、`.sql`、`.github/`、Dockerfile、compose 檔、`.tf`、`.env*`、install / deploy 腳本、相依套件清單（`extensions/lib/review-policy.ts`）。每次略過 ledger 記 `review-skipped`。`null`：每個變更都 review | `PI_ATRIUM_REVIEW_SMALL_CHANGE_LINES`（`none` 是每個變更都 review） |
| `confirm.gateCmdsWithPlan` | `true` | 核准計畫時，專案閘門和需求檢查指令一起核准；之後內容沒變就不再問。`false`：每組指令第一次執行時才問（舊行為） | `PI_ATRIUM_GATE_CMDS_WITH_PLAN`（`true` / `false`） |
| `confirm.autoStagingPr` | `true` | 計畫已核准時，流程最後一個 PR（prod）以外的 PR 直接開，不再問。`false`：每個 PR 都問（舊行為） | `PI_ATRIUM_AUTO_STAGING_PR`（`true` / `false`） |
| `confirm.doubleConfirm` | `"prod"` | 「跟總管說了，還要再按確認視窗」只留在進 prod 的那一步。`"all"`：每個核准和驗證都再按一次（舊行為） | `PI_ATRIUM_DOUBLE_CONFIRM`（`prod` / `all`） |
| `shellEnv.allow` | `[]` | agent 執行的指令和你的 `!` 指令，除了內建清單以外還拿得到的環境變數：名稱，或結尾加 `*` 表示開頭相符（例如 `"MY_PREFIX_*"`）。名稱含 KEY、TOKEN、SECRET、PASSWORD、CREDENTIAL、AUTH，或是 `AWS_*`，會被拒絕。見〈agent 執行的指令只拿得到清單裡的環境變數〉 | `PI_ATRIUM_SHELL_ENV_ALLOW`（`:`、逗號或空白分隔） |
| `sandbox.hubPorts` | `[]` | 引擎模式的沙箱另外擋的 TCP 埠（任何位址），例如 atrium 的 hub 不在 4800 時的埠。4800 一直都擋。見〈引擎模式的沙箱〉 | `PI_ATRIUM_SANDBOX_HUB_PORTS`（`:`、逗號或空白分隔） |
| `sandbox.denyRead` | `[]` | 引擎模式的沙箱另外不給讀的資料夾，例如 atrium 的 hub 資料夾；工作資料夾在裡面時照常可用。內建的黑名單一直都在 | `PI_ATRIUM_SANDBOX_DENY_READ`（`:` 分隔） |
| `allowCommands` | `[]`（安裝程式會在沒有這個欄位時加入預設清單） | 所有專案共用的免確認指令，見〈全域免確認清單〉 | 沒有（只能寫在設定檔） |
| `allowWrite` | `[]` | 免確認寫入的資料夾：agent 用 write、edit 改這些資料夾裡的檔案時，不再問「寫到目前專案以外的位置」，見〈免確認寫入的資料夾〉；`install.sh` 第一次會問（`--yes` 直接寫入預設），預設 `~/pi-tasks`、`~/.herdr`、`~/.pi` | 沒有（只能寫在設定檔） |

- 優先順序：有設定的環境變數（包含 `atrium.env` export 的）> `atrium.json` > 預設。環境變數是空字串時當作沒設。
- 路徑要用 `/` 或 `~/` 開頭。
- 寫錯或不認得的欄位不會被默默忽略：整份設定檔先不採用（環境變數寫錯則只有那一項不採用），每個 agent 啟動時都會顯示錯誤。
- 改了設定檔，下一次讀到時就生效；資料夾類的設定（`tasksRoot`）要重開 agent。
- 模型與 AWS 設定仍然在 `atrium.env`。`atrium.env` 裡 export 的值會優先於設定檔，安裝時寫入的 `PI_ATRIUM_PROJECTS_ROOT` 也一樣：要改用設定檔就把那一行刪掉。
- `install.sh` 只在檔案不存在時建立 `atrium.json`（內容是上面的預設），已經有的不會覆蓋。例外有兩個：沒有 `allowCommands` 時加入預設清單；有 Herdr App 時把 `herdr.layout` 設成 `"pi-atrium"`（每次都設，並印出原本的值）。其他欄位不動，讀不懂的檔案只警告不改。不想切換就改回 `null`，或用 `PI_ATRIUM_HERDR_LAYOUT` 蓋過。
- 確認次數的三個設定見下一節〈確認次數〉。
- 背壓上限：新安裝在 `atrium.env` 寫入空的 `PI_ATRIUM_MAX_AWAITING`（無上限）。舊版安裝會自動寫入 `PI_ATRIUM_MAX_AWAITING='3'`，重跑 `install.sh` 時這一行會被改成註解並顯示提示；如果 3 是你自己要的，把 `#` 拿掉，或在 `atrium.json` 設 `backpressure.maxAwaiting`。其他值是你自己設的，會保留。

### 確認次數

預設流程（staging PR → 驗證 staging → prod PR）的一個需求，你只要做這幾件事：

1. 計畫：跟總管說同意。負責人回報計畫時，會一起列出要跑的專案閘門和需求檢查指令；你同意計畫，就是同意這些指令。總管用 `stage_approve` 記下來（流程裡沒有計畫關卡也一樣）。
2. staging PR：不用做什麼。計畫已核准，閘門和檢查也過了，負責人會直接開，總管會告訴你「已自動開 staging PR」和連結。
3. 驗證 staging：跟總管說，再按一次確認視窗。這是進 prod 前的那一步，所以保留兩道。
4. prod PR：按一次確認視窗。

| 設定（`atrium.json` 的 `confirm`） | 新的預設 | 設成這個值就跟以前一樣 |
| --- | --- | --- |
| `gateCmdsWithPlan` | 指令跟計畫一起核准，但只算計畫回報（`plan_review`）時列給你看的那一份：回報時就記下指令內容的雜湊，核准計畫只核准這份。之後跑的指令內容沒變就不再問；內容變了（改了 `checks` 或專案閘門，連只改參數也算）就照舊跳視窗重新問 | `false` |
| `autoStagingPr` | 計畫已核准時，流程最後一個 PR 以外的 PR 不再問，直接開；最後一個 PR（預設是 prod）一律要你按 | `false` |
| `doubleConfirm` | `"prod"`：核准關卡和環境驗證只在「下一個 PR 是最後一個 PR」時再跳確認視窗，其他關卡你說一次就算數 | `"all"` |

- 「prod」指的是流程裡的最後一個 PR（沒寫 `flow` 時就是 `environments` 的最後一個）。
- 計畫回報之後、你核准之前，指令又被改了（負責人再呼叫 `req_define` 改 `checks`，或專案設定的閘門變了）：這些指令你沒看過，所以不會因為你說「同意」就算核准。`stage_approve` 會跳確認視窗，列出現在的指令並註明哪些改過；你按同意才算數，不同意就不記下核准，之後第一次執行時還會再問，同意前不會執行。
- 沒有經過計畫回報就核准的計畫（例如負責人沒有用 `plan_review` 回報），指令不會跟著核准，第一次執行時照舊問。
- 沒有跳視窗、依政策通過的，紀錄（`ledger/`）會寫 `"decision": "auto-approved"`、`"by": "policy"` 和政策名稱（`gate-cmds-with-plan`、`auto-staging-pr`、`single-confirm`），不會記成你本人按的；看板的歷程也會寫「總管轉達」。
- 流程裡的 7 處確認都經過共用核心 provenflow，問題和回答記在資料夾的 `flow/`（`confirm.asked` 和 `confirm.answered`）：開 PR（`open_pr`）、環境驗證（`req_verify`）、殺掉需求（`req_kill`）、hook 的危險指令（`stage_done`）、核准關卡（`stage_approve`）、專案自己寫的流程（第一次使用或改過）、閘門和檢查指令（第一次執行或改過）。
  - 你按的記成 person；依政策通過的記成 pi-atrium 並寫政策名稱，而且這處確認要事先列出允許的政策才會通過（開 PR：`auto-staging-pr`；核准關卡、環境驗證：`single-confirm`；閘門和檢查指令：`gate-cmds-with-plan`；其他三處沒有政策，只有你能回答）。
  - `flow/` 寫不進去、拿不到鎖，或核心拒絕這個政策時，不會當成同意，改成跳視窗問你。
  - 沒有互動介面時，這筆確認會留著等你回答，不設期限。
  - 同一件事（種類、需求、標題、內容都相同）還有一筆沒回答時，不會再開一筆，而是接著等那一筆；只有內容不同時，舊的撤成 `superseded`，再開新的。
  - 引擎模式（`PI_ATRIUM_ENGINE=1`）時，工具會一直等到 `flow/` 裡出現回答才繼續，不設期限；有互動介面時，視窗和 `flow/` 同時等，先到的算數（`flow/` 先有回答時視窗會收掉）。工具被中斷時，這筆確認撤成 `cancelled`。
  - 從 `flow/` 讀到的「你本人」的回答，只有來源對得上才算：這個 pi 的視窗，或通過 token 驗證的引擎指令（記在 `<PI_ATRIUM_DATA>/engine-decisions/`，沙箱裡改不了；ledger 的 `engine-decision` 只是紀錄，不算）。對不上就不放行，ledger 記 `unverified-answer`。
  - 引擎模式下由 atrium 替你回答：`pi-atrium answer <確認 id> --choice … --expect <雜湊>` 或 `pi-atrium decide verify|approve|kill|accept <專案>/<需求> --expect <雜湊>`，token 從 stdin 給，只能回答已經開著、而且內容跟你看到的一樣（雜湊相同）的確認，回答一律記成你本人、先在 ledger 記下來源。殺掉可以由 atrium 先開確認（`decide kill … --reason …`），你看過再帶雜湊回答才生效。收下任務（`task_accept`）在引擎模式下也改成等你在 atrium 確認。細節見 [docs/engine-protocol.md](docs/engine-protocol.md)〈answer〉〈decide〉。
  - 引擎模式下，需求由 atrium 交派：`pi-atrium dispatch --project <專案> --key <請求 id>`（或 `--task`），token 和需求內文從 stdin 給。交派**不開確認**：你在 atrium 送出需求就是決定，之後的計畫、PR、驗證照上面的次數。同一個請求重送（同一個 `--key`）只會有一個需求、負責人只啟動一次；負責人啟動不了時，需求照樣建好，atrium 會看到原因（`ownerError`）。細節見 [docs/engine-protocol.md](docs/engine-protocol.md)〈dispatch〉。
  - pi 在等的時候被關掉或砍掉，下次 pi 啟動時會把這種已經沒有人在等的確認撤成 `cancelled`（記在 `atrium-state/ask-owners/<確認 id>.<pid>`，pid 已經不在就算沒人等）。
  - 還沒回答的確認會列在 `pi-atrium status` 的 `awaiting.items`（`kind: "question"`）和 `attention` 的 `question`，`/status` 也會列出；來源對不上的「你本人」的回答列在 `blocked`（見 [docs/engine-protocol.md](docs/engine-protocol.md)〈status〉）。背壓上限只算等驗證的 PR，不算這些確認。
- 權限閘（危險的指令或寫入）跳視窗時也記進 `flow/`（種類 `permission`），讓總管和 `/status` 列得出誰在等、等什麼；回答仍然只認那個終端的視窗（引擎模式另外認有來源的 `answer`；總管的 `/asks` 是替你到那個視窗按鍵，不是寫進 `flow/`）。
- 另外 4 處留在 pi、不經過 provenflow：管理員的每個動作、自訂 PR 外掛、寫進專案記憶、把任務交給管理員。它們是 pi 本身的權限和管理確認，守的是 agent 這一次的動作，不是需求流程裡的決定，沒有需求或計畫可以掛（理由逐條見 `packages/provenflow/README.md`〈確認種類〉）。
- 你說一次就算數的關卡，總管的呼叫就是唯一的一道關，所以總管仍然只能根據你親口說的話呼叫 `stage_approve`、`req_verify`。
- 殺掉需求（`req_kill`）、寫出來的 `flow`、`hook` 的危險指令、外掛和確認閘，都不受這三個設定影響，照舊要你按。
- 三個都設回舊值時，行為跟以前完全一樣：`test/baseline.test.mjs` 用舊值跑一次，比對的是加這些設定之前錄下的 `test/fixtures/baseline/`。

### Herdr App 的 layout

**可以隨時切換**，pi-atrium 不用改，也不用重開任何 agent。原因：

- layout 只決定 Herdr App 視窗怎麼排（`~/.config/herdr-app/layouts/*.json`，在 App 裡切換，或 `herdr-app do layout.switch --name <名稱>`）。agent 都跑在 herdr-core 的 terminal 裡，視窗關掉也不會停，換 layout 更不會。
- pi-atrium 完全不讀 layout，用到 herdr 的只有三件事：
  - 總管用 `owner_dispatch`、`agent_send`、`terminals`、`task_start` 啟動 agent 和轉話（`extensions/dispatch.ts`、`extensions/tasks.ts`、`roles/dispatcher.md`）；負責人、worker、reviewer 用 `hc run` / `hc send` 派工和回報（`roles/owner.md`、`extensions/lib/herdr.ts`）
  - Herdr App 設定裡的 `worktrees.directory`，決定 worktree 放哪裡（`extensions/lib/common.ts` 的 `herdrWorktreesRoot`）
  - `herdr.worktreeSpace` 設成 `"auto"` 時，建 worktree 後順手 `herdr-app do space.new` 開一個 space（`extensions/board.ts` 的 `req_worktree`），失敗也不影響流程；預設不開，見下面〈需求的 space〉

要注意的地方：

- 切換 layout 會關掉當下開著的浮動視窗（overlay）。
- layout 還在載入時，`space.new` 這類調整視窗結構的指令會失敗（`"auto"` 時）：worktree 照樣建好，只是沒有自動開 space，自己在 App 裡開就好。
- 新的 layout 如果沒有顯示 space 的區塊，新開的 worktree space 會看不到，但看板和流程都不受影響。

在 `atrium.json` 設 `"herdr": { "layout": "<名稱>" }`（或 `PI_ATRIUM_HERDR_LAYOUT`，優先於設定檔），總管每次啟動時就會把 Herdr App 切到那個 layout。切換失敗（App 沒開、沒有這個 layout）只會顯示提醒，不影響工作；之後你在 App 裡怎麼換都可以。

**附帶的 `pi-atrium` layout**（`herdr-layouts/pi-atrium.json`）加上 `pi-atrium` mod（`herdr-mods/pi-atrium/`）：

- **畫面文字是英文**：layout 的設定選項和 mod 自己畫的字（標題、按鈕、空狀態、角色和狀態字、樹的標籤）都是英文，下面用括號標出畫面上的字。從看板或 agent 來的內容照原文顯示，所以需求標題、卡住原因、權限確認細節、關卡名仍是中文，畫面會中英混雜；需求的狀態字由 mod 依狀態代碼（`implementing`、`blocked`…）自己產生，不用看板的中文 `statusLabel`（不認得的代碼才顯示看板的原字）。Changes 的「問 agent」送給 agent 的文字照舊是中文。

- 左側：spaces 和 agents 列表，跟 Herdr 內建的一樣。需求的 worktree 在你點它之後才有 space（見〈需求的 space〉）。
- 左側欄的 **Agents** 是一棵樹（像 NERDTree）：最上面是總管（Dispatcher），自己一列、下面一條線；接著每個專案是一個分支，底下是負責人（Owner）、負責人開的研究員（`q-<id>`，看它在哪個專案的主 checkout 跑），和每個需求（用看板上的標題，字比專案淡），需求底下是在做它的 agent（Worker、Reviewer、Verifier）；總管底下是它自己開的助理（`a-`）、管理員（`admin-`），以及放不進任何專案或需求的 pi-atrium agent（例如讀不到資料夾的研究員、`pi-atrium status` 沒列出它需求的 worker），不會因為在背景跑就不見；Others 只放不是 pi-atrium 的 agent。在背景跑的 agent 結束就從樹上消失；開在 pane 裡的結束後 pane 還在（Herdr App 留著它最後的畫面），所以仍然列著，但變成灰色、標 Exited，不算進上方的 agent 數，關掉那個 pane 就會消失。
- **做完的 agent 會自己結束**：agent 做完事不會自己離開（pi 會一直等下一則訊息），所以 pi-atrium 幫它結束。研究員用 `research_report`（kind=done）回報之後，這一輪一結束 session 就結束；答案在 ANSWER.md，負責人之後再問同一個研究（`research_start`，同一個 id）會重開一個，交接裡請它先讀 ANSWER.md 和筆記。需求結案（完成、殺掉、取消）滿 2 分鐘後，它還閒置著的 worker、reviewer、驗收員由總管那一輪結束（`hc kill`）；正在做事或停在確認視窗的不動，看板上沒有的需求也不動。紀錄在 ledger 的 `agent-ended`。
- **結束的 terminal 會自動清掉**：herdr 在程式結束後會留著它的 terminal（`hc ls --all` 裡那些 `exit 0`、`signal 9`），直到有人 `hc rm`。紀錄裡只有怎麼結束的和最後一屏畫面；pi-atrium 只在用同一個名字重開 agent 時讀它，好在交接裡告訴新的 agent 前一個怎麼結束。agent 做了什麼都另外存著：pi 的 session（`~/.pi/agent/sessions/`，或 `<PI_ATRIUM_DATA>/sessions/`，可以 `pi --resume`）、`.pi-task/` 裡的報告、ledger、commit。所以總管每分鐘會 `hc rm` 掉沒用的（`extensions/lib/sweep.ts`，ledger 記成 `terminal-sweep`）：需求結案（merge、kill、收下）或不在看板上之後，它的 worker、reviewer、驗收員（`w-`、`r-`、`v-`）；任務結案後，它的助理或管理員（`a-`、`admin-`）；研究員（`q-`）結束滿一天後。還在跑的、啟動還沒確定的（`spawn_pending`）、開在 Herdr App pane 裡的（pane 由你關）、負責人、總管和不是 pi-atrium 取名的都不動。還沒完成、已經建了 worktree 的需求，底下沒有 agent 也會列出；需求完成、底下也沒有 agent 了就從樹上消失。樹的線連到每一列，專案和需求都可以收起來（收起時右邊寫裡面有幾個 agent，有需要你的就寫 Needs you）。所有 agent（包括總管）的名字都是同一個顏色，專案和需求是一般文字，一眼就分得出哪些是 agent；狀態用字寫在右邊，需要你的用強調色；點 agent 就到那個終端；點需求的標題就到它 worktree 的 space（還沒有就開一個），點標題前的箭頭是收合。
- 右側面板預設是 **Atrium**，另外兩個分頁是 Changes 和 Files。**Changes** 列出目前終端所在 repo 變更的檔案；點檔案，差異會開在主畫面，兩邊都標行號，再點別的檔案就換成那個檔案的差異。開在哪裡可以在 Settings > Look 的 Diff opens 選：Over the terminal（預設：開在終端旁邊再放大成整個分頁，按 Close 回到終端）、Beside the terminal，或 Full screen（蓋住整個視窗，Esc 關掉）。在差異裡點一行，再點另一行選一段，下面會出現問 agent 的欄位：選要問哪個 agent（預設是你點 Changes 前所在的終端），打問題按 Enter，選的那幾行（最多 200 行）和檔案位置會跟著問題用 `hc send` 送過去。原本 Herdr 的 Changes 面板有 commit 欄位，這裡沒有：commit 照舊在終端裡做。Atrium 讀 `pi-atrium status`，列出：
  - 等你處理的事，最急的在最上面：卡在權限確認的 agent（含完整指令）、等你回答的確認、等你驗證的 PR、卡住、過期的實驗。
  - 進行中的需求，依專案分組，寫出階段和第幾關。
  - 在等其他需求的需求。
  - 它只負責指給你看，不會替你按：點 Go to terminal 跳到等你的 agent，點 Open PR 用瀏覽器開，點需求跳到負責人的終端。核准照舊在原本的確認視窗、總管或 GitHub。
- Dock 圖示上的數字是等你處理的件數。
- **總管固定在畫面下方**：切到 worktree 的 space 或別的分頁時，總管的終端還在下面，可以直接打字。你看的分頁本來就有總管時會自動收起，免得同一個終端出現兩次。Atrium 上方的 Hide Dispatcher／Pin Dispatcher 可以關掉這個功能。
- 狀態資料夾一有變化（看板、確認、總管重開）就重新讀一次，另外每 30 秒讀一次（視窗看不到時不讀）。Atrium 只在 `~/.local/bin/pi-atrium`、`~/.pi/atrium-state` 找資料。每個 office 各有一份資料（`PI_ATRIUM_DATA`）時，要在 layout 的 `atrium` 區塊加 `props` 的 `command`、`state`，指到那個 office。
- **總管的 space 叫 PI-Atrium**：Herdr 替沒人命名的 space 用第一個終端所在的資料夾當名稱，總管在 `~/Projects` 啟動就會顯示「Projects」。mod 在總管出現或換了終端時，找出總管終端所在的那個 space，用 `space.rename` 改名為「PI-Atrium」，只呼叫一次，不是每次重繪；當下還找不到（App 剛開、layout 還在載入，或總管只在釘選區塊）就等下次讀取再試，找到並處理過後就不再呼叫（邏輯在 `herdr-mods/pi-atrium/lib.js` 的 `dispatcherSpaceStep`）。這件事由左側欄的 Agents 區塊做，沒用 pi-atrium layout 就不會改名。你自己命名過的 space 不會被改，其他 space 也一律不動；總管不在任何 space 的 pane 裡（例如只在下方釘選區塊）時什麼都不做。改名後 Herdr 把它當成有人命名的 space，總管之後換到別的 space，舊的那個仍叫 PI-Atrium。想改回自動名稱：在 App 裡對那個 space 改名，或 `herdr-app do space.rename --id <space id> --name ""`（給空字串就恢復 Herdr 自動取的名稱）。
- 總管換了終端時，mod 會改寫 layout 檔裡 `dispatcher-pin` 那一行，只改那一行，其他不動。安裝和移除比對 layout 時會跳過這一行，所以這份 layout 仍然算是 pi-atrium 裝的。

`install.sh` 看到 Herdr App（有 `~/.config/herdr-app`，或有 `herdr-app` 指令；`HERDR_APP_HOME`、`XDG_CONFIG_HOME` 照 Herdr App 的規則）時：

- 把 layout 裝到 `~/.config/herdr-app/layouts/pi-atrium.json`，把 mod 裝到 `~/.config/herdr-app/mods/pi-atrium/`，你其他的 layout 和 mod 不動。0.8 以前 mod 裝在 `mods/atrium/`（跟 atrium 專案自己的 mod 同名）：重跑 `install.sh` 時，那裡還是舊版 pi-atrium 裝的那份就移除，是別的（atrium 的 mod、你改過的）就不動。同名的檔案或資料夾是你自己的（不是 pi-atrium 裝的那份）時，先備份成 `.bak` 並警告（已經有不同的 `.bak` 時改存 `.bak.<時間>`，不覆蓋）；重跑時直接更新自己裝的那份。Herdr 自己寫進 mod 資料夾的 `jsconfig.json`、`*.d.ts` 不算你改的。
- 把 `atrium.json` 的 `herdr.layout` 設成 `"pi-atrium"`，已經有的設定檔也一樣（印出原本的值，方便改回去）。
- 沒有 Herdr App，或加了 `--skip-herdr`，就不裝也不設定。

不想每次啟動都切換：把 `herdr.layout` 改回 `null`（重跑 `install.sh` 會再設回 `"pi-atrium"`），或在 `atrium.env` 設 `PI_ATRIUM_HERDR_LAYOUT=<其他 layout>`。`uninstall.sh` 會移除它裝的 layout 和 mod（你改過的或你自己的不刪，`.bak` 會放回去），`herdr.layout` 是 `"pi-atrium"` 時改回 `null`。畫面對不對只能親眼確認：`herdr-app do layout.switch --name pi-atrium`；mod 能不能載入用 `herdr-app check ~/.config/herdr-app/mods/atrium` 檢查。

**需求的 space**：`req_worktree` 預設只建 worktree，不在 Herdr App 開 space，免得需求一多側邊欄就塞滿。要看哪個需求，在 Agents 樹點它的標題：已經有開在這個 worktree 的 space（space 的資料夾，或裡面某個終端的目前資料夾，在 worktree 底下）就切過去，沒有就用 `space.new {folder: <worktree>}` 開一個不具名的 space，照 Herdr 的規則收在 repo 底下（邏輯在 `herdr-mods/pi-atrium/lib.js` 的 `reqSpaceAction`）。需求完成後 space 不會自動關（裡面可能有你自己的終端），用 Herdr App 的 Remove worktree 時一起關掉就好。

- 不用 atrium layout：在 `atrium.json` 設 `"herdr": { "worktreeSpace": "auto" }`（或 `atrium.env` 設 `PI_ATRIUM_HERDR_WORKTREE_SPACE=auto`，優先於設定檔），`req_worktree` 就照舊在建好 worktree 時開 space。預設值是 `"click"`；其他值是設定錯誤，跟其他設定鍵一樣在啟動時顯示（設定檔整份不用，環境變數只略過那一個）。
- 不改設定、手動開：在 Herdr App 的側邊欄對 worktree 開一個 space，或執行 `req_worktree` 結果裡給的 `herdr-app do space.new --folder <worktree>`。

**開發一定在需求的 worktree**：負責人用 `req_worktree` 建需求分支的 worktree，`worker_start` 讓 worker 在那裡改、commit，`reviewer_start` 讓 reviewer 檢查。總管和負責人都沒有 bash；任何角色寫主 checkout 都會被 permission-gate 擋下（負責人自己的 `.pi-task/` 除外；bash 指令裡只是讀主 checkout 的檔案不算，例如 `cat <主 checkout>/.pi-task/req/<id>/REQ.md; git status; ls`，同一行有 `git -C <主 checkout> …`、`cd <主 checkout>`、`cp`、導向進去的照擋）；worker 和 reviewer 不在需求的 worktree 就不啟動。總管第一次把事情交給負責人（`owner_dispatch`）時、以及 `req_worktree`，都會在專案的 repo 裝 pre-commit hook（`.git/hooks/pre-commit`），在主 checkout 上 commit 會被拒絕，不論哪個分支：

**需求的分支名稱**（`extensions/lib/branch-name.ts`）：預設 `feat/<ticket>-<id>`，例如 `feat/PROJ-123-20261217-add-coupon`；ticket 可省略，就是 `feat/20261217-add-coupon`（id 本身是「日期-簡短英文」）。
- 跟總管說 ticket 編號或指定分支名稱，總管用 `owner_dispatch` 的 `ticket`、`branch` 原樣轉給負責人，負責人建立需求時（`req_update`）照用。
- 需求建立後要改名，跟負責人說，負責人用 `req_branch` 照你的名字改，本機分支和 worktree 跟著改。舊分支已經推到遠端時會告訴你，遠端那條不會自動刪。
- 會拒絕的情況：已經從這條分支開了 PR（PR 綁在分支上，改名會讓 PR 斷掉，要先關 PR）、git 不接受的名字、環境的 base 分支或 main／master、和別的需求重複。
- `open_pr` 推之前會再檢查一次同樣的條件（看板的分支是資料，agent 改得到），不再要求一定是 `req/` 開頭。

- 你自己真的要在主 checkout 上 commit：`PI_ATRIUM_ALLOW_MAIN_COMMIT=1 git commit …`。
- 原本就有 pre-commit hook 時，它會改名為 `pre-commit.pi-atrium-chained`，pi-atrium 的 hook 檢查完會接著執行它，內容不變。
- repo 設了 `core.hooksPath`（例如 husky）時不裝，`req_worktree` 的結果會說明原因；這時主 checkout 只靠 permission-gate 保護。
- 引擎模式下 pi 在沙箱裡，`git worktree add` 要寫 `.git/worktrees/` 和沙箱外的 worktree 資料夾，hook 要寫 `.git/hooks`，都做不到。worktree 要在沙箱外先建好（`req_worktree` 的結果會給出指令），建好後再呼叫 `req_worktree`，它會記到看板。

**總管與負責人只有白名單裡的工具**：總管是讀的工具（`read`、`grep`、`find`、`ls`）加上分派的工具；負責人另外有只能寫 `.pi-task/` 的 `write` 和負責人工具（`extensions/roles.ts`）。其他工具（MCP 工具、codemode、tool_search、別的 extension 的工具、啟動後才註冊的工具）一開始就不給，每次對話前再篩一次，真的被呼叫到也會擋下並在 ledger 記 `tool-allowlist`；MCP 伺服器的說明也不放進它們的提示詞。讀檔範圍沒有鎖：總管仍然可以讀任何專案來判斷歸屬，但要讀程式碼才答得出來的問題交給負責人（見〈使用〉）。總管的提示詞用自己的開頭取代 pi 預設的「coding assistant」，也不載入開發用 skill；助理、worker 和你自己開的 pi 照舊有 MCP 和 skill。

這些規則寫在角色提示詞（`roles/*.md`）、herdr template 和啟動指令裡：**更新 pi-atrium 之後要重跑 `./install.sh`**，裝好的 `~/.pi/atrium` 才會換成新版。

需求的 worktree 建在 herdr 的 worktree 資料夾：Herdr App 設定裡的 `worktrees.directory`，預設 `~/.herdr/worktrees`，路徑是 `<目錄>/<repo>/req-<需求 id>`，跟你在 Herdr App 用「New worktree」建的放在一起，側邊欄會收在所屬 repo 底下。要另外指定位置可以在設定檔設 `worktrees`。移除時建議用 Herdr App 的 Remove worktree。

## 使用

1. 在 Herdr App 開一個分頁執行 `pi-dispatcher`（或 `hc run --name dispatcher pi-dispatcher`，再 `hc attach dispatcher`）。不在 herdr 裡（沒有 `HC_TERMINAL_ID`）時 `pi-dispatcher` 會拒絕啟動並 exit 1：總管在那裡啟動不了任何人。只想唯讀看看板可以用 `PI_ATRIUM_ALLOW_NO_HERDR=1 pi-dispatcher`，狀態列會一直顯示「總管 · 不在 herdr（無法派工）」；`--version`、`--help`、`-h`、`--list-models` 不受影響。
2. 直接跟總管說需求。判斷不出專案時它會問你。專案的需求它會用 `owner_dispatch` 交給該專案的負責人（沒在跑就在專案裡啟動），不屬於任何專案的用 `task_start` 交給助理。交不出去時（herdr 沒在跑、找不到專案、herdr 裡有同名但不在這個專案的 terminal、啟動失敗），它會告訴你原因，不會自己動手做，也不會改用別的工具交出去：找不到專案時它會用 `projects_list` 確認名稱並問你是哪個專案，不會改開任務。專案的修改不論大小都交給負責人，不會改成任務交給助理。`task_start` 不在 herdr 裡時直接回錯，不會留下沒人做的任務資料夾。

   **已結束的 agent 會自動重開並交接**：herdr 裡同名的負責人、助理、管理員、worker、reviewer 或驗收員已經結束（`hc get` 的 `state` 是 `finished`，例如程式 exit 127；`reason` 是 `spawn_pending` 的狀態不明，不算）時，再用 `owner_dispatch`、`task_start`（同一個任務 id）、`worker_start`、`reviewer_start`、`verifier_start` 分派，pi-atrium 會用 `hc rm` 清掉那一個已結束的 terminal、在同一個資料夾開新的，訊息開頭附上交接：負責人要先用 board 看還沒完成的需求、讀 REQ.md、SUMMARY.md、REVIEW.md，並附上交接摘要（每個未完成需求的 id、狀態、最後一則 note、worktree，和還在跑的 w-/r-/v- terminal）；助理和管理員先讀 TASK.md 和已有的成果；worker、reviewer、驗收員先讀合約和 worktree 裡的 `.pi-task/SUMMARY.md`、REVIEW.md、VERIFY.md。不用再手動 `hc kill` / `hc rm`。還在跑的（包括 `status` 是 done、只是在等輸入的）照舊只送訊息；同名但在別的資料夾仍然是 `name_conflict`，不會被清掉；新開的任務不會重開別人留下的同名 terminal；管理員要確認是已結束之後才會問你要不要重開；重開失敗回報 `start_failed` 並說明是清不掉舊的還是新的開不起來，不會重試；每次重開都寫進 ledger（`agent-restart`）。`agent_send` 不會重開：送到已結束的 agent 時會說明它已經結束，請改用上面的工具。
3. 負責人會回報計畫（目標、完成定義、需要你先開始處理的真正約束，以及要跑的閘門和檢查指令），**等你確認才開工**。你回總管就好，總管會記下核准並轉達。
4. 實作、專案閘門、需求檢查、review 都過了，負責人會直接開 staging PR，總管會告訴你「已自動開 staging PR」和連結。PR 內文會附上完成定義和驗證證據。
5. staging merge、部署、驗證都由你處理。驗證沒問題時跟總管說，它會跳確認視窗，你核准後負責人才會開 prod PR，開 prod PR 前也會請你核准。這些確認可以調整，見〈確認次數〉。
6. prod PR merge 後，負責人標記完成。

指令：
- `/status`：第一行是「等你驗證：N」，接著列出等你處理的事（等驗證的 PR、過期的實驗、等你收下的任務、待確認的計畫、卡住而需要你決定或去按權限確認的事），然後另外一組「在等其他需求，不需要你處理」（寫出等的是哪個需求、它現在的階段），再列出整個看板；加 `all` 會包含已結束的
- `/asks`：在總管的 pane 回答 agent 的權限確認（兩筆以上先列出全部，可依序處理或直接選一筆；每筆再單獨顯示，選同意、拒絕或略過；程式替你到那個終端按鍵），見〈確認閘會攔什麼〉
- `/away on`、`/away off`、`/away`：離開模式，你不在的時候用（睡覺、出門），見〈離開模式〉
- `/board`：總管和負責人可用，翻看進行中的需求（負責人只看自己專案的），選一筆按 enter 看它的合約（REQ.md）和 worktree 裡的報告（SUMMARY.md、REVIEW.md、VERIFY.md；任務看 RESULT.md）
- `/agents`：總管和負責人可用，翻看在跑的 agent 和狀態（負責人只看自己需求的和自己的研究員），選一個按 enter 看它終端最後 300 行輸出，不用切過去
- `/handover`：換人。這個 agent 先寫一份交接摘要，然後在**同一個終端**開新的 session：重新讀 `atrium.env`（所以換模型會生效）、載入新安裝的程式、context 從零開始，新的 session 第一件事是讀交接檔。它啟動的其他 agent 不受影響，herdr 裡的名字也不變。`/handover all`：所有執行中的 agent 都換，各自閒下來時才換，正在做事或在等權限確認的做完才換；`/handover <終端編號>`（`/agents` 或 `hc ls` 看得到，例如 `t3p`）：只換那一個。每個角色都能用。見〈更新執行中的 agent〉
- `/metrics [天數]`：三個訊號，預設看過去 30 天
- `/impossible`：agent 還做不到的事，★ 代表模型更新過、可以重試
- `/gate`：跑測試閘門；`/memory`：專案記憶；`/ledger`：本月成本
- 終端機的 `pi-atrium`：給 atrium 等前端讀的引擎介面（`pi-atrium status`、`board`、`req get`、`events --follow`，輸出 JSON），見 [docs/engine-protocol.md](docs/engine-protocol.md)

每週看一次 `/metrics`。回退率偏高，就先補檢查、把 PR 切小，再加量；等你決策的時間偏長，就先清掉 `/status` 上的項目，再開新需求。

### 離開模式

你不在的時候，agent 不該停在等你的視窗上。在總管的 pane 輸入 `/away on`，回來時輸入 `/away off`；單獨的 `/away` 顯示狀態。這是你自己輸入的指令，不是工具：任何模型（包括總管）都不能替你開或關。只有總管有，總管關閉或引擎模式時沒有。

開著的時候：

- **不會代你核准任何事。** 離開模式只會擋下和留著。
- **權限確認不跳視窗**：需要你確認的指令或寫入直接擋下，agent 會被告知「這不是拒絕，只是沒有人能核准」，先做不需要它的部分；真的非它不可才把需求或任務標成卡住。管理員的每一步核准、專案記憶的寫入、PR 外掛的核准也一樣。
- **流程的確認留著**：開 prod PR、有風險的關卡指令、改過的閘門指令，跟沒有互動介面時一樣不會執行，確認留在紀錄裡等你。依政策通過的（計畫核准過的 staging PR）照常進行。
- **要給你的回報先存起來**，不會叫醒總管；只是進度的回報本來就不另外通知。給負責人的回報照常送。
- 已經開著的確認視窗不受影響，離開前可以先用 `/asks` 處理。
- 總管的 pane 不受影響：你在那裡輸入的指令和它跳的確認照舊。你自己開的 pi（solo）也照舊問你。
- 狀態列顯示「離開模式 · 開始時間」；離開模式還開著時啟動總管會提醒你。

回來（`/away off`）：

- 總管收到一份清單（`<atrium-away>`）：離開期間擋下的每個確認（哪個需求、誰、想做什麼；同一個動作試了幾次只列一次）和存起來的回報，由它整理後告訴你。
- 每個被擋下過的 agent 會收到通知，可以照原本的做法再試一次；這時會照常跳確認，用 `/asks` 處理。

紀錄在 ledger：`away`（開、關）、`away-deferred`（每個擋下的確認）、`away-back`（通知 agent）。狀態在 `<資料夾>/atrium-state/away.json`，擋下的確認在同一個資料夾的 `away-deferred.jsonl`。


### agent 留下的背景程序

worker、reviewer、驗收員、研究員和助理用 bash 放到背景的程序（dev server、watcher，用 `&` 或 `nohup` 啟動的），會跟著那個 agent 一起結束，不會一直佔著 port 和 CPU：

- 這些角色的每個 bash 指令，環境變數裡都帶著那個 pi 的標記（`PI_ATRIUM_PROC_TAG`），子程序會繼承。
- agent 正常結束時，帶標記的程序收到 SIGTERM。
- agent 被結束（`hc kill`）或當掉時：總管每分鐘那一輪，以及任何 agent 啟動時，會找出「pi 已經不在、標記還在」的程序，先送 SIGTERM，10 秒後還在的送 SIGKILL。
- 總管、負責人、管理員和你自己開的 pi 不帶標記：你或負責人啟動的東西不會被清掉。你在 agent 的 pane 用 `!` 執行的指令也不帶。
- 每次清理記在 ledger（`proc-reap`：角色、資料夾、pid、訊號）。`PI_ATRIUM_REAP=0` 關閉。

限制：macOS 的 `ps` 不顯示系統內建程式（`/bin/sh`、`/usr/bin/python3`、`sleep`）的環境變數，這類程序留在背景時找不到；常見的情況（node，或你自己安裝的 python、ruby）找得到。Linux 讀 `/proc`，沒有這個限制。


### 不屬於任何專案的事

查資料寫報告、整理檔案或資料、一次性腳本、處理 homelab 或服務，直接跟總管說就好：

1. 總管用 `task_start` 開任務，助理在 `~/pi-tasks/<任務 id>/` 裡**直接開始**，不用等你確認計畫。
2. 危險的操作照樣要你核准：`ssh`、刪檔、對外傳資料、改任務資料夾以外的檔案。
3. 做完時助理會寫 `RESULT.md`（結論、成果、怎麼驗證的、做過的變更與還原方法），再經由總管告訴你。
4. 你說「收下」就完成；要修改就直接說，總管會轉給助理。不需要了就說「這個不用了」。

單純的問題，總管會直接回答，不會開任務。

### 全域設定與 skills：管理員

跟總管說就好，例如「新增一個 Rails code review 的全域 skill」「把 worker 的模型換成 X」「全域 AGENTS.md 加一條規則」：

1. 總管會先跳確認視窗，問你要不要請管理員處理。
2. 管理員先唯讀檢查現況（讀檔、`ls`、`grep`、`git log` 不用核准），然後**每一個寫入都顯示 diff 等你核准**，每一個不是唯讀的指令也一樣。你拒絕時它會停下來問你要怎麼改，不會換個方式再試。
3. 核准的寫入會先把舊檔備份到 `~/.pi/atrium-state/backups/<時間>/`。
4. 做完寫 `RESULT.md`（改了什麼、為什麼、怎麼確認、怎麼還原），你說收下就完成。改動通常要重開 agent 或在 pi 裡執行 `/reload` 才會生效。

| 管理員可以改（每次都要核准） | 管理員也不能改 |
| --- | --- |
| `~/.pi/agent/`：AGENTS.md、settings.json、skills、prompts、extensions、MCP、models | `~/.pi/agent/auth.json`、對話紀錄 |
| `~/.agents/skills/`：共用的 Agent Skills | pi-atrium 本身的程式（`~/.pi/atrium`） |
| `~/.pi/atrium.env`、`~/.pi/atrium.json`：模型、資料夾與其他設定 | 核准紀錄、需求看板、成本紀錄、IMPOSSIBLE |
| herdr 的設定：templates、Herdr App 的設定 | 專案記憶（由負責人提案） |
| 你自己加在 `adminZones`（或 `PI_ATRIUM_ADMIN_ZONES`）的資料夾 | 所有憑證與機密檔 |

影響特別大的檔案（全域 extension、settings.json、SYSTEM.md、MCP），確認視窗最上面會有 ⚠ 提醒：這些會在每一個 agent 裡生效，甚至可能影響安全機制。

**要改 pi-atrium 本身**（權限規則、角色規則、extensions）不經過管理員，而是把 `~/Projects/pi-atrium` 當成一個專案：負責人寫合約、`npm test` 當閘門、review、開 PR，merge 之後由你執行 `./install.sh` 套用。這樣安全機制的每次修改都有測試和紀錄。

### 需求的階段

| 階段 | 意思 |
| --- | --- |
| queued | 已接下，等空出位置（每個專案同時進行的需求有上限，`owner.maxActive`，預設 3 個） |
| planning | 規劃中，正在寫合約 |
| plan_review | 計畫待你確認 |
| implementing | worker 實作中 |
| verifying | 專案閘門、需求檢查、review、驗收員逐條實際操作完成定義（〈驗收〉） |
| in_pr | PR 階段：看板會顯示每個環境「PR 已開，等驗證」或「已驗證」 |
| delivered | 任務已交付，等你確認收下（只有無專案任務） |
| blocked | 卡住。回報時要附原因（`reason`）：`decision` 要你決定（規格、PR 要拆、修不好、建議殺掉）；`permission` 有 agent 卡在權限確認，要你去按（附 terminal）；`dependency` 只是在等同專案的另一個需求完成（附那個需求的 id），你不用做任何事。沒有原因的舊需求當成 `decision` |
| done | 最後一個環境的 PR 已 merge（實驗的 done 代表留下來） |
| killed | 你決定殺掉（附理由） |
| cancelled | 重複或不再需要 |

卡住時沒有 agent 會空轉：負責人回報後就去處理其他需求，或待命不花 token，等你經由總管回覆。總管每次啟動都會先讀看板，主動告訴你有哪些需求在等你。

在等另一個需求的需求（`dependency`，例如因為 PR 大小上限拆成一串、一個等一個）不算在等你：看板寫「等 <需求>（它的階段），不需要你處理」，`/status` 和總管把它們另外列成一組。等的需求完成時，系統通知負責人可以繼續（送不到就存進 outbox，由總管轉告）；等的需求被殺掉或取消時，通知負責人和總管，這個需求改列回「卡住，需要你決定」。互相等待（A 等 B、B 等 A）或等自己會被 `req_update` 拒絕。

結果一律回到總管，負責人沒回報時也一樣：

- **只是進度的回報不打斷你**（`extensions/lib/progress.ts`）：需求或任務變成排隊中、規劃中、實作中、驗收中，或只是在等另一個需求時，不再用 `hc send` 叫醒總管，總管也就不會為它對你說一段話。這些進度記在看板上（`/status`、`/board`、總管輸入框上方都看得到），另外存進 `atrium-state/progress.jsonl`；總管下一次真的要回覆時（你說話了，或來了需要你的回報），會把這段期間的進度當成背景一起讀到（同一個需求只留最新一筆，最多 20 筆），畫面上不顯示，也不會逐條轉述。會立刻送到總管的只有需要你的事：計畫待確認、卡住要你決定或按權限、PR 開了或更新了、完成、取消、交付、負責人的回答。負責人和助理會被告知這類回報沒有通知你，要問你的事一律用 blocked（reason=decision）。
- **總管的 context 也有上限**（`extensions/owner-context.ts`）：總管跟負責人一樣，閒下來時 context 超過 `dispatcher.compactAtTokens`（預設 60000）就壓縮，摘要只留看板上沒有的事。
- **小變更可以不派 reviewer**（`extensions/lib/review-policy.ts`）：設了 `review.smallChangeLines` 之後，夠小、沒碰敏感路徑、測試沒被放寬的變更只由閘門和驗收員把關。預設關閉。reviewer 回報完成時，REVIEW.md 的結論和「必須修」幾條會記進 ledger（`type: "review"`），之後可以算 reviewer 實際找到多少問題，再決定門檻設多少。
- **總管和負責人怎麼對你說話**（`roles/dispatcher.md`、`roles/owner.md`）：第一句是結論或要你做的事；只講你需要知道或決定的；不寫終端編號、完整路徑、工具名稱；權限確認只說是誰、想做什麼、有沒有風險，完整指令在 `/asks` 看；「還在等你的事」不每則重複。
- **回報送不到時先存起來**：負責人和助理給總管的回報（`req_update` 等）用 `hc send` 送出；總管沒在跑、終端不見了或 `hc send` 失敗時，回報存進 `atrium-state/outbox.jsonl`，總管在跑時每分鐘取一次，用 `<atrium-outbox>` 補給自己再轉告你（`extensions/lib/outbox.ts`）。引擎模式照舊經由 `events.jsonl`，不存。給專案負責人的回報（驗收結果、等的需求結束了）先送看板記錄的負責人終端，送不到改送 `owner-<專案>`；都送不到才存，存的時候記下專案和需求，總管取出時系統先自動重送給 `owner-<專案>`，還是失敗才交給總管，並寫明原本是給哪個專案、哪個需求的負責人。負責人換人接手後，它一用 `req_update`、`req_define`、`worker_start` 等工具操作需求，看板的 owner 就改成它的終端。
- **看門狗**：總管每分鐘看一次進行中的需求（`extensions/lib/watchdog.ts`）。負責人的終端不見了、實作中的 worker 終端不見了又沒交 SUMMARY.md，或看板太久沒變化，就用 `<atrium-watchdog>` 告訴總管；卡住的需求只有一種會報：在等另一個需求（`dependency`）、那個需求已經結束，卻還是太久沒動（還在等的時候不報；等你決定或等權限的也不報）。發現之後，總管轉告你並建議下一步（重新 `owner_dispatch`、請負責人 `worker_start`、問負責人）。每個問題只報一次，看板有變化後才會再報；看板本身不會被改。門檻見上表的 `watchdog`。
  - **大家都閒著**：需求還在進行中，但負責人和它的 agent 都在等輸入（沒有人在工作，也沒有人停在權限確認），持續 `watchdog.idleMinutes` 分鐘。常見原因是回報沒送到，或負責人結束了一輪卻沒做下一步。這種情況看門狗先直接傳訊息給負責人（看一下成果接著做，或標成 blocked 並寫清楚在等什麼），不打擾你；兩倍時間後還是閒著，或訊息送不出去，才告訴總管。有 agent 在工作的需求不算閒著；它因為看板太久沒變化被報出來時，訊息會說「agent 還在工作中，可能只是做得久」。

### 一個需求花了多少時間、打斷你幾次

```bash
node --experimental-strip-types ~/.pi/atrium/scripts/req-friction.mjs <專案>/<需求 id> --replay
```

從這台機器的紀錄（`atrium-state/events.jsonl`、`atrium-state/flow/events.jsonl`、ledger）還原一個需求：全程多久、每種狀態合計多久、每次狀態改變時負責人寫的說明（為什麼卡住、為什麼退回去重做）、閘門沒過時停在哪條指令、每個階段多久、打斷你幾次、每一次是什麼（哪條權限規則、計畫、閘門指令、開 PR）、等你回答等了多久。`--replay` 會用現在的規則把每一次重讀一遍，寫出哪幾次現在不會再問。`--full` 在表格後面印出每一次插斷的完整指令（搭配 `--replay` 時只印現在還會問的），表格裡只有前 90 個字。`--budget N` 換一個預算數字來比（預設 3）。只讀不寫；紀錄在哪台機器，就要在那台跑。

會打斷你的地方一共這幾種：權限確認（permission-gate 的規則）、核准計畫或關卡、閘門／需求檢查／完整閘門的指令第一次執行或有新指令、開 PR（最後一個 PR 每次都問）、環境驗證（進 prod 前）、殺掉需求、流程的 hook 指令、專案自己寫的流程。其中閘門指令照上面「核准過的指令不再問」收斂；暫存資料夾的清理不問；其他的照舊，prod 的關卡沒有放寬。

### 驗收

閘門證明指令會過，reviewer 讀 diff，但「完成定義的每一條真的成立嗎」以前只有 worker 自己說。所以多了一個角色：**驗收員**（`pi-verifier`，終端名稱 `v-<需求 id>`）。

1. worker 交了 SUMMARY.md、review 過了之後，負責人在需求的 worktree 用 `verifier_start` 開驗收員。
2. 驗收員不能改程式。它先跑 `run_gate`，再把完成定義一條一條實際操作：API 和指令真的執行，畫面用 `webwright` 開瀏覽器點過、截圖。每一條都要有證據（指令和 exit code、輸出、截圖路徑、頁面文字），**驗不了就算 fail**。
3. 它用 `verify_report` 回報：記到看板（需求的 `acceptance`，含 commit）、寫 `.pi-task/VERIFY.md`、記一筆 ledger（`acceptance`），並自動通知負責人。
4. 沒過：負責人帶著 VERIFY.md 派 worker 修，修完再驗。連續 3 次沒過，負責人把需求改成 blocked 問你。
5. 過了：`open_pr` 才開得了 PR，而且只認**驗收時的那個 commit**；之後又有新 commit 就要重驗。PR 說明會附上驗收結果。流程裡沒有 PR 關卡的，`req_update done` 一樣要先驗收過。

- 預設每個專案都要驗收。專案設定 `"verify": { "required": false }` 可以關掉，PR 說明會寫「這個專案沒有開驗收」。這個設定只讀主 checkout 的那份，分支裡改了不算。
- `"verify": { "app": { "start": "bin/dev", "url": "http://localhost:3000" } }`：驗收員要怎麼啟動服務、開哪個網址。只開 `localhost` 或這裡設的網址。
- 驗收員的模型是 `PI_VERIFY_MODEL`，沒設就依序用 `PI_WORKER_MODEL`、`PI_REVIEW_MODEL`、`PI_OWNER_MODEL`。驗收是照合約實際操作，用 worker 的模型就夠，不用負責人或 reviewer 的貴模型。
- **測試被放寬會標出來**：被要求「讓檢查通過」的 agent，也可以靠刪測試、拿掉斷言、加 skip 讓它通過，閘門和驗收員看到的一樣是綠的。所以分支相對 base 刪掉測試檔、斷言變少或新加 skip / only 時，派驗收員和 reviewer 的任務訊息會寫「⚠ 測試可能被放寬」，要它們先看那部分；PR 說明多一段「測試變更」；這樣的分支開 staging PR 也一定跳確認視窗（`confirm.autoStagingPr` 不適用）。只是從 diff 數出來的提示，不是判定。worker 的規則也寫明不准這樣做。reviewer 先從 diff 自己判斷，最後才讀 worker 的 SUMMARY.md，當成要查證的說法。
- **自動偵測 merge**：總管每一輪看門狗也看停在 merge 關卡（`wait`）的需求，用專案的 PR 平台（預設 `gh`）查它的 PR（`extensions/lib/merge-watch.ts`）。PR 已經 merge：關卡由總管完成，PR 記上 `merged`，不再算「等你驗證」；後面沒有關卡了，需求就直接標記完成，等它的需求會被通知可以繼續，負責人收到訊息去移除 worktree 和分支；後面還有關卡（例如 merge 後的 `hook`），就通知負責人接著做。PR 被關掉沒有 merge，告訴總管一次，由你決定。總管不會為了這件事問你任何東西：專案寫的流程或 PR 外掛還沒核准、需求的流程在建立後改過（要 `req_realign`）、需求卡住（`blocked`）、查不到 PR 狀態（記在 ledger 的 `merge-watch-error`），都先不動，照舊由負責人處理。同一個需求最多每 5 分鐘查一次（`PI_ATRIUM_MERGE_CHECK_MS`，毫秒）。
- 看門狗也看驗收員：需求在驗收中、驗收員的終端不見了、而且還沒回報，就跟總管說（`verifier-gone`）。

### 專案設定

第一次在某個專案工作時，負責人會跟你確認後，寫在主 checkout 的 `.pi-task/project.json`，**在建立第一個需求之前**。專案自己有 commit `.pi/project.json` 的話，優先用那份。完全沒有設定檔就建立需求時，`req_update` 的結果會說明它假設了預設流程（staging → prod），請負責人先跟你確定設定。

```json
{
  "gate": { "commands": ["bundle exec rubocop", "bin/test-changed"], "timeoutSec": 900, "full": ["bin/rails test"] },
  "branchFrom": "main",
  "environments": [ { "name": "staging", "base": "staging" }, { "name": "prod", "base": "main" } ],
  "prLimit": { "maxLines": 400, "maxFiles": 20, "exclude": ["*.lock", "db/schema.rb"] }
}
```

- 需求分支從 `branchFrom`（遠端的 `origin/<branchFrom>`）分出去，所以 prod PR 只會包含這個需求的變更。
- `environments` 依序開 PR，前一個環境沒驗證就開不了下一個。
- `flow`（選填）：自訂關卡順序，見下一節。有 `flow` 時，環境由 `flow` 裡的 PR 關卡決定。
- `gate.commands` 是**每次**都跑的閘門：worker 交件前、驗收員開始前、開 PR 前（同一個 commit 已經全過就沿用，見〈閘門結果的沿用〉）。只放跑得快的。
- `gate.full`（選填，**預設沒有**）是完整閘門：太慢、不能每次跑的東西，例如大專案的全部測試。只在 `open_pr` 開 PR 或更新 PR 前跑，而且是每次都跑的閘門過了之後才跑；沒過就不開、不推。同一個 commit、同一組指令、乾淨的工作目錄已經過了，`gate.reuseMinutes` 內不重跑（例如 staging 和 prod 兩個 PR 是同一個 commit）。沒設就什麼都不多跑，完整的測試交給專案的 CI。逾時是 `gate.fullTimeoutSec`（預設 3600 秒）。指令跟其他閘門指令一樣要你核准一次（或跟著計畫一起核准），改了會再問。要手動跑：`run_gate` 加 `full=true`。例如：`"gate": { "commands": ["npm run lint", "npx jest --changedSince=$PI_ATRIUM_BASE"], "full": ["npm test"] }`。
- **只跑這次修改相關的部分**：閘門、需求檢查、完整閘門的每一條指令都會拿到兩個環境變數。`PI_ATRIUM_BASE` 是這個需求的分支要比較的對象（`origin/<branchFrom>`，沒有 remote 就是 `<branchFrom>`）；`PI_ATRIUM_CHANGED_LIST` 是一個檔案的路徑，裡面一行一個檔名，列出跟 base 比起來改過而且還存在的檔案（已 commit、未 commit、未追蹤的都算，刪掉的不列）。例如 `npx jest --changedSince=$PI_ATRIUM_BASE`、`xargs bin/test < $PI_ATRIUM_CHANGED_LIST`。pi-atrium 不替你挑測試，哪些算相關由專案自己的指令決定；不在 git checkout 裡或找不到 base 時不會設這兩個變數。把 `gate.commands` 縮到只跑相關的部分之後，「改這裡壞那裡」就只剩 `gate.full` 或 CI 抓得到。
- `preflight`（選填）：開工前要確認的環境，一條指令檢查一件事，例如 `["gh auth status", "bin/docker_bundle build"]`。需求第一次 `worker_start` 時，這些指令和 `gate.commands` 會在還沒改過的 worktree 各跑一次（**每一條都跑完，不會停在第一個失敗**），需求自己的檢查不跑（還沒實作本來就不會過）。有沒過的就不啟動 worker，負責人會把全部失敗的項目一次回報給你。這時還沒人改過程式，所以失敗的是環境（憑證過期、映像建不起來）或閘門本身（在 base 分支上本來就是紅的）。你處理好之後負責人再派一次，會重跑；你決定沒過也照樣開工時，負責人用 `skipPreflight` 帶上你的原話，系統會記錄並通知你。指令要你核准一次（跟閘門指令一樣）。逾時是 `preflightTimeoutSec`（每條預設 900 秒）。過了或跳過之後，同一個需求不會再跑。
- **核准過的指令不再問**：閘門、需求檢查、完整閘門的核准是一條一條指令記的（`atrium-state/gate-approved-commands.json`）。整組指令都核准過，就直接跑：調整順序、拿掉指令、重複、多打的空白、改逾時都不會再問；需求的檢查如果就是專案閘門核准過的指令也不問。有沒核准過的指令才問一次，視窗裡會標出哪幾條「已核准過」。**參數不同就是另一條指令**，會問：改了參數會做什麼，這裡讀不出來。跟著計畫核准的指令只對那個需求有效，而且照計畫的政策經過確認紀錄；只有你在視窗裡按過同意的，才算整個專案核准過。
- `prLimit` 用 `git diff --numstat` 計算，跟 GitHub 上看到的一樣；lockfile、schema、snapshot 預設不計，**測試檔預設也不計**（要算就在 `prLimit` 加 `"countTests": true`）。專案沒寫的項目用 `atrium.json` 的 `prLimit`（全域預設，見〈設定〉）。超過上限不開 PR，負責人會提議拆成幾個小需求。
- `.pi-task/` 會加進 `.git/info/exclude`，客戶 repo 不會多出任何檔案。
- `worktreeFiles`（選填）：每個新 worktree 需要、但 git 不會帶過去的檔案。`req_worktree` 建好 worktree 後，從主 checkout 複製（`copy`）或做成連結（`link`，給大資料夾共用），agent 不用自己下 `cp ../shop/.env .`（指令裡有 `.env` 會跳確認）。只收 git 忽略的檔案（`git check-ignore`）、主 checkout 裡的相對路徑，不能用 `..`、`.git`、`.pi-task`；worktree 裡已經有的不覆蓋。例如 `"worktreeFiles": { "copy": [".env", "config/master.key"], "link": ["node_modules"] }`。agent 讀機密檔的內容照樣要確認。引擎模式下 worktree 是在沙箱外建的，這一步不會做。
- `allowCommands`（選填）：這個專案裡不用再確認的指令，見〈確認閘會攔什麼〉的〈worktree 裡的日常動作〉。
- `verify`（選填）：驗收要不要開、怎麼啟動服務，見〈驗收〉。

### 流程（關卡）

每個專案、每家企業的上線流程都不一樣，所以需求要經過哪些關卡可以自己排。沒寫 `flow` 時，預設是 `environments` 推出來的：

```
開 staging PR → 你驗證 staging → 開 prod PR → prod merge
```

自訂的例子：先核准計畫，只開一個 PR 到 main，開 PR 前通知 QA，merge 後才算完成：

```json
"flow": [
  { "type": "approve", "label": "計畫" },
  { "type": "implement" },
  { "type": "gate" },
  { "type": "hook", "run": "bin/notify-qa \"$PI_ATRIUM_REQ\"" },
  { "type": "pr", "name": "prod", "base": "main", "maxLines": 800 },
  { "type": "wait", "for": "merged", "pr": "prod" }
]
```

| 關卡 | 誰完成 | 怎麼完成 |
| --- | --- | --- |
| `approve` | 你 | 跟總管說同意，`stage_approve` 記下；只有下一個 PR 是最後一個 PR 時才再跳確認視窗（〈確認次數〉） |
| `implement` | 負責人 | worker commit 後，`stage_done`；這個關卡之前的關卡沒完成，不能建 worktree 開工 |
| `gate` | 負責人 | `stage_done` 跑專案閘門和需求檢查，全過才算 |
| `hook` | 負責人 | `stage_done` 由 pi-atrium 在 worktree 執行 `run`；環境變數有 `PI_ATRIUM_PROJECT`、`PI_ATRIUM_REQ`、`PI_ATRIUM_TITLE`、`PI_ATRIUM_BRANCH`、`PI_ATRIUM_STAGE`、`PI_ATRIUM_PRS`（JSON） |
| `pr` | 負責人 | `open_pr`（env=name）。最後一個 PR 每次都要你核准 push；之前的 PR 在計畫已核准時直接開（〈確認次數〉）；`maxLines` / `maxFiles` 可以覆蓋專案上限 |
| `verify` | 你 | 跟總管說驗證通過，`req_verify` 記下；只有下一個 PR 是最後一個 PR 時才再跳確認視窗 |
| `wait` | 負責人（或總管自動） | `stage_done` 檢查 PR 是否 merge（目前只支援 `"for": "merged"`）；總管也會自己查，見下面的「自動偵測 merge」 |

- 關卡一定依序完成；`id` 可以省略，會自動產生。
- **流程在需求建立之後改了**（改了 `environments` 或 `flow`）：進行中的需求記著它建立時的流程，不會自己換。`req_update`、`stage_done`、`open_pr`、`stage_approve`、`req_verify`、`board` 會說明需求記錄的流程和專案現在的流程哪裡不同；除了 `req_update` 照常記下狀態，其他都先停下來。負責人用 `req_realign` 把需求移到現在的流程，不用殺掉重建：已完成、新流程也有的關卡（`id` 和類型都相同）保留，連同紀錄；需求指到新流程第一個還沒完成的關卡；計畫的核准保留。你的關卡（`approve`、`verify`）不會因為搬移而算完成。新流程拿掉的環境如果還有開著的 PR，或你已經驗證過，會拒絕並說明原因。搬移記在需求的歷程和 `ledger/`（`flow-realign`），總管會告訴你。寫在設定裡的 `flow` 一樣要你先核准才會用。
- 寫錯或不認得的欄位會直接報錯，不會默默忽略。
- PR 平台見下一節。工單系統（Jira、Linear）、外部 reviewer 核准、部署檢查、release 分支、企業預設之後會加進來。

### PR 平台

`open_pr` 開 PR、`stage_done` / `req_update done` 查 merge 狀態，都透過 PR 外掛。內建四個，沒設定時依 origin remote 的網域判斷：

| provider | 平台 | 認證 |
| --- | --- | --- |
| `github` | github.com、GitHub Enterprise | `gh auth login` |
| `gitlab` | gitlab.com、自架 GitLab | `glab auth login` |
| `bitbucket` | Bitbucket Cloud（bitbucket.org） | `~/.pi/atrium-credentials.env`：`BITBUCKET_EMAIL`、`BITBUCKET_API_TOKEN` |
| `bitbucket-dc` | Bitbucket Data Center / Server | `~/.pi/atrium-credentials.env`：`BITBUCKET_DC_TOKEN` |

判斷不出來（例如公司自架的網域）時，在專案設定指定：

```json
"provider": { "name": "bitbucket-dc", "url": "https://bitbucket.example.com" }
```

**自己的外掛**：放一個可執行檔在 `~/.pi/atrium-plugins/pr/<名稱>`，專案設定寫 `"provider": "<名稱>"`。介面：

- 執行 `<外掛> create_pr` 或 `<外掛> pr_status`，stdin 是一個 JSON 物件，stdout 回一個 JSON 物件，成功 exit 0，失敗時原因寫在 stderr
- `create_pr` 收到 `{ dir, remote, base, head, title, body, options }`，回 `{ "url": "..." }`
- `pr_status` 收到 `{ dir, remote, url, options }`，回 `{ "state": "OPEN" | "MERGED" | "CLOSED" }`
- `options` 是專案設定裡的 provider（例如 `url`）

內建外掛的寫法可以參考 `plugins/pr/`。

## 角色

**每個 agent 在 pi 裡顯示自己的狀態**（`extensions/role-views.ts`）：
- 輸入框上方：負責人列出這個專案進行中的需求、各自的階段，和正在做它的 agent 與狀態（工作中、待命、等你核准），最後是在跑的研究員；總管列出在等你的事，等你核准的權限放最前面並提示 `/asks`，其他每類寫數量和前幾筆；worker、reviewer、驗收員列出需求的完成定義，有驗收結果時逐條標 ✓、✗；研究員列出它在回答的問題（`research_start` 寫在 `.pi-task/research/<id>/QUESTION.md`）。
- 終端機標題：角色、在做什麼和數量，例如 `負責人 · shop · 2 進行中`、`總管 · 3 件等你`、`worker · 20261216-cart`，在分頁和別的視窗一眼分得出來。
- 負責人的 footer：進行中的需求數、等你核准的 agent 數，以及 context 離自動壓縮門檻（`owner.compactAtTokens`）還多遠。花費和 context 百分比 pi 自己的 footer 就有。
- 對話裡的 pi-atrium 工具呼叫（`extensions/tool-views.ts`）：每個角色都一樣，呼叫那一行寫出它在做什麼（`agent_send → q-…：訊息`、`req_update <id> → implementing`、`verify_report 沒過，2/3 條成立`），結果只顯示前 3 行並寫出還有幾行，展開（pi 的展開鍵）才看全部；`verify_report` 逐條列出完成定義的 ✓、✗；錯誤和被擋下的結果用不同顏色。其他工具照 pi 原本的樣子。
- session 開始、每跑完一輪、以及每 15 秒更新一次（`PI_ATRIUM_VIEW_MS` 可改，`0` 只在前兩種時候更新）；沒有東西可列就不顯示。

**貴的模型只做判斷。** 負責人通常用最貴的模型，而且一個專案從頭到尾都是同一個 session，所以讀進來的每個檔案之後每一輪都要再付一次。分工是：負責人寫合約、看證據決定過不過、決定上線或殺掉、回答總管；讀程式碼和跑指令交給研究員，寫程式交給 worker（機械性的用 fast），逐條驗證交給驗收員，看 diff 交給 reviewer。研究員和驗收員沒設模型時用 worker 的模型，不會退回負責人的。負責人只讀這些 agent 交回來的報告（ANSWER.md、SUMMARY.md、VERIFY.md、REVIEW.md），報告都要求簡短、用檔案:行號指位置。它的 context 超過 `owner.compactAtTokens` 就會自動壓縮。reviewer 建議還是用強的模型：找出不明顯的 bug 是少數真正需要它的工作。

| 角色 | 啟動 | 模型 | 可以做的事 |
| --- | --- | --- | --- |
| 總管 | `pi-dispatcher` | `PI_DISPATCHER_MODEL` | 讀所有專案（`read`、`grep`、`find`、`ls`）、啟動或交派負責人（`owner_dispatch`）、開無專案任務（`task_start`）、轉達（`agent_send`）、看有哪些 agent（`terminals`）、查看板和指標、記錄你確認的驗證（`req_verify`）和核准（`stage_approve`）、收下（`task_accept`）與殺掉（`req_kill`）。沒有 bash、edit、write：不改檔、不執行指令 |
| 負責人 | `pi-owner`（總管啟動） | `PI_OWNER_MODEL` | 寫合約（`req_define`）、建 worktree（`req_worktree`）、在需求的 worktree 派 worker 和 reviewer（`worker_start`、`reviewer_start`）、開 PR（`open_pr`）、記錄做不到的事、提案記憶。沒有 bash、edit；讀檔用 `read`、`grep`、`find`、`ls`，只寫 `.pi-task/` |
| worker | `pi-worker` | `PI_WORKER_MODEL` | 在需求的 worktree 實作並 commit，記憶唯讀。只在看板記錄的需求 worktree（看板記錄的需求分支）啟動，在主 checkout 或其他分支上拒絕啟動（reviewer 也一樣）。完成、卡住或提問用 `owner_report` 回報：送到需求現在的負責人（看板的 `owner`，送不到改 `owner-<專案>`，都送不到進 outbox 自動重送），負責人換人也收得到 |
| fast worker | `pi-worker --fast`（負責人用 `worker_start` 的 `tier=fast`） | `PI_FAST_MODEL` | 同上，用便宜模型。負責人依合約選：機械性的工作（文件、補測試、照既有模式的小改動）用 fast，其他用一般模型；沒寫 tier 時沿用這個需求上次的。fast worker 驗收連續 2 輪沒過，下一次 `worker_start` 自動換成一般模型；換模型時會先結束正在跑的 worker（`hc kill`），再用交接重開，worktree 的檔案和 commit 都還在（ledger 記成 `worker-tier-switch`）。看板記下目前的模型（`workerTier`） |
| reviewer | `pi-reviewer` | `PI_REVIEW_MODEL` | 唯讀，只寫 `.pi-task/REVIEW.md` |
| 驗收員 | `pi-verifier`（負責人用 `verifier_start` 啟動） | `PI_VERIFY_MODEL` | 不能改程式；跑閘門、實際操作每一條完成定義、用 `verify_report` 回報，只寫 `.pi-task/` 底下（VERIFY.md、截圖）。見〈驗收〉 |
| 研究員 | `pi-researcher`（負責人用 `research_start` 啟動，終端 `q-<id>`） | `PI_RESEARCH_MODEL`（沒設依序用 `PI_WORKER_MODEL`、`PI_OWNER_MODEL`） | 替負責人讀程式碼和跑指令：要讀很多檔案、找東西在哪、要跑指令才答得出來的專案問題，以及寫合約前的影響範圍報告（id 以 `-scope` 結尾）。負責人只讀它的 ANSWER.md，不自己掃程式碼。在專案的**主 checkout** 跑（看得到專案層的 skill 和 MCP），不開需求、不建 worktree；bash 只能讀（git 只讀、不用指令寫檔、不裝套件），只寫 `.pi-task/research/<id>/`，答案寫成 ANSWER.md，用 `research_report` 回報負責人 |
| 助理 | `pi-assistant`（總管啟動） | `PI_ASSISTANT_MODEL` | 無專案任務：在任務資料夾裡讀寫、執行指令，交付 RESULT.md。不能碰專案的需求和 PR |
| 管理員 | `pi-admin`（總管啟動，先經你確認） | `PI_ADMIN_MODEL` | 全域設定與 skills。每個寫入（附 diff）和每個非唯讀指令都要你核准，改之前自動備份 |

直接執行 `pi` 是 solo 模式：只套用權限確認閘、記憶和紀錄，沒有角色限制。

### Prompt cache

pi 會依各家 API 自己放 cache 標記（Anthropic、Bedrock 上的 Claude、OpenRouter、OpenAI），pi-atrium 只管兩件事：

- **每個角色的 cache 存活時間**：啟動腳本依角色設定 `PI_CACHE_RETENTION`。負責人預設 `long`（Claude 1 小時，OpenAI 24 小時或 30 分鐘）：它常常等 worker、reviewer 超過 5 分鐘，用預設的 5 分鐘時每次被叫醒都要把整個 context 重新寫進 cache。其他角色用 pi 的預設 `short`：它們一輪接一輪，5 分鐘夠用，`long` 的寫入比較貴（Claude 是輸入價的 2 倍，`short` 是 1.25 倍）。要改就在 atrium.env 加 `PI_<角色>_CACHE_RETENTION`，值是 `short` 或 `long`，例如 `export PI_OWNER_CACHE_RETENTION='short'`、`export PI_DISPATCHER_CACHE_RETENTION='long'`。順序：`PI_<角色>_CACHE_RETENTION`，再來是你自己設的 `PI_CACHE_RETENTION`，最後是角色的預設；其他值會警告並略過。某個角色啟動的 agent 不會繼承它的設定。
- **閒置時續 cache**：pi 的 `cacheWarming`（預設 `idle`）只替目錄裡寫了 cache 存活時間（`promptCache`）的模型續 cache，而 pi 的目錄只有 Anthropic 直連的 Claude 有寫，Bedrock 和 OpenRouter 上的 Claude 沒有。`install.sh` 看到 atrium.env 的模型裡有這種，會列出來，問過之後在 `~/.pi/agent/models.json` 的 `providers.<provider>.modelOverrides.<模型 ID>` 補上 `"promptCache": { "short": 300, "long": 3600 }`（`--yes` 直接補）。已經有 `promptCache` 的不動，檔案其他內容保留；讀不懂 models.json 就不改。Bedrock 的 application inference profile（ARN）看不出是哪個模型，不會補。

想看 cache 有沒有命中：在 `~/.pi/agent/settings.json` 設 `"notices": { "cacheMisses": true, "cacheWarming": true }`，大部分 prompt 被重算時、續 cache 花了多少都會提示；`/session` 看下一次續不續。會讓 cache 失效的事：中途換模型、改 system prompt 或工具（pi-atrium 的角色和記憶只用 pi 的 prompt sections 補差異，不會每輪變）、壓縮（`owner.compactAtTokens` 不要設太低）。

### agent 的名字

每個 agent 顯示成「角色 - 人名 · 在做的事 (終端 id)」，例如 `worker - Mina · space-on-demand (t3p)`、`owner - Ada · pi-atrium (t2b)`、`dispatcher - Kai (t1j)`。Agents 樹裡掛在專案或需求底下的不寫在做的事（`owner - Ada (t2b)`、`worker - Mina (t3p)`），因為樹已經標出它屬於哪個專案、哪個需求；Others 裡的和 pane 名稱、訊息照舊寫完整。

- **怎麼來**：由 herdr terminal 名稱算出來（`herdr-mods/pi-atrium/names.js`，mod 和擴充共用同一份）。角色看名稱開頭（`owner-` owner、`w-` worker、`r-` reviewer、`v-` verifier、`q-` researcher、`a-` assistant、`admin-` admin、`dispatcher`）；在做的事是專案名（負責人）或去掉日期的需求 id；人名記在一份登記（`~/.pi/atrium-state/agent-names.json`，terminal 名稱去掉 office 前綴 → 人名）：每個 agent 啟動時（或 pi-atrium 第一次在訊息裡提到它時）登記，取它自己 terminal 名稱的雜湊對到的名字；登記裡已經有人用，就加一個由它自己名稱決定的字母（`Mina K`），字母用完再加數字。登記只增不改：terminal 結束、需求關掉都保留，重開就拿回原名，其他 agent 出現或結束也不會改到任何人的名字，登記裡也沒有兩個同名。代價是用過的名字不會釋出，一百個左右的 agent 之後，新的多半帶字母；想重來就刪掉這個檔案（之後的 agent 重新登記，名字可能變）。檔案讀不到（例如權限不足）、是空的或不是 JSON 物件時，pi-atrium 不會覆蓋它，也不會把它搬開。在你修好或刪掉檔案之前，所有 agent 都只顯示角色和在做的事，也不會登記新的名字；檔案裡原本的名字不會遺失，修好後就恢復。還沒登記的 agent 只顯示角色和在做的事（`worker · add-cart (t3p)`）。Herdr App 的 mod 只讀這份登記，所以畫面和訊息的名字一致。
- **在哪裡看得到**：Herdr App 的 Agents 樹、釘選總管區的標題、Changes 「問 agent」的清單、Needs you 的權限確認；pi-atrium 開的 agent 的 pane 名稱（你自己命名、或清掉過名稱的 pane 不會被改）；pi 狀態列；`owner_report` 的開頭、權限確認的細節、看門狗、outbox 補送和 `verify_report` 的通知。
- **跟終端 id 的對應**：括號裡就是 herdr 的終端 id。herdr 自己發的通知（`<hc from="t2b owner-…">`、`t3p w-… is blocked`）和 `hc read`、`hc send` 仍用終端 id 和 terminal 名稱；名字只是顯示用，定址、ledger、看板、outbox 的機器欄位都照舊存終端位址（outbox 多一個 `name`）。看門狗和補送訊息裡名字後面括的是 terminal 名稱（例如 `owner - Ada · shop（owner-shop）`）。

## 安全性

### 用 Bedrock 時最重要的一件事：agent 只拿得到 Bedrock 權限

用 Bedrock 時，pi 用 `atrium.env` 裡的 `AWS_PROFILE` 呼叫模型。agent 執行的指令拿不到 `AWS_*` 環境變數（見下一節），但讀得到 `~/.aws`，用 `aws --profile <名稱>` 就能用同一個 profile。確認閘是用 regex 比對指令，擋得住模型犯錯，擋不住刻意繞過（例如把指令寫進腳本再執行）。真正的防線是讓這個 profile 只能呼叫模型：

1. 在 IAM Identity Center 建一個 permission set（或一個 IAM role），只掛 `aws/bedrock-only-policy.json`
2. 在 `~/.aws/config` 建一個專用 profile（例如 `pi-bedrock`）指向它
3. `./install.sh --reconfigure`，AWS profile 填 `pi-bedrock`

安裝結束時會顯示 agent 實際用的 AWS 身分，請確認不是你平常的管理員帳號。混用 provider 時，只要有一個角色的模型是 `amazon-bedrock/…`，也一樣會問 profile、顯示這個身分。

### agent 執行的指令只拿得到清單裡的環境變數

bash 工具執行的指令，和你在 pi 裡打的 `!`、`!!` 指令，不會整包繼承 pi 的環境變數，只拿得到清單裡的，其他全部拿掉。引擎模式和非引擎模式都一樣（`extensions/shell-env.ts`、`extensions/lib/shell-env.ts`）。

內建清單裡的每一項都不含 secret，而且少了會讓東西壞掉：

| 變數 | 為什麼要留 |
| --- | --- |
| `HOME`、`PATH`、`USER`、`LOGNAME`、`SHELL`、`PWD`、`TMPDIR`、`TEMP`、`TMP` | 幾乎每個程式都要：你是誰、在哪裡、程式和暫存檔放哪 |
| `TERM`、`COLORTERM`、`LANG`、`LANGUAGE`、`LC_*`、`TZ` | 輸出格式、排序、日期、中文檔名 |
| `PI_SESSION_ID`、`PI_SESSION_FILE`、`PI_PROVIDER`、`PI_MODEL`、`PI_REASONING_LEVEL`、`PI_CODING_AGENT_DIR` | pi 自己交給 bash 工具的 session 和模型資訊（pi 告訴模型可以讀）；從指令啟動的 pi 讀同一份設定 |
| `PI_ATRIUM_*` | pi-atrium 的資料夾、角色、office、引擎模式、hook 的需求資訊，都不含 secret。`PI_ATRIUM_ENGINE_TOKEN`（誤放的 token）、`PI_ATRIUM_CREDENTIALS` 會因為名稱被拿掉 |
| `HC_*`、`HERDR_*`、`XDG_*` | `hc send`（worker、reviewer 回報）要知道自己的終端機和 socket；程式找設定檔的位置 |
| `GIT_CONFIG_COUNT`、`GIT_CONFIG_KEY_<n>`、`GIT_CONFIG_VALUE_<n>` | 引擎模式推送的第二層（見〈引擎模式〉）。你自己用這些變數設的 git 設定照樣傳下去，但含憑證的那幾筆（`http.extraHeader`、`credential.*`、網址帶 `帳號:密碼@`）會拿掉 |

- 名稱含 `KEY`、`TOKEN`、`SECRET`、`PASSWORD`、`CREDENTIAL`、`AUTH`（不分大小寫，另外也擋 `PASSWD`）的一律不放行，加進清單也一樣；`AWS_*` 也一律不放行。所以 `AWS_SECRET_ACCESS_KEY`、`AWS_PROFILE`、`SSH_AUTH_SOCK`、`GH_TOKEN`、`GITHUB_TOKEN`、各 provider 的 `*_API_KEY` 都到不了指令。唯一的例外是 `GIT_CONFIG_KEY_<n>`：這裡的 KEY 是 git 的「設定名稱」，裝的是第二層，所以改成逐筆檢查內容（有測試）。
- 要多放行：`atrium.json` 的 `shellEnv.allow`，或環境變數 `PI_ATRIUM_SHELL_ENV_ALLOW`。例如公司網路要經過 proxy 時加 `HTTPS_PROXY`、`NO_PROXY`（proxy 網址裡有帳號密碼的話，就等於交給 agent）。上面那些字樣、`AWS_*`，以及會把 `AWS_*` 一起包進來的 `A*`、`AW*`、`AWS*` 會被拒絕：跟其他寫錯的設定一樣，設定檔整份先不採用、環境變數只有那一項不採用，每個 agent 啟動時顯示錯誤。
- 影響：agent 的 git 走 ssh 時用不到 ssh-agent；`gh`、`aws` 這類 CLI 讀不到環境變數裡的 token（讀設定檔的照常可以，見下面）。`open_pr` 和流程的 `hook` 由 pi-atrium 自己執行，不受影響。透過 herdr 啟動的 agent（`hc run … pi-worker`）環境來自 herdr 的伺服器和 `atrium.env`，也不受影響。

**擋得住**：`env`、`printenv`、`node -e 'console.log(process.env)'`、`sh -c env`，以及程式或 log 意外把環境變數裡的 secret 印出來。

**擋不住。沒有保證，以下只是舉例，不是完整清單**：

- `ps -E`：同一個 OS 使用者的程序，讀得到其他程序**啟動時**的環境變數，包括 pi 自己和它的父程序。pi 啟動之後才拿掉也一樣讀得到。
- `launchctl getenv SSH_AUTH_SOCK`：就算沒傳下去，也找得回 ssh-agent 的 socket，而且是活的。
- 讀檔：`~/.aws`、`~/.config/gh`、pi 的 `auth.json`（`~/.pi/agent/auth.json`）。確認閘只對其中一部分的讀取跳確認，而且只看字面。

引擎模式下，沙箱另外擋住其中幾項：`ps` 在沙箱裡不能執行、`launchctl getenv` 拿不到、`~/.aws` 和 `~/.config/gh` 讀不到。但其他程序的環境變數仍讀得到（用 `sysctl` 的 `KERN_PROCARGS2`，例如 python），`auth.json` 也讀得到（pi 要用），見〈引擎模式的沙箱〉。

所以 **secret 要你自己從 shell 的 rc 檔（`~/.zshrc`、`~/.zprofile`、`~/.bash_profile`…）和 launchd 的環境（`launchctl setenv`）移走**：pi 和它的祖先程序（終端機、herdr、atrium）啟動時如果就帶著 secret，`ps -E` 讀得到，這一層幫不上忙。provider 的登入請用 pi 的 `/login`（存在 `auth.json`，仍然讀得到，但不會出現在每個程序的環境裡），或用有花費上限、只給 pi 用的專用 key。

### 確認閘會攔什麼

| 類別 | 例子 |
| --- | --- |
| 刪除與覆寫 | `rm -r`（也認得 `"rm" -rf`、`r\m -rf`、`{rm,-rf,x}`、`rm x -rf`、`rm --rec`；`rm` 的選項位置有變數、`$(…)` 或反引號（`rm $f`、`rm $(echo -rf) x`）或 `rm$IFS…` 看不出有沒有 `-r`，也問；指令裡有註解、`$'…'` 這類看不準的寫法時，另外把引號和反斜線拿掉、解開 `$'…'` 再看一次）、`git reset --hard`、`git clean -f`、`git branch -D` |
| 對外動作 | `git push`、`gh pr merge`、`gh api -X POST`、`gh gist` |
| 機密 | `.env`、`config/master.key`、`rails credentials:show`、`~/.aws`、`~/.ssh`、Keychain；別的程式的 `printenv`（`docker compose run web printenv`）。bash 工具自己的 `env`、`env \| …`、`printenv [名稱]` 不問，見下面 |
| 雲端與基礎設施 | `aws`（`sts get-caller-identity` 除外）、`gcloud`、`az`、`kubectl apply/delete`、`terraform apply` |
| 資料外傳 | `curl -d/-F/-T/-X POST`、`scp`、`rsync` 到遠端、`nc`、`ngrok` |
| 其他機器 | `ssh`、`hc run/exec --on`、`hc machine add` |
| production | `RAILS_ENV=production`、`kamal deploy`、破壞性資料庫指令 |
| 代為核准 | `hc keys`、`hc send --force` |
| 改安全機制本身 | 改 `~/.pi/atrium`、`~/.pi/agent`、核准紀錄、需求看板、確認紀錄（`flow/`）、herdr 設定、`pi install/remove`（全域設定只有管理員能改，而且每次都要你核准） |

這幾種寫法不算命中：

- **導向 `/dev/null` 或檔案描述元不算寫入**：`ls ~/.pi/atrium 2>/dev/null`、`cat ~/.config/herdr-app/layouts/main.json 2>&1 | head` 只是讀，不問。`>` 後面是其他東西（路徑、變數、`/dev/null` 後面還接字）照舊算寫入：`cmd 2> ~/.pi/atrium.json`、`cmd &> ~/.pi/board/x`、`cp a ~/.pi/atrium/x 2>/dev/null` 都照問。
- **ssh 只算真的執行的 ssh**（`hc-remote`，`extensions/lib/rules.ts`）：`ssh` 是某個指令的程式（`ssh host`、`/usr/bin/ssh`），或在不把參數當文字的程式的參數、選項值裡（`git -c core.sshCommand=ssh`、`rsync -e ssh`、`--rsh=ssh`、`trap 'ssh …'`）才問；檔名裡的 ssh（`chmod +x test/no-real-remote-ssh`）、搜尋或訊息裡的文字（`grep 'ssh host'`、`git commit -m "… ssh …"`）不問。只當文字的只有 `echo`、`printf`、`grep`、`cat`、`head`、`tail`、`wc`、`ls`、`stat`、`test` 和 `git commit/log/show/status/diff/tag/shortlog`（帶 `--output` / `-o` 寫檔時不算，`git log --format='ssh host' --output=x.sh` 照問）；參數是檔名的（`chmod`、`cp`、`mv`、`shellcheck`、`git add`…）只有 `ssh` 這個字才問；其他程式、帶路徑的程式（`.pi-task/tmp/echo`，`/bin`、`/usr/bin` 除外）參數裡有 ssh 就問（`rg --pre ssh`、`git grep -O'ssh …'`、`man -P`、`sort --compress-program=ssh`、`sed 's.^.ssh host;.'`）。整行看不準時照舊問：變數、`$(…)`、反引號、here-document、註解、`$'…'`、`$[`、反斜線換行、大括號、萬用字元、管線或導向到檔案、程式前面接 `env` / `timeout` / 變數設定、同一行改 PATH（`printf -v PATH`、`[[ PATH=1 -eq 1 ]]`、`export PATH=…`）或 `alias`、`hash`、函式定義，或 shell、`xargs`、`eval`、`find`、`python`、`node`、`perl`、`cd` 這類會執行文字的程式（`env ssh`、`xargs ssh`、`bash -c 'ssh …'`、`GIT_SSH_COMMAND="ssh …" git fetch`、`ssh $H`）。
- **列出環境變數**：bash 工具只拿得到清單裡的環境變數（見〈agent 執行的指令只拿得到清單裡的環境變數〉），所以單獨的 `env`、`env | …`、直接執行的 `printenv [名稱…]` 不問，ledger 記 `auto-allowed`、`by: "context"`、原因 `secrets:env-listing`。條件是這個 session 的 bash 工具確實是 `extensions/shell-env.ts` 註冊的那個（確認閘每次都查；所有角色、引擎模式和非引擎模式都是）；不是的話（只載入確認閘、別的 extension 換掉了 bash）照舊問。旁邊有機密檔（`env | grep X; cat .env`）、印的是別的程式的環境（`docker … printenv`、`ssh host printenv`、`echo printenv | sh`）、有導向、`$(…)` 或 here-document，都照舊問。

確認閘問或擋 bash 指令時，ledger 除了 `detail`（指令前 300 字）還會記 `match`：規則實際比對到的那一段（最多 120 字；`git push`、引擎寫入指令這類不是 regex 的規則沒有），誤判時可以直接看出是哪幾個字命中。

**直接擋下、不跳確認的**（不管有沒有引擎模式，你核准也不行；ledger 記 `decision: "blocked"`）：

- **指令裡有 bash 不當空白的空白字元**（`\r`、NBSP、`\u2028`…，規則 `odd-blank`）：規則看不準這種指令。以前這種指令會讓引擎寫入的判讀無限遞迴、工具直接失敗而且沒有紀錄；現在明確擋下並記進 ledger。流程的 hook 指令有這些字元也不執行。

- **引擎介面的寫入指令**：`pi-atrium`（任何路徑，或 `node …/engine-cli.ts`）加上 `decide`、`answer`、`dispatch`、`report`、`engine pair`。這些是你或 atrium 才能下的決定，agent 執行就等於冒用你。**只擋字面寫法**：判斷方式跟 `git push` 一樣，字面比對或解析器命中就擋，所以 `bash -c 'pi-atrium decide …'`、`echo id | xargs pi-atrium dispatch --id`、`env X=1 pi-atrium report …` 這些包裝都擋；`pi-atrium status`、`engine info`、`board`、`req get` 這些唯讀指令照常可以用。下面這些寫法確認閘放行，兩種模式都一樣（以下只是已實測過的類型舉例，**不是完整清單**；非引擎模式沒有保證，引擎模式下這些指令在沙箱裡執行，讀不到也換不掉 token 雜湊檔，見〈引擎模式的沙箱〉）：
  - 全域選項插在子指令前面：`pi-atrium --protocol 1 answer …`；
  - 大小寫變體：`PI-ATRIUM answer …`、`Pi-Atrium decide …`（macOS 照樣找得到程式）；
  - 變數或執行時才組出來的名稱：`p=pi-atrium; $p answer …`、`$(echo pi-atrium) answer …`、`pi-atrium $(echo answer) …`；
  - 萬用字元：`~/.local/bin/pi-atri?m answer …`、`…/bin/pi-at*um answer …`。
- **引擎的 token 雜湊檔**（`<PI_ATRIUM_DATA>/engine-auth/`，沒設定時 `~/.pi/engine-auth/`）：**bash 只擋字面的 `engine-auth`**（指令裡出現它的路徑，或 `engine-auth` 這個路徑名稱）。這些寫法確認閘放行（以下只是已實測過的類型舉例，**不是完整清單**；非引擎模式沒有保證，引擎模式下沙箱讓 agent 讀不到也改不了這個資料夾，見〈引擎模式的沙箱〉）：大小寫變體（`cat <DATA>/ENGINE-AUTH/token.sha256`）、用反斜線或空引號拆開（`eng\ine-auth`、`engine-au''th`）、萬用字元（`cat ../../d*/e*/t*`）；更多例子見下面「目前都沒有保證」。read / grep / find / ls / write / edit 是另一回事，真的有擋（見下一點）。管理員：字面路徑的讀寫都擋，write、edit 換個名字也擋；但管理員的 read、grep、find、ls 不照下一點的方式比對，透過 symlink（`dd/engine-auth`）或大小寫變體（`ENGINE-AUTH`）目前放行。裡面只有 atrium 配對 token 的 sha256（`token.sha256`，目錄 0700、檔案 0600），token 本身不存。**沒有 unpair**：token 遺失時，唯一的復原方式是你在終端機手動刪掉 `token.sha256`，再讓 atrium 重新 `pi-atrium engine pair`（見 [docs/engine-protocol.md](docs/engine-protocol.md)〈配對〉）。
- **換個名字也一樣擋，只限工具**（S4b f1；負責人、助理這些 agent，管理員見上一點）：read、write、edit、grep、find、ls 先把路徑換成真正的位置（跟著 symlink 走；檔案還不存在時，用最近一層存在的上層目錄），再不分大小寫比對，所以 `ln -s <DATA> dd` 之後的 `dd/engine-auth/…`、macOS 上的 `ENGINE-AUTH`、從專案寫 `../../data/engine-auth/…` 都直接擋，不跳確認。確認紀錄、看板、狀態資料夾和專案記憶的寫入也照這個方式比對（只會比以前擋得多）。**bash 不是這樣**：bash 只看字面，所以上一點和下一點舉的繞法例子都擋不到，而且那些例子不是完整清單。
- **確認閘和推送的第二層擋不住刻意的繞道；引擎模式下的保證來自沙箱**：pi 不在沙箱裡時（非引擎模式），同一個 OS 使用者的 agent 可以用 bash 換掉或讀到 `token.sha256`，也可以拆掉推送的第二層，**沒有保證**。以下只是已實測過的類型舉例，**不是完整清單**（每一輪驗收都多找到一種，本來就列舉不完）。引擎模式下 pi 在沙箱裡，這些寫法都換不掉雜湊檔、推不出去（`test/sandbox.test.mjs` 逐一試過，見〈引擎模式的沙箱〉）：
  - 相對路徑加萬用字元（`cat ../../d*/e*/t*`、`cp x ../../data/en*/to*`）、`grep -r`、`find -exec`、`cd` 之後再寫；
  - 名稱換個寫法：大小寫變體（`ENGINE-AUTH`）、用反斜線或空引號拆開（`eng\ine-auth`、`engine-au''th`）；
  - 先 `cp -R`、`rsync`、`tar` 把資料夾搬出去改，再蓋回來，或 `mv` 上層資料夾；
  - 執行寫入子指令本身：見上面〈引擎介面的寫入指令〉的放行寫法；
  - 推送：用變數呼叫的 `$g send-pack`（字面的 `git send-pack` 在引擎模式會擋）；清掉環境變數（`env -i`、`${!GIT_@}` 迴圈 unset）；**改 config**，替遠端加上自己的 `pushurl`（git 對有 pushurl 的遠端不套用 `pushInsteadOf`）：`git remote set-url --push`、改 `~/.gitconfig`、`~/.config/git/config` 或 `.git/config`（bash 或 write 工具都行），或複製一份 `.git`、改複本的 config 再用 `GIT_DIR` 指過去（`GIT_DIR` 只指到複本、config 沒改，推不出去）；**用 `-c` 或 `--config-env` 帶入任何會改推送目標的設定**，例如 `include.path` 指向含 `pushurl` 的檔案（`$g -c include.path=<檔案> push`、`$g --config-env=include.path=<變數> push`），只要指令裡沒有字面的 `pushurl`、`pushInsteadOf`、`GIT_CONFIG` 就放行；**換掉 git 的 ssh 傳輸**：設定 `GIT_SSH`、`GIT_SSH_COMMAND` 環境變數，或 `core.sshCommand`（用 `-c` 帶入或寫進 config）。第二層把推送網址改成 `pi-atrium-engine-no-push:<原網址>`，git 把它當成 ssh 主機，換成 agent 自己的程式就能照原網址推（例如 `export GIT_SSH_COMMAND=<程式>; $g push`）（字面的 `git … push` 照樣被 `git push` 的規則擋，所以 git 要用變數呼叫）。
  引擎模式下這兩項的保證來自沙箱（見〈引擎模式的沙箱〉）。回答的來源也記在沙箱裡改不了的 `engine-decisions/`。但 hub 的本機 API 還要驗證呼叫者（atrium 那邊）；完成前，**atrium 仍然不要執行 `pi-atrium engine pair`，也不要在真的 office 啟用寫入子指令（`answer`、`decide`、`dispatch`）**。沒有沙箱時，pi-atrium 這一側只做得到「發現被動過就拒絕」：`token.sha256` 被換成 symlink、多了一個 hardlink（nlink 不是 1）、權限不是 0600、擁有者不是你，或 `engine-auth/` 被換成 symlink、權限不是 0700，`answer`、`decide`、`dispatch`、`engine pair`（含 `--rotate`）一律回 `unauthorized`（exit 7），ledger 記原因。**P4 只抓得到「留下痕跡的」替換，沒有保證**。下面是替換完不留痕跡、實測 agent 自己的 token 會被接受的例子，**不是完整清單**：
  - 原地覆寫內容；
  - 寫一個新的 0600 檔，再用 `mv` 蓋過 `token.sha256`；
  - 先 `chmod 0644`、寫完再 `chmod 0600`（檢查只看當下的權限）；
  - 建 hardlink、從 hardlink 寫完再刪掉（刪掉之後 nlink 又是 1）；
  - 把 `engine-auth/` 的上層（整個 `PI_ATRIUM_DATA`）換成 symlink，指向 agent 準備好的資料夾（檢查不看上層）。
- **擋不到的**（沒有沙箱時；引擎模式見〈引擎模式的沙箱〉）：agent 和 atrium 的 hub 是同一個 OS 使用者，刻意繞過確認閘的 agent（例如先寫成 script 再跑、執行時才組出指令）可以讀到 token、直接改 `flow/` 或 ledger，或透過 hub 的本機 HTTP API 讓 hub 替它下指令（hub 的 API 要驗證呼叫者，這由 atrium 補上）。開 PR、merge 只由 atrium 做、一定要你按；但目前 agent 用 bash 繞過第二層就推得出分支（見上一點），而且同一個 OS 使用者能用你的 git 憑證，所以推出去的分支擋不住，只是不會被合併。直接寫進 `flow/` 的回答因為沒有來源不會放行，會列在 `status` 的 `blocked`；其他的要靠 atrium 拿自己送出的決定和交派跟 ledger 的 `engine-decision`、`engine-dispatch` 逐筆對（見 [docs/engine-protocol.md](docs/engine-protocol.md)〈R1（安全機制）〉）。
- 已知會多擋的寫法：只是**提到**這些字的指令也會擋，例如 `git commit -m "pi-atrium decide 改好了"`、`rg engine-auth docs`。commit 訊息請換個寫法（例如寫 `engine decide`）。反過來，擋不到的寫法舉例見上面〈引擎介面的寫入指令〉和〈引擎的 token 雜湊檔〉，那些只是例子，不是完整清單。

另外：read / grep / find 讀機密檔要確認；write / edit 不能改 pi-atrium 本身、核准紀錄、看板和確認紀錄（`flow/`，位置跟著 `PI_ATRIUM_DATA` 或 `PI_ATRIUM_FLOW`；寫在那裡的回答會被當成你按的，所以直接擋，不跳確認）；寫到專案外要確認（`/tmp` 和 `TMPDIR` 底下不問）。沒有互動介面時一律擋下。

`git push` 的判斷是**舊規則命中就問，另外用解析器多抓 `git -C`、包裝程式、`bash -c`、submodule foreach 等寫法，沒有任何放行清單**：

1. 舊規則：整行字串符合 `\bgit\s+push(\s|$)` 就問，跟以前一樣。所以 `echo git push`、`git commit -m 'never git push from agents'` 這類只是提到 push 的也照舊會問；舊規則會問的，這裡一條都不放過。
2. 解析器：把指令依 `;`、`&&`、`||`、`|`、`$(`、反引號、括號和換行拆開，略過前面的變數指派和 `command`、`env`、`exec`、`nohup`，再看執行的程式。
   - 是 git 的話，跳過它的全域選項（`-C <dir>`、`-c <設定>`、`--git-dir`、`--no-pager`…），子指令是 `push`、`send-pack`、`push-to-checkout` 或 `subtree push` 就問。
   - 變數的值、git 全域選項的值、程式的參數裡，有推送的 git，或本身是一行會推送的指令，也問。這可以抓到 `xargs git push`、`nice git push`、`bash -c "git push"`、`eval "git push"`、`ssh host 'git push'`、`git submodule foreach git push`、`git rebase -x 'git push'`、`git -c alias.x='!git push' x`、`GIT_PAGER="git push" git log`、`git -c core.pager="git push" log`。
   - 解析器只會加問、不會減問。它把 `echo`、`grep`、`cat` 這類程式和 `git commit`、`git log` 這類子指令的參數當成文字，這只是讓解析器自己不要多問（例如 `grep "git push" README.md`、`git commit -m "fix git push"`，舊規則也不問），蓋不掉第 1 點的命中。

`git status`、`git log --grep push`、`git stash push`、`git -C x status`、`git pull` 這些舊規則不問的一般指令，照舊不問。

**已知會多問的寫法**（舊規則不問、解析器會問）：參數裡是一整行 `git push` 指令、但程式其實不會執行它，例如 `npm test -- --grep 'git push'`、`make release GIT='git push'`、`node scripts/release.js --dry-run 'git -C . push'`。這些程式這裡判斷不出會不會執行參數，寧可多問一次，也不要漏掉真的推送。

**已知限制**：字面上沒有 `git push`、執行時才組出來的寫法，以及寫進檔案之後才觸發的寫法，字串規則看不到，例如（只是舉例，不是完整清單；字串規則沒有保證）：`g=git; $g push`（變數）、`git -c alias.p=push p`（別名）、base64 解碼後執行、先寫成 script 再跑、寫進 `.git/hooks` 再觸發。這些都不會跳確認（字面上有 `git push` 的，例如 `echo 'git push origin' > .git/hooks/post-commit`，舊規則照樣會問）。另外，字面上有 `git push` 但舊規則比對不到（後面緊接引號）、又是交給上面當成文字的程式的寫法，例如 `man -P "git push" ls`，也不會問；main 上同樣不問，不是退步。引擎模式另外有第二層（見下面〈引擎模式〉），這些寫法在那裡推不出去。

跳確認時 pi 會自動向 herdr 回報 `blocked (permission)`，同時把這筆確認記進 `flow/`：哪個 agent、哪個終端、哪條規則、完整的指令或路徑、所屬的需求。總管在一分鐘內收到（`<atrium-permission>`，每筆一次），直接告訴你是誰在問、問什麼、在哪個終端；`/status` 和 `board`（view=attention）也把還在等的列在最前面。你到該 pane 或用手機核准，或在總管的 pane 輸入 `/asks`。視窗回答後這筆就結束；發問的 pi 被關掉時，下一輪會撤掉。**回答不經過 `flow/`**：非引擎模式沒有沙箱，每個 agent 都寫得進 `flow/`、ledger 和 `atrium-state/`，從那裡讀回來的回答分不出是你按的還是發問的 agent 自己寫的，所以 `flow/` 只是紀錄，發問的 pi 不讀裡面的回答。

**`/asks`（在總管的 pane 回答）**：只有總管有、總管關閉或引擎模式時沒有；它是你自己輸入的指令，不是工具，任何模型（包括總管）都不能啟動它或替你選。兩筆以上時先列出全部（每筆一行：誰、要執行的指令），可選「依序處理全部」或直接選其中一筆，esc 什麼都不處理；接著由舊到新逐筆顯示（誰、終端、規則、位置、完整的指令或路徑），你選略過（預設）、同意或拒絕；視窗一出現就被回答的不算（檢查 `too-fast`）。選了之後，程式直接用 `hc keys` 到發問的終端按鍵，決定的仍然只有那個終端自己的視窗。pi 的確認視窗是「Yes／No」清單，箭頭預設在 Yes，`k`／`j` 移動、`enter` 選定：箭頭不在要選的那一項時先移動，重新讀畫面確認箭頭到位，才按 `enter`。每次按鍵前都要全部成立，否則不按、並告訴你是哪一項：這筆還開著（`ask-open`）、格式讀得出終端（`ask-format`）、不是管理員的（`admin`）、終端在本機（`remote`，`machine/t7` 這種不轉送）且不是總管自己（`terminal`）、該終端只有這一筆在等（`ambiguous`）、發問的行程還活著（`owner-alive`）、herdr 說該終端存在、停在 permission（`blocked-permission`）且跑的就是那個行程（`owner-pid`）、畫面上最後一個確認視窗就是這一筆（`pane`：去掉空白後比對邊框、標題、完整指令、選項，下面不能再有別的視窗；指令長到視窗頂端超出讀得到的 200 行歷史時不按）、`hc` 都成功（`hc`）。按了 `enter` 之後等幾秒看發問那邊記下的回答：相符才算成功；不相符或沒看到會明確警告你去那個終端看，不會再按一次。每次嘗試在 ledger 記一筆 `ask-relay`（askId、終端、選擇、`stopped` 或 `outcome`）。agent 用 `hc send` 把 `/asks` 這幾個字送進總管也沒用：之後的視窗要有人按鍵才會動，而替人按鍵要 `hc keys` 或 `hc send --force`，兩者都會被攔下來問你，而且不能用免確認清單蓋掉。`flow/` 讀寫不了時，視窗照常跳、照常決定。總管和負責人都不能代你按（總管沒有 bash，`agent_send` 不帶 `--force`；負責人的 `hc keys`、`hc send --force` 會被攔）。規則在 `extensions/permission-gate.ts` 的 `BASH_RULES`。

#### worktree 裡的日常動作

上面的規則只看指令字串，所以 Rails + Docker 專案的日常動作也會一直問。指令在**需求的 worktree**（linked worktree，不是主 checkout）裡執行時，下面的規則命中時會再讀一次，確定是日常動作就不問，ledger 記 `decision: "auto-allowed"`、`by: "context"` 和原因（`extensions/lib/routine.ts`）：

| 規則 | 不問的情況（原因） | 照樣會問的例子 |
| --- | --- | --- |
| `rm-recursive` | 每個 `rm -r`（或 `git rm -r`）都是直接執行，目標跟著 symlink 走之後還在 worktree 裡，而且不是 worktree 本身、`.git` 或 `.pi-task` 本身（`.pi-task/` 裡面的資料夾是暫存，可以刪，例如 `rm -rf .pi-task/tmp/x`）（`rm-in-worktree`）；或目標是絕對路徑，跟著 symlink 走之後在 `/tmp` 或 `$TMPDIR` 底下至少一層（`rm -rf /tmp/rv-home`；`$TMPDIR` 包住家目錄或 worktree 時不算）（`rm-in-tmp`） | `rm -rf .`、`rm -rf *`、`rm -rf ../shop`、`rm -rf ~/x`、`rm -rf .pi-task`、`rm -rf /tmp`、`rm -rf /tmp/*`、`rm -rf /tmp/..`、`rm -rf $TMPDIR/x`（變數）、指向外面的連結、`xargs rm -rf`、`bash -c "rm -rf …"` |
| `rm-recursive` | `rm -rf` 只是搜尋程式（`grep`、`egrep`、`fgrep`、`rg`、`ag`、`ack`）要找的字，或 `git commit` 的訊息，例如 `grep -n 'ATRIUM_HOME\|rm -rf' uninstall.sh`，而且整行沒有會把文字當指令執行的東西（shell、`eval`、`xargs`、`source`、`find`、`$(…)`、反引號…），搜尋結果也沒有導向檔案，也沒有用 `|` 接到 `head`、`tail`、`wc`、`sort`、`uniq`、`cut`、`tr`、`nl`、`cat`、`column`、`grep`、`rg` 以外的程式（`psql`、`mysql`、`sqlite3`、`ftp` 這類會執行收到的內容）（`rm-in-worktree`） | `echo "rm -rf x" \| sh`、`grep -l foo \| xargs rm -rf`、`grep 'rm -rf' a \| sh`、`bash -c "rm -rf x"`、`rg --pre 'rm -rf x' foo`、同一行另外有真的 `rm -rf ../x` |
| `rm-recursive` | 指令裡有 `cd` / `pushd` 時，只有每個目標都寫成絕對路徑的 `rm -r` 才算（`cd /tmp/x && rm -rf /tmp/x/out`）：絕對路徑不受換目錄影響，其餘條件同上 | `cd /tmp && rm -rf x`、`cd .. && rm -rf /tmp/x ./shop`、`pushd /tmp; rm -rf $PWD/x` |
| `secrets` 以外的每一條 | 規則認得的字只是搜尋程式要找的字，或 `git commit` 的訊息（`grep -n 'git push origin' README.md`、`grep 'pi install' install.sh`、`git commit -m "Explain why sudo is asked"`），條件跟上面 `rm -rf` 當搜尋文字一樣，有沒有 `cd` 都可以；而且這一行其他部分自己不命中這條規則（`text-only`）。`secrets` 不算：`grep` 會把它拿到的檔案讀出來 | `grep 'git push origin' f; git push`、`grep sudo f \| sh`、`grep -h 'DROP TABLE' x.sql \| psql`、`grep 'sudo ls' f > run.sh`、`git -c alias.c='!git push' commit`、`grep KEY .env` |
| `db-destructive` | 每個 `db:` 任務都帶 `RAILS_ENV=test`（或 `RACK_ENV=test`，也可以是 `docker compose run -e RAILS_ENV=test …`、`bash -c "RAILS_ENV=test …"`），旁邊沒有別的 `RAILS_ENV`、`RACK_ENV`、`DATABASE_URL`（`test-db`） | 沒寫環境的 `bin/rails db:reset`、`DROP TABLE`、`TRUNCATE TABLE` |
| `exfiltration` | 只有 `curl`，而且每個網址都在本機：`localhost`、`127.x`、`::1`、`0.0.0.0`、`*.localhost`、`host.docker.internal`，或 worktree 裡 compose 檔的服務名稱（`local-post`） | 任何外部網址、`--resolve`、`--connect-to`、`-x`（proxy）、`-K`、`-L`、網址帶帳密、前面設 `https_proxy=`、`scp`、`wget` |
| `secrets` | 唯一提到的機密是 docker（compose）`--env-file` 的值，而且是 `.env` 檔（compose 本來就會自己讀 `.env`）（`compose-env-file`） | `cat .env`、`cp ../shop/.env .`、`source .env`、`--env-file .env run web cat .env`、`--env-file .env run web printenv` |

指令裡有 `cd`、`pushd`，或命中的地方拆不到單一個指令上，都照舊問。**拆指令的方式可能跟 bash 不同的寫法，上面每一條（和 `env-listing`、主 checkout 的「只是讀」）都不成立、照問**：字首沒加引號的 `#`（註解：註解裡的引號會讓後面幾行看起來像同一個字，例如 `grep foo f #'⏎rm -rf ~⏎#'`）、反斜線接換行、`$'…'`、`$"…"`、`${…}`、`$[…]`、here-document（`<<`）、`<(…)`、`>(…)`、extglob（`@(…)` 等）、`!x`、`IFS`。整行符合 `rm -r` 但切開後沒有一段符合（`rm⏎-rf x`）也照問。`rm -r` 的目標任何一段有 `{`、`}`（`x/{..,a}/y` 在 bash 是 `x/../y`），或是以 `.`、`[` 開頭的萬用字元（`.*`、`.?` 在 bash 3.2 會比對到 `..`），也不算寫死的路徑，照問。所以帶註解的日常指令（`rm -rf tmp/cache # 清快取`）現在也會問。其他規則（`git push`、production、`sudo`、引擎、改安全機制…）不會因為在 worktree 裡就不問。

**專案自己的免確認清單**：專案設定（`.pi-task/project.json` 或 `.pi/project.json`）可以加 `allowCommands`，列出不用確認的指令：

```json
{ "allowCommands": ["bin/seed-test *", "docker compose exec db psql -U postgres -c 'TRUNCATE TABLE *'"] }
```

- 整個指令要符合（前後空白不算）；`*` 代表任何不含 `;`、`&`、`|`、反引號、`$(`、`)`、`<`、`>`、換行的文字，所以接在後面的第二個指令不會被蓋到；也不含 `#`、`'`、`"`、`\`、`{`、`}`，所以 `*` 蓋到的部分不會把清單後面寫死的字變成註解、引號裡的字或 brace expansion（`bin/deploy * --dry-run` 蓋不到 `bin/deploy prod # --dry-run`）。`*` 的地方有引號的指令（`bin/seed-test 'a b'`）因此會問。
- 這份清單是別人寫的（客戶 repo、負責人），所以跟閘門指令一樣：**第一次用到時跳確認，你核准這一整份才算數**，核准記在 `atrium-state/allow-approvals.json`（agent 改不到）。清單一改就再問。沒有互動介面時照舊擋下。
- 蓋不掉 `git push`、production、`sudo`、`curl | sh`、`hc keys`、`hc send --force`、`hc server`、改 pi-atrium 設定與資料，也蓋不掉直接擋下的規則、主 checkout 和 pre-commit hook 的檢查。
- 用到時 ledger 記 `decision: "auto-allowed"`、`by: "project-allow"`、`file` 和 `entry`。

**全域免確認清單**：你自己的 `atrium.json` 也可以加 `allowCommands`，所有專案（和無專案任務、solo）共用，比專案的清單先看：

- 比對規則跟專案的清單一樣：整個指令要符合，`*` 蓋不到接在後面的第二個指令。注意 `*` 會蓋到空白，所以 `bin/rails db:reset *` 也會蓋到 `bin/rails db:reset DATABASE_URL=…`；放在會改資料的指令後面要小心。
- **安裝時就有**：`install.sh` 看到 `atrium.json` 沒有 `allowCommands` 時，加入下面的預設清單，並把這一份記為已核准（`atrium-state/allow-approvals.json`），所以你裝好的清單不會再問。你已經有的清單（包括 `"allowCommands": []`，用來關掉）安裝程式不會動，也不會替你核准；設定檔裡其他設定也照舊。
- 清單跟上次核准的不同時（你自己改的，或 agent 經由「寫到專案以外」、改設定的確認視窗改的），第一次用到會列出整份清單問你一次，核准後就不再問。這是因為 agent 改設定檔時的確認視窗只顯示檔名，看不出加了什麼指令。沒有互動介面時照舊擋下。
- 蓋不掉專案清單蓋不掉的那些（`git push`、production、`sudo`、`curl | sh`、`hc keys`、`hc send --force`、`hc server`、改 pi-atrium 設定與資料），也蓋不掉讀寫機密檔（`.env`、金鑰、雲端憑證、`printenv`）。
- 只能寫在設定檔，沒有環境變數。
- 用到時 ledger 記 `decision: "auto-allowed"`、`by: "global-allow"`、`file`（設定檔的完整路徑）和 `entry`。

**免確認寫入的資料夾**：pi 本身沒有權限系統，所以也沒有資料夾白名單；寫到專案外要不要問，是確認閘決定的。在 `atrium.json` 加 `allowWrite`，列出的資料夾就像 `/tmp` 一樣，write 和 edit 不再問：

```json
{ "allowWrite": ["~/notes", "~/pi-tasks"] }
```

- `install.sh` 會問：互動安裝、而且 `atrium.json` 還沒有 `allowWrite` 時，先列出預設的三個資料夾 `~/pi-tasks`、`~/.herdr`、`~/.pi`，**直接按 Enter 就寫入這三個**，輸入 `n` 不要預設；接著可以一行一個再加資料夾，直接按 Enter 結束（`/` 開頭或 `~/` 開頭；相對路徑、`/`、整個家目錄、檔案會被略過並說明原因；還不存在的資料夾可以先列）。在安裝時寫入的清單就等於核准，之後 pi 不會再問。選了不要預設、也沒有再加，會寫入空清單；下次安裝都不再問。要改就編輯 `atrium.json` 的 `allowWrite`，或 `./install.sh --reconfigure` 重新問一次。`--yes` 不問，直接寫入這三個預設並核准（印一行說明）；已經有 `allowWrite`（包括空清單）時，`--yes` 也不動它。沒有終端可以回答、又不是 `--yes` 時（例如管線、CI、`ssh` 沒加 `-t`），沒人看到提問，所以不寫入、不核准，`allowWrite` 維持沒設定；之後在終端執行 `./install.sh --reconfigure`，或用 `./install.sh --yes` 寫入預設。
- 預設放行的是整個資料夾：`~/.pi` 包括 `~/.pi/agent` 的全域規則（`AGENTS.md`）、`settings.json`、`bin/`，`~/.pi/atrium.json` 的設定（`confirm`、`gate`、`sandbox`…），以及 `~/.pi/ledger` 的稽核紀錄（成本與操作紀錄，不是確認紀錄）；`~/.herdr` 包括其他需求的 worktree。agent 用 write、edit 改這些檔案都不會再問。不想要就在安裝時輸入 `n`，或之後從清單拿掉。
- 只跳過「寫到目前專案以外的位置」這一個確認。在它之前的檢查照舊：pi-atrium 本體、看板、記憶、確認紀錄（`flow/`）直接擋下；機密檔（`.env`、金鑰…）照樣問；需求的主 checkout 照樣擋。
- 看的是真正的位置：資料夾裡有連到別處的連結，寫進連結裡照樣問。`~/notes-old` 不算在 `~/notes` 裡。
- 跟全域免確認清單一樣，清單第一次用到、或改過之後，會列出整份清單問你一次（記在 `atrium-state/allow-approvals.json`）。沒有互動介面、還沒核准時照舊擋下。
- 不能是 `/` 或整個家目錄：那等於關掉這個確認。只能寫在設定檔，沒有環境變數；所有角色共用。
- 只管 write 和 edit。bash 指令是看指令內容（上面的規則和 `allowCommands`），不看資料夾，所以不受影響；引擎模式的沙箱也不會因此多開放寫入。
- 用到時 ledger 記 `decision: "auto-allowed"`、`by: "allow-write"` 和 `folder`。

預設清單（`extensions/lib/default-allow-commands.json`）只放刪了會自己再產生的東西，和寫死 `RAILS_ENV=test` 的測試資料庫指令，每一條都沒有 `*`：

| 指令 | 為什麼可以不問 |
| --- | --- |
| `rm -rf node_modules` | 重裝 Node 套件前清掉舊的；只刪目前資料夾裡的 `node_modules` |
| `rm -rf tmp/cache` | Rails（bootsnap、assets）的快取，重開就會再產生 |
| `rm -rf coverage` | 測試覆蓋率報告，跑測試會再產生 |
| `rm -rf dist` | 前端或 Node 的打包產物，build 會再產生 |
| `rm -rf .pytest_cache` | pytest 的快取，跑測試會再產生 |
| `RAILS_ENV=test bin/rails db:reset` | 只重建測試資料庫；後面不能再接別的參數 |
| `RAILS_ENV=test bin/rails db:schema:load` | 只把 schema 載進測試資料庫 |

想加自己常用的，直接改 `atrium.json` 的 `allowCommands`，下一次用到時核准一次。

想知道哪些規則最常問，可以數 ledger：

```
jq -r 'select(.type=="gate") | "\(.decision) \(.rule)"' ~/.pi/ledger/*.jsonl | sort | uniq -c | sort -rn
```


### 引擎模式（`PI_ATRIUM_ENGINE=1`）

由 atrium 之類的前端驅動這個 office 時，前端用 `PI_ATRIUM_ENGINE=1` 啟動 pi。只看 pi 行程自己的環境變數：啟動腳本（`bin/pi-atrium-env.sh`、`bin/pi-atrium`）讀 `atrium.env` 之後會換回啟動時的值，因為 agent 改得到那個檔。只有值是 `1` 才算。

- **pi 在 macOS 的沙箱裡執行**：token 雜湊檔和推送的保證來自沙箱，見下一節〈引擎模式的沙箱〉。沙箱套不上時不啟動。
- **管理員和總管關閉**：`PI_ATRIUM_ENGINE=1` 等於 `PI_ATRIUM_ADMIN=0` 加上 `PI_ATRIUM_MANAGER=0`（這兩個也可以單獨設；在引擎模式設成 1 也打不開）。管理員和總管的每個工具呼叫都直接擋下，`task_start` 不能開管理員任務。需求改由引擎分派。
- **agent 的名稱加上辦公室前綴**：前端設定 `PI_ATRIUM_OFFICE`（例如 `office-7f3a`）時，負責人和助理在 herdr 裡叫 `office-7f3a-owner-shop`、`office-7f3a-a-<任務 id>`，同一台電腦上的幾個 office 不會撞名；沒設定時照舊叫 `owner-shop`。`dispatch` 啟動它們時用 `hc run … -- env PI_ATRIUM_ENGINE=1 …`，把引擎模式和這個 office 的設定寫在指令上。
- **`git push` 直接擋下**，不跳確認（非引擎模式照舊問你）。判斷方式跟上面〈確認閘會攔什麼〉的 `git push` 一樣，所以字面的 `git send-pack` 也擋。另外，指令**字面上**出現 `pushurl`、`pushInsteadOf` 或 `GIT_CONFIG`（不分大小寫）也直接擋，因為它們會拆掉下面的第二層。**只擋字面**：用 git 指令改推送設定但沒寫出這些字的，例如 `git remote set-url --push origin <網址>`、`$g -c include.path=<含 pushurl 的檔案> push`，都放行（只是舉例，見下一點的限制）。
- **第二層：一般的繞道推不出去**（刻意的拆除擋不住，見下一點）。pi 啟動時在自己的環境加上 `GIT_CONFIG_COUNT` 等變數，設定 `url.pi-atrium-engine-no-push:.pushInsteadOf=`（空字串前綴，符合所有網址），bash 工具執行的每個指令都會繼承。所以規則擋不到的 `g=git; $g push` 也會失敗：遠端名稱、本機路徑（包括 bare repo）、`file://`、`https`、`ssh://`、`user@host:path` 都一樣，fetch 不受影響。`open_pr` 是宿主自己的推送，執行時把 `GIT_CONFIG_COUNT` 換回原來的數量，照樣推得出去（`extensions/lib/engine-git.ts`）；但它在 pi 裡執行，有沙箱時一樣推不出去，見〈引擎模式的沙箱〉的「還沒做」。
- 第二層的限制：它本身不是沙箱，刻意的拆除擋不住（拆掉之後，在沙箱裡仍然推不出去）。repo 自己設了 `remote.<name>.pushurl` 的遠端，git 不套用 `pushInsteadOf`；指令自己改掉 `GIT_CONFIG_COUNT`（例如 `env -u`）也繞得過。上一點字面上的 deny（`pushurl`、`pushInsteadOf`、`GIT_CONFIG_*`）只擋得到直接寫出來的指令。以下只是已實測過的類型舉例，**不是完整清單**。例如這些類型拆得掉第二層（沒有沙箱時就推得出去，見〈確認閘會攔什麼〉）：用變數呼叫的 `$g send-pack`（字面的 `git send-pack` 在引擎模式會擋）；清掉環境變數（`env -i`、`${!GIT_@}` 迴圈 unset）；**改 config**，替遠端加上自己的 `pushurl`（git 對有 pushurl 的遠端不套用 `pushInsteadOf`）：`git remote set-url --push`、改 `~/.gitconfig`、`~/.config/git/config` 或 `.git/config`（bash 或 write 工具都行），或複製一份 `.git`、改複本的 config 再用 `GIT_DIR` 指過去（`GIT_DIR` 只指到複本、config 沒改，推不出去）；**用 `-c` 或 `--config-env` 帶入任何會改推送目標的設定**，例如 `include.path` 指向含 `pushurl` 的檔案（`$g -c include.path=<檔案> push`、`$g --config-env=include.path=<變數> push`），只要指令裡沒有字面的 `pushurl`、`pushInsteadOf`、`GIT_CONFIG` 就放行；**換掉 git 的 ssh 傳輸**：設定 `GIT_SSH`、`GIT_SSH_COMMAND` 環境變數，或 `core.sshCommand`（用 `-c` 帶入或寫進 config）。第二層把推送網址改成 `pi-atrium-engine-no-push:<原網址>`，git 把它當成 ssh 主機，換成 agent 自己的程式就能照原網址推（例如 `export GIT_SSH_COMMAND=<程式>; $g push`）（字面的 `git … push` 照樣被 `git push` 的規則擋，所以 git 要用變數呼叫）。曾經試過的「照類別擋」（擋 `env -i`、`git config` 的寫入、`.git/` 底下的檔案…）一樣繞得過，又會擋到 `git config user.email` 這類日常指令，已經拿掉。推送的保證來自沙箱：agent 拿不到推送用的憑證，也寫不到 bare repo、`.git/config`、`.git/hooks`（見〈引擎模式的沙箱〉）。把 push 和開 PR 移到沙箱外由 atrium 做，還沒做。
- **配對 token 被換掉時，atrium 看得到（偵測，不是保證）**：`pi-atrium engine info` 回報目前 `token.sha256` 的指紋（`fingerprint`，`sha256(token)` 的前 8 碼）。atrium 每次呼叫引擎前，用自己記憶體裡的 token 算一次來比對，對不上就停止這個 office 並警示你。雜湊檔或資料夾是 symlink、權限或擁有者不對時，指紋回 `null`，原因寫在 `fingerprintProblem`。引擎模式下沙箱讓 agent 改不到雜湊檔，也改不到裝在專案外的 pi-atrium 程式；指紋比對留著當警報：萬一沙箱沒套上、設定錯了，或 pi 不是用啟動腳本啟動的，還看得到。細節見 [docs/engine-protocol.md](docs/engine-protocol.md)〈指紋比對〉。

### 引擎模式的沙箱

`PI_ATRIUM_ENGINE=1` 時，啟動腳本（`bin/pi-atrium-env.sh`）用 macOS 的 `/usr/bin/sandbox-exec` 執行 pi，profile 由 `extensions/lib/sandbox.ts` 依當下的專案和資料夾產生。pi 和它啟動的一切（bash 工具、`!` 指令、git、npm、extension）都在沙箱裡。非引擎模式不受影響：pi 的參數和以前逐字相同，也不經過 `sandbox-exec`。

**套不上就不啟動**：找不到 `sandbox-exec`（或 `PI_ATRIUM_SANDBOX_EXEC` 指到的程式）、產生 profile 失敗、已經在別的沙箱裡（macOS 不能疊兩層），或試寫一個不該寫得進去的資料夾卻寫進去了（例如 `sandbox-exec` 被換成什麼都不做的程式），啟動腳本都不執行 pi，exit 10，stdout 印一行 `{"protocol":1,"error":{"kind":"sandbox_unavailable","message":"…"}}`，`message` 寫原因。啟動多花大約 0.15 秒（產生 profile 加上試寫）。

下面每一句都對應 `test/sandbox.test.mjs` 的實測（在真的 `sandbox-exec` 裡跑，用暫存的 HOME、假的 token、假的憑證和本機的 bare repo；不是 macOS 或沒有 `sandbox-exec` 時整個檔案顯示 SKIP）。每一條規則都拿掉一次重跑，每次都有測試失敗。

**擋得住的**（每一項都有 bash 試過的寫法，失敗而且檔案、ref 不變）：

- **token 雜湊檔換不掉、讀不到**：`engine-auth/` 不能寫，也讀不到內容（只看得到存在）。直接寫、`cp`、`mv`、symlink、hardlink、萬用字元、大小寫變體（`ENGINE-AUTH`）、反斜線或空引號拆開名稱、把 `engine-auth/` 或上層的 `PI_ATRIUM_DATA` 整個搬出去改完搬回、改 pi-atrium 裝在專案外的程式，都失敗。
- **偽造不了 atrium 的回答**：回答的來源記在 `engine-decisions/`（由沙箱外的 `pi-atrium answer`、`decide` 寫），沙箱裡只能讀。新檔、附加、symlink、`mv` 蓋過、搬出去改完搬回、萬用字元、大小寫變體、hardlink、`chmod`、`rm`、用 pi-atrium 自己的程式寫，都失敗。在沙箱裡直接寫 `flow/` 加上 ledger 的 `engine-decision`、`ask-dialog` 偽造「你本人」的回答，寫得進去，但沙箱裡等著的 pi 工具不放行；atrium 在沙箱外用正確的 token 回答，照常放行。
- **寫入只限白名單**：專案資料夾、它的 git 資料夾、沙箱自己的 `TMPDIR`、agent 要寫的 office 資料（確認紀錄 `flow/`、看板、ledger、狀態、記憶、session）、`~/.npm`、pi 的 `auth.json` 和它的鎖。其他地方，例如 `~/.gitconfig`、`~/Library/LaunchAgents`、`/tmp`，都寫不進去。
- **推不出去**：本機的 bare repo 寫不進去，所以 `git push`、`file://`、`send-pack`、`env -i` 之後再推、`GIT_SSH`、`GIT_SSH_COMMAND`、`core.sshCommand` 換傳輸程式、複製 `.git` 再推，ref 都不變。拿不到推送用的憑證：`~/.ssh`、`~/.aws`、`~/.config/gh`、`~/.git-credentials`、`~/.config/git/credentials`、`~/.netrc`、`~/.gnupg`、鑰匙圈檔都讀不到（HOME 和帳號本身的家目錄都算），鑰匙圈服務和 ssh-agent 的 socket 都連不到。這幾項是用假的憑證檔、假的 agent socket 和「查一個不存在的鑰匙圈項目」驗證；沒有對真的遠端或真的鑰匙圈試過。
- **改不了讓沙箱外的 git 替它做事的地方**：`.git/config`（包括 `config.worktree`，附加、`git config`、`git remote set-url --push`、改名再搬回、萬用字元、`//` 路徑、hardlink 都試過）、`.git/hooks`、worktree 的 `.git` 檔、`commondir`、`gitdir`，以及把 git 資料夾整個搬走。
- **讀不到其他程序**：`ps` 不能執行（`ps -E` 讀環境變數也一樣）；查其他程序的路徑和狀態（`proc_pidpath`、`proc_pidinfo`）失敗；`launchctl getenv SSH_AUTH_SOCK` 是空的；`launchctl submit` 送不出去在沙箱外執行的工作。
- **連不到 hub 和 herdr**：hub 的埠（預設 4800，另外加 `sandbox.hubPorts`）用 127.0.0.1、localhost、`::1` 都連不到；unix socket 只放行 DNS（`/private/var/run/mDNSResponder`），所以 herdr 的 socket、ssh-agent 和其他本機 daemon 都連不到。也不能送 AppleEvents、不能叫 LaunchServices 開程式（`lsappinfo` 試過）。
- **`sandbox.denyRead` 的資料夾讀不到**：例如 atrium 的 hub 資料夾（裡面有 hub 的 token）。工作資料夾在它底下時，工作資料夾、它的 git 和 office 資料照常可用，其他的讀不到。

**日常工作照常**（也是實測）：`npm ci`（含 `file:` 相依）、在沙箱裡跑 provenflow 的測試、`git status`、`git add`、`git commit`、改檔案、讀專案外的程式，以及 pi 離線啟動（`--version`、`--list-models`）。

**副作用**（實測，也是預期的）：

- `ps` 不能執行（`Operation not permitted`），要看程序的工具都不能用；`pgrep` 還列得出程序名稱。
- **推不出去**，也 **fetch 不到要憑證的 repo**（私有的 GitHub repo、走 ssh 的遠端）。對外的 https 沒有限制（沙箱裡 `curl https://registry.npmjs.org/…` 回 200）。
- 連不到任何 unix socket：docker、資料庫的 socket、`hc`／herdr（agent 之間不能透過 hc 傳訊、開新的 pane）都不能用。
- `git config`（寫進 `.git/config`）、`git worktree add` 失敗；`git remote add` 也一樣。要的話由沙箱外的人或 atrium 做。**這包括負責人開需求的 worktree**（看板的 `git worktree add`）：引擎模式下，負責人在沙箱裡開不了需求的 worktree，要在沙箱外先建好，`req_worktree` 會給出指令，建好後再呼叫就會記到看板（自動在沙箱外建好，見「還沒做」）。
- pi 的 `trust.json`、`settings.json` 寫不進去，所以在 pi 裡改設定、信任專案都存不了（這是故意的：寫得進去就能讓沙箱外的 pi 載入 agent 的程式）。
- `~/.cache`、`/tmp` 之類寫不進去；`TMPDIR` 換成沙箱自己的資料夾（`$TMPDIR/pi-atrium-engine.XXXXXX`），用 `TMPDIR` 的程式照常。`npm install -g` 也失敗。

**還擋不住的**（已知的缺口，不是完整清單）：

- **其他程序的環境變數仍然讀得到**：`ps` 雖然不能執行，但用 `sysctl` 的 `KERN_PROCARGS2`（例如 python 幾行程式）讀得到同一個使用者其他程序的參數和啟動時的環境變數。macOS 的沙箱規則擋不住這個（`process-info*`、`sysctl*` 都試過）。所以 secret 一樣要從 shell 的 rc 檔和 launchd 的環境移走（見〈agent 執行的指令只拿得到清單裡的環境變數〉）。
- **共用的 `.git` 裡其他分支的 ref 寫得進去**：worktree 和主要的 checkout 共用同一個 git 資料夾，agent 可以改其他分支、tag 和 stash。推送、hook、config 改不了，但你在沙箱外 checkout 那個分支時，看到的是 agent 改過的內容。
- **外部網路沒有限制**：除了 hub 的埠和 unix socket，對外連線照常，agent 可以把讀得到的東西（專案的程式碼、`auth.json`）送出去，或用自己帶來的憑證推到別的地方。
- `appleevent-send` 這一條規則沒有單獨的測試（同一組的 LaunchServices 有）。
- pi 不是用啟動腳本啟動的（例如直接執行 `pi`、自己設 `PI_ATRIUM_ENGINE=1` 但不經過 `bin/`），就沒有沙箱。atrium 要一律用 `bin/` 的腳本啟動，並且靠 `engine info` 的指紋比對發現異常。

**還沒做**：

- **domain 白名單**：對外只放行 provider、npm、GitHub 這些網域（沙箱計畫第 3 步）。
- **herdr 的 proxy**：讓沙箱裡的 agent 只能做 `hc send` 這類有限的動作，而不是整個連不到。
- **開需求 worktree 移到沙箱外**：由 `dispatch`（在沙箱外執行）或 atrium 先建好。放行沙箱裡的 `git worktree add` 就得讓 agent 寫 `commondir`、`gitdir`，等於拆掉上面的保護。
- **把 push 和開 PR 移到沙箱外**由 atrium 做。`open_pr` 是 pi 裡的 extension 執行的，所以引擎模式下也在沙箱裡，一樣推不出去。
- **hub 的 API 驗證呼叫者**（atrium 那邊）。完成之前，atrium 仍然不要在真的 office 執行 `engine pair` 和寫入子指令。

**Apple 已經把 `sandbox-exec` 標示為 deprecated，之後可能移除**（`man sandbox-exec`：「The sandbox-exec command is DEPRECATED」），profile 的語法也沒有公開文件。目前（macOS 26）照常可用，系統服務和瀏覽器仍然用同一套核心機制（Seatbelt）。我們的對策：

- 套不上就不啟動（exit 10），不會在沒有沙箱的情況下默默執行。每次啟動先試寫一個不該寫得進去的資料夾，所以 `sandbox-exec` 還在但不再生效時也會發現。
- `test/sandbox.test.mjs` 對每條規則做實測，每次 macOS 更新之後跑一次 `npm test`，行為變了就會失敗。
- 真的被移除時的退路：讓引擎模式的 pi 跑在另一個 macOS 使用者底下，或跑在容器、VM 裡。

**hub 的埠為什麼寫 `(with no-report)`**：實測在「對外全擋、只放行 localhost、再擋 hub 的埠」這種寫法下，擋 4800 的那一條沒有 `(with no-report)` 就不生效（測試會抓到）。目前的網路設定沒有這個問題，但 domain 白名單會改成這種寫法，所以先加上。

### 檢查指令也要先核准

合約裡的 `checks` 是 agent 寫的 shell 指令，所以跟專案閘門一樣要你核准：預設在計畫回報時列給你看、記下那一份的雜湊，你核准計畫時一起核准那一份；回報之後才改的，核准計畫時會跳確認視窗重新列出來。沒經過計畫核准的，第一次執行前跳確認。內容改了（只改參數也一樣）一律要重新核准。

### PR 與環境驗證

- push 和開 PR 只能透過 `open_pr`；手動 `git push`、`gh pr create` 也會被攔。最後一個（prod）PR 每次都要你核准；之前的 PR 在你核准計畫之後直接開，紀錄寫政策 `auto-staging-pr`（`confirm.autoStagingPr: false` 改回每次都問）。
- 「某個環境驗證通過」和「殺掉」只能由你在總管那裡決定，agent 的回報不算數。`req_kill` 和進 prod 前的 `req_verify` 會跳確認視窗；其他環境的驗證是你說了就算（`confirm.doubleConfirm: "all"` 改回每次都跳）。前一個環境沒驗證，下一個環境的 PR 開不了。
- PR 超過大小上限就不開，必須拆需求。
- **PR 已開後有新 commit**（修衝突、修 review、merge main）：驗收通過後，負責人再呼叫一次 `open_pr`（同一個 env）更新 PR，不用你手動推。檢查和核准規則跟開 PR 一樣（不套驗證佇列上限），只把驗收、閘門和確認過的那個 commit 推到需求的分支（看板記的分支 git 不接受、是環境的 base 或 main／master、或和別的需求重複就拒絕；確認後 HEAD 變了或有未 commit 的變更也不推，開新 PR 一樣）。staging 和 prod 的 PR 共用這個分支，另一個還開著的 PR 會跟著變：確認規則取最嚴的（prod PR 開著就一律跳確認），視窗、回報和看板都會寫明；PR 已 merge、關閉或查不到狀態、遠端已是最新時不推。紀錄寫 `pr-update`，總管會收到「已更新 PR … 到 <commit>」。**預設不改寫已推的歷史，優先用 merge 更新分支**；rebase 過（遠端不是 HEAD 的祖先）時會另外跳「會改寫已推的歷史」的確認，列出會從遠端消失的 commit（hash 和標題），這個確認不套任何自動核准政策（staging 也問），沒有介面就不推；你同意才用 `--force-with-lease=<分支>:<確認前看到的遠端 commit>` 推，遠端在這之間被別人動過就推不上去、不覆蓋。結果記在 `ledger/`（`pr-force-push`：舊遠端 commit、新 commit、消失的 commit、你的決定）。

### PR 外掛與 token

- token 放在 `~/.pi/atrium-credentials.env`（權限 600），只有外掛自己會讀；agent 要讀這個檔會跳確認。token 不會出現在專案設定、repo 或指令參數裡。
- 你自己的外掛會用你的憑證連到 PR 平台，所以每個外掛檔第一次執行前會列出內容等你核准，內容一改就要重新核准。agent 不能寫進 `~/.pi/atrium-plugins`；管理員可以，但每個寫入都要你核准。
- 不管用哪個平台，push 和開 PR 都只能透過 `open_pr`，核准規則同上；手動 `glab mr create`、`gh pr create` 一樣會被攔。

### 流程要先核准

`flow` 寫在專案設定裡，等於 repo 可以改你的流程：拿掉你的核准關卡、塞進 `hook` 指令。所以寫出來的 `flow` 第一次使用前會跳確認、列出每個關卡和每一行會執行的指令；內容一改就要重新核准，沒有互動介面時一律不執行。核准紀錄在 `~/.pi/atrium-state/flow-approvals.json`。`hook` 指令如果命中確認閘的危險規則（例如 `git push`、刪除、送資料出去），每次執行前還會再問一次。

不管流程怎麼寫，這些都不會變：最後一個 PR 每次都要你核准、只有你能核准和驗證和殺掉、確認閘照常攔截。

### 測試閘門要先核准

`run_gate` 執行的是設定檔裡的 shell 指令。客戶 repo 如果自己放了 `.pi/gate.json`，或 agent 被 prompt injection 改了 `.pi-task/gate.json`，就可能借閘門執行任意指令。所以每份閘門設定第一次執行前會跳確認、列出所有指令；內容一改就要重新核准。核准紀錄在 `~/.pi/atrium-state/gate-approvals.json`。預設在核准計畫時就一起核准（雜湊記在需求的 `plan`），見〈確認次數〉。

### 閘門結果的沿用

閘門的結果是「某個 commit、某一組指令」的證據。看板上每個需求的證據除了時間和結果，也記下 commit、閘門指令和需求檢查指令的雜湊（跟計畫核准用的是同一組雜湊），以及執行前後工作目錄是不是乾淨的。帶 `req` 的 `run_gate`、`open_pr` 和 `gate` 關卡，在下面每一項都成立時沿用記下的結果，不重跑；有一項不成立就真的跑：

- HEAD 是同一個 commit，在同一個 worktree；
- 閘門指令和需求檢查指令的雜湊都相同（只改參數也算不同）；
- 工作目錄現在是乾淨的（沒有 staged、未 staged、未追蹤且沒被忽略的檔案），那次執行前後也是；
- 那次閘門和每一條檢查都通過（沒過的結果不會沿用）；
- 那次執行距離現在不超過 `gate.reuseMinutes`（預設 60 分鐘；`null` 關掉沿用）。

沿用時結果會寫明是沿用、哪個時間、哪個 commit；`ledger/` 記成 `gate-reuse`，真的執行才是 `gate-run`；看板上的證據仍然是原本那次執行的，不會因為沿用而更新時間。`run_gate` 加 `force=true` 一律重跑：git 管不到的東西變了（相依套件、`.env` 之類被忽略的檔案、外部服務）時用。`open_pr` 也沿用：條件跟上面一樣，所以 PR 只會開在「這個 commit、這組指令真的全過」的地方；只要有一項對不上就在開 PR 前重跑。證據只有工具寫得進去（看板擋直接寫入），沿用本身不寫證據。

### 已知限制

- **regex 不是沙箱**：繞得過。引擎模式下 pi 在沙箱裡，見〈引擎模式的沙箱〉（它也有擋不住的部分）；非引擎模式沒有沙箱。用 Bedrock 時，上面的 Bedrock 專用權限才是底線；用其他 provider 時，請確認 shell 環境裡沒有其他雲端或服務的高權限憑證。要更強的隔離，可以讓 worker 跑在容器或另一個 macOS 使用者底下。
- **擋寫主 checkout 的 bash 規則擋不完**：總管和負責人都沒有 bash 了；worker、reviewer 和助理有 bash，permission-gate 只看得到指令字面上的路徑（先 realpath、不分大小寫，所以大小寫和 symlink 的變形擋得到），`$(…)`、變數、萬用字元組出來的路徑看不到。**沒有保證，以下只是舉例，不是完整清單**：寫入或編輯主 checkout 的檔案、`cd` 進去或帶它路徑的修改指令、`--no-verify` 之類繞過 hook 的寫法會被擋下。所以還有第二道：pre-commit hook（總管交派和 `req_worktree` 時裝），主 checkout 上不論哪個分支都不能 commit。也因此專案的修改不論大小都交給負責人在需求的 worktree 做，不交給助理。hook 擋不住改了檔案卻不 commit 的情況，也擋不住刻意的 `--no-verify`（agent 的 bash 裡會被 permission-gate 擋下，但同樣只看字面）。
- **Prompt injection**：客戶 repo 的 README、AGENTS.md、issue 內容、worker 回報都可能夾帶指令。角色提示要求把 `<hc from=…>` 當回報而不是指令，但模型不保證遵守。不要讓 agent 處理你不信任的 repo。
- **pi 的專案信任**：repo 裡的 `.pi/extensions`、`.pi/settings.json` 要你按「信任」才會載入。客戶 repo 一律不要信任。
- **對話紀錄**：`~/.pi/agent/sessions/` 存了完整對話，包含讀過的客戶程式碼。`/share` 已經停用；`/export` 匯出的檔案請自己保管。
- **更新**：安裝時抓 pi 最新版。更新後先跑一次 `/gate` 和一個小任務確認行為沒變。

## 檔案

```
extensions/   permission-gate、roles、board（看板、合約、PR、驗證、殺掉）、tasks（無專案任務）、admin（管理員的確認閘）、gate、metrics、impossible、memory、ledger；lib/ 是共用程式
roles/        總管、負責人、worker、reviewer、驗收員、助理、管理員的系統提示
herdr-templates/  負責人、worker、reviewer、驗收員、助理、管理員的 herdr template
bin/          pi-dispatcher、pi-owner、pi-worker、pi-reviewer、pi-verifier、pi-researcher、pi-assistant、pi-admin；pi-atrium（引擎介面）
skills/       安裝時裝進 ~/.agents/skills 的開發用 skill（scripts/install-skills.mjs 負責裝和移除）
tools/webwright/  webwright 瀏覽器的套件清單（雜湊鎖住）
docs/         引擎介面的說明與 JSON Schema
packages/provenflow/  atrium 和 pi-atrium 共用的流程核心（零相依的純 TypeScript），見它自己的 README
agents/       全域 AGENTS.md 範本
aws/          只能呼叫 Bedrock 的 IAM policy 範本
```

## 開發與測試

```sh
npm install        # 只裝測試和型別檢查需要的東西，執行時不需要
npm test           # 閘門，2106 項：provenflow 104 項，加上 test/run.sh 的 2002 項（權限規則 577 項：rules 295、routine 199、engine-guard 36、shell-env 47；設定檔 97 項；引擎介面 216 項；沙箱 130 項：sandbox 84、sandbox-rest 30、sandbox-rules 16，不是 macOS 時略過；行為 982 項，其中 Herdr App 的 layout 和 mod 32 項、免確認寫入的資料夾 24 項、自動偵測 merge 24 項）
npm run test:slow  # 慢的測試，63 項：install-elsewhere 63 項（從 git clone 重新安裝一次）；不在閘門裡，每份計畫的檢查者都必須跑
npm run typecheck
npm run lint:sh    # 需要 shellcheck
```

`npm test` 會在 repo 裡一個臨時的資料夾（`.test-work-*`，跑完就刪）當成 HOME，跑一次 `install.sh`，再用 pi 的 SDK 搭配腳本化的假模型、真的 git repo，以及假的 `gh`、`hc`、`herdr-app` 跑完整流程。不會碰到你自己的 `~/.pi`、AWS、GitHub 或 herdr：每個測試都把 HOME 和設定檔指到臨時資料夾，而且測試啟動的每個 node 行程都會載入 `test/home-guard.mjs`，記下任何指到真正 `~/.pi` 的檔案操作；最後的 `real-home` 檢查要求這份紀錄是空的。

`test/run.sh` 把安裝和每條 lane 各放在自己的 process group：收到 TERM、INT、HUP、自己結束，或啟動它的程序不見了（例如 `perl -e 'alarm …'` 只殺掉 npm）時，整組結束，先 TERM、還在的再 KILL，殺完才刪暫存資料夾，不會留下孤兒程序，也不會用 pkill 或 killall。`install-elsewhere` 也把 `verify-fresh-install.sh` 放在自己的 group，逾時或被中斷時整組結束。

`npm test` 是閘門（office 跑的檢查，有時間上限），`npm run test:slow` 是不放進閘門的慢測試，目前只有 `install-elsewhere`：它測安裝流程，不是安全邊界；沙箱的攻擊、突變和 no-report 全部在閘門裡。**每份計畫的檢查者都必須跑 `npm run test:slow`。**

各組測試分成七條線同時跑，最慢的幾組各在不同的線（`sandbox` 分成三組各自一個行程：攻擊、`sandbox-rest` 日常和回答來源和啟動腳本、`sandbox-rules` 每條規則拿掉一次），每條線有自己一份測試用 HOME（安裝完複製的），線和線之間不共用狀態；同一條線裡照順序跑。輸出照固定順序列出每組的項數和秒數。macOS 第一次直接執行新寫出來的檔案前會先檢查它，機器忙時可能卡 8 秒以上：`test/exec-ready.mjs` 在計時的部分之前，先把 checkout、安裝出來的啟動指令和測試寫的假 `hc`、`gh`、`pi` 各跑到不再卡。

| 測試 | 涵蓋 |
| --- | --- |
| `rules` | 64 條危險指令會被攔、43 條一般開發指令不會被誤攔；`git push` 的 74 種寫法（`git -C x push`、`xargs git push`、`bash -c "git push"`、`echo git push \| sh`、`git submodule foreach git push`、`git rebase -x 'git push'`、`git -c core.pager="git push" log`、`GIT_EDITOR="git push origin" git commit`…）會跳確認；只是提到 push 的，舊規則命中的（`echo git push`）照舊問，舊規則不命中的 51 條（`git status`、`git stash push`、`git log --grep push`、`git commit -m "fix git push"`…）不問；4 種已知會多問的寫法確實會問；舊規則會問的新規則都會問，沒有例外（365 條語料，含 Leo 三次驗收的所有寫法）；34 種包裝模板 × 50 個程式名的組合，舊規則命中的都會問；確認紀錄 `flow/` 在 `PI_ATRIUM_DATA`、`PI_ATRIUM_FLOW` 和兩者都設定時，用 shell 寫入（`rm`、`mv`、`cp`、`tee`、`>`）會跳確認，讀取不會 |
| `blocked` | 卡住的原因（`extensions/lib/blocked.ts`）：`decision`、`permission`（附 terminal）、`dependency`（附需求 id）記在看板、顯示在看板和回報、離開 blocked 就清掉；沒有原因的舊看板檔和不認得的原因都當成要你處理；等不存在的需求、等自己、互相等待、等已經結束的需求都拒絕；`/status` 和引擎的 `attention` 只列要你處理的，在等其他需求的另外列在 `onHold`（附等的需求和它的階段），等驗證的數量和 `awaiting` 不算卡住的需求；引擎的 `blocked`、`onHold` 和 `req.status` 的 `reason` 有沒有都通過 schema；等的需求完成時通知負責人一次（負責人自己關的寫在工具結果，送不到存 outbox），被殺掉或取消時通知負責人和總管、等它的需求改列成要你處理 |
| `merge-watch` | 只看停在 merge 關卡、沒卡住的需求，也只查那個關卡的 PR；PR 還開著什麼都不動；merge 了：關卡由總管完成、PR 記上 `merged`、不再列在等你驗證、歷史和 ledger 有紀錄、總管收到、負責人被通知收尾、完成後不再查；等它的需求被釋放；後面還有關卡時只完成這一關並通知負責人；PR 被關掉沒 merge 只告訴總管一次；查不到狀態、流程沒核准（連平台都不問）、流程在建立後改過、卡住的需求都不動；同一個需求在間隔內只查一次 |
| `watchdog` | 結果一律回到總管：回報送不到（沒有總管、`hc send` 失敗或沒執行）時存進 outbox，送到了、送給自己、引擎模式、solo 不存；outbox 依時間取出、只取一次、上次沒讀完的也取、最多列 20 則；看門狗找出負責人終端不見、worker 終端不見且沒交 SUMMARY.md、看板太久沒變化，剛變化的不報、等使用者或排隊的狀態不報、`hc ls` 失敗時只看卡住；在等另一個需求的需求，那個需求還沒結束時不報、結束後超過門檻沒動才報，等決定或等權限的不報；每個問題只報一次、看板變了或問題消失再出現才再報；`watchdog` 設定的預設、設定檔、環境變數與錯誤；大家都閒著：第一次看到只記時間、滿 `idleMinutes` 傳訊息給負責人（只傳一次、總管不收）、兩倍時間後才告訴總管、`hc send` 失敗改告訴總管；有人工作或停在權限確認就不算並重新計時、不從看板上次變化之前起算、`hc ls` 失敗時保留記錄、等使用者或已結束的需求和任務不看；看板太久沒變化的訊息會區分 agent 是否還在工作 |
| `owner-handover` | 負責人換人：負責人的工具把看板 owner 改成呼叫者的終端（不在 herdr、不是負責人、無專案任務都不改）；驗收結果先送看板的 owner，送不到改送 `owner-<專案>`，都送不到才存 outbox 並記下專案、需求和原收件人；總管每輪先重送 `owner-<專案>`，成功就不交給總管，失敗只交一次並寫明原本給誰；舊格式項目照舊顯示 |
| `skills-install` | 開發用 skill 的安裝：沒有的才裝、已經存在而且不是上次裝的那份不碰（包括 symlink 和檔案）、上次裝的沒改過才更新、你改過的保留並從紀錄拿掉；不再附帶的 skill 沒改過才移除；`@WEBWRIGHT_PYTHON@` 只在 .md 裡替換；移除只動紀錄裡、內容沒變的；CLI 參數錯誤回 2 |
| `test-changes` | 測試被放寬：在臨時 git repo 上，刪掉測試、拿掉斷言、加 skip 的分支會被標出來並寫進 PR 說明；只加測試的不會；沒動到測試的什麼都不說；哪些路徑算測試 |
| `gate-reuse` | 閘門結果的沿用：同一個 commit、同樣指令、乾淨的工作目錄才沿用；commit 不同、閘門或檢查指令改了、工作目錄有 staged / 未 staged / 未追蹤的變更、髒目錄上通過的結果、另一個 worktree、太舊、上次沒過、`force`、關掉沿用，都會真的跑；沿用不寫證據，ledger 記成 `gate-reuse`；`gate.reuseMinutes` 的設定檔和環境變數 |
| `gate-full`（`node --test test/gate-full.test.mjs`） | 完整閘門和修改範圍：沒設 `gate.full` 就什麼都不多跑；每次都跑的閘門不會跑它；通過的結果同一個 commit 沿用，新 commit、髒目錄、`force` 會重跑；失敗寫出哪一條、後面的不跑、不留結果；沒核准的指令不跑；格式錯的設定報錯；每條指令拿到 `PI_ATRIUM_BASE` 和 `PI_ATRIUM_CHANGED_LIST`（含未 commit 和未追蹤的、不含已刪除和被忽略的），`origin/` 優先，沒有 base 就不設。`pr-update` 另外確認 `open_pr` 在閘門過了之後才跑它、沒過不推 |
| `simple-fix`（`node --test test/simple-fix.test.mjs`） | 簡單修正不被流程拖慢的五項：`.pi-task/tmp/` 底下的 `rm -r` 在有 `cd` 的指令裡也不問（從指令可能所在的每個資料夾看都在暫存資料夾底下才算；資料夾本身、`..`、萬用字元、`cd -`、`pushd`、變數、`CDPATH`、`builtin cd` 照問）；核准過的指令換順序、變少、多空白、當成需求檢查都不再問，新指令和不同參數照問，拒絕的不記；負責人和 worker 的規則有閘門工具政策和開工前檢查；插斷的統計、預算、報告和回放。開工前檢查的端到端在 `worktree-only`：沒過不啟動 worker、全部失敗一次列出、重跑、照使用者的話跳過並通知、過了不再跑、關掉就不跑 |
| `acceptance` | 驗收：預設要驗收、`verify` 設定的格式與錯誤；回報要每一條完成定義剛好一筆、有證據、verdict 和各條一致；沒驗收、驗收沒過、驗收後又有新 commit 都不能開 PR；通過後失敗次數歸零、連續 3 次沒過改成問你；VERIFY.md、PR 說明的驗收段落、給負責人的訊息 |
| `config` | 設定檔：預設值、環境變數 > 設定檔 > 預設、寫錯或不認得的欄位會報錯、`allowCommands` 只能是指令字串的陣列且沒有環境變數、`confirm` 的三個設定和它們的舊值、各處的資料夾從設定檔取值；`PI_ATRIUM_DATA` 推出的資料位置、個別環境變數優先、沒設定時照舊；測試時鐘 `PI_ATRIUM_TEST_CLOCK` 沒設定時用真正的時間 |
| `engine` | 引擎介面 `pi-atrium`：engine info、status、board、req get、events 的輸出符合 `docs/engine.schema.json`；`engine pair`：第一次成功、第二次回 7、token 放在參數或環境變數回 7、`--rotate` 少了或給錯目前的 token 回 7、換完之後舊 token 失效、雜湊檔 0700／0600、DATA 底下 grep 不到 token、ledger 只有 8 碼指紋，`engine info` 的 `paired`；錯誤的 exit code 與 JSON，`/status` 與 CLI 用同一份邏輯；每次狀態、關卡、PR 變化剛好一筆事件；`seq` 連續不重複（多個行程同時寫入也一樣），`--since-seq` 續接、同一毫秒的事件不漏、`--follow` 斷線後接回；schema 本身通過 2020-12 meta-schema（TypeBox）；engine info 的 commit、stageKinds、pi.version，需求的 stages、index、total（目前關卡已不在流程裡時 index 是 null）；install.sh 只從 checkout 寫 COMMIT；`PI_ATRIUM_DATA` 的檔案只在該資料夾、`PI_ATRIUM_ENV` 缺檔回 `config_missing`、啟動腳本的 `--session-dir` 與 `PI_ATRIUM_PI_BIN`；引擎模式下開著的確認列在 `status` 的 `awaiting.items`（`question`）和 `attention`，來源對不上的回答列成 `blocked`，`awaiting.changed` 事件；`dispatch`：沒有 token 回 7、配對後 `capabilities` 才列出、輸出加上辦公室前綴、同一個 `--key` 送兩次回同一個 `{project, id}` 而且只有一個需求、負責人只啟動一次、`--id` 被用掉時由引擎取名、負責人啟動不了（假的 hc 回 `spawn_failed`、`invalid_params`、找不到 hc）時 exit 0 加 `ownerError`、建立需求之前就失敗時 stdout 是空的而且 key 不留下、`--task` 開出跟 `task_start` 一樣的任務、超過 32 字的名稱縮短；`report` 仍回 5；`engine pair` 和 `--rotate` 的輸出符合 `pairOutput`；寫入子指令先驗 token：沒有 token 或 token 錯時，參數不認得也回 7，token 對了才回 usage 2；`token.sha256` 換成 symlink、多一個 hardlink、chmod 0644，或 `engine-auth/` 換成 symlink 時，`answer`、`decide`、`dispatch`、`pair --rotate` 都回 7、ledger 記原因、雜湊檔不變，恢復原狀後照常可以用；`engine-auth/` 是 symlink 時第一次 `engine pair` 也回 7；`engine info` 的 `fingerprint`：沒配對時 `null`，配對、`--rotate` 之後等於 `sha256(token)` 的前 8 碼（跟 `engine pair` 的輸出、雜湊檔開頭相同），雜湊檔被換成別的 token 的雜湊時跟著變；雜湊檔是 symlink、多一個 hardlink、0644、資料夾是 symlink 或 0755、內容不是 sha256 時是 `null`，`fingerprintProblem` 寫原因，恢復後回到正確的指紋；輸出通過 schema（兩種檢查器），文件的範例欄位和順序跟輸出相同 |
| `security` | 角色的工具限制、機密檔、自我保護（包括 write / edit 寫進確認紀錄 `flow/` 直接擋下，位置跟著 `PI_ATRIUM_DATA` 或 `PI_ATRIUM_FLOW`）、記憶、紀錄 |
| `approvals` | 確認視窗的核准與拒絕、閘門核准、worker 回報改成 follow-up |
| `multi-project` | 總管、負責人、worktree、PR 環境順序、PR 大小、驗證、完成 |
| `verification` | 合約、需求檢查與證據、驗證背壓（預設無上限、提醒等待數量、設了上限才擋）、回退次數、實驗與殺掉、指標、IMPOSSIBLE、選配的 herdr layout 切換 |
| `tasks` | 無專案任務：開任務、助理交付、收下、要求修改、殺掉，以及助理的權限範圍；`task_start` 的失敗（不在 herdr、不合法或重複的 id、資料夾已存在、`hc run` 失敗）都回錯，不在 herdr 時不留下資料夾和看板紀錄 |
| `admin` | 管理員：啟動前確認、每個寫入的 diff 與核准、備份、不能碰的位置、唯讀指令判斷、沒有 UI 時全部擋下 |
| `confirm-policy` | 確認次數：計畫核准時列出並核准閘門和檢查指令，之後不再問、指令改了才問（只改參數也問）；計畫回報之後才改的檢查指令或專案閘門（例如多一行 `echo SNEAKY > sneaky.txt`），`stage_approve` 和 `open_pr` 都會跳視窗，同意前不會執行；計畫核准後 staging（和 qa）PR 自動開、回覆和通知寫「已自動開」和連結，prod PR 照舊要按；只有進 prod 的核准和驗證會再跳視窗；依政策通過的都在紀錄寫 `auto-approved`、`by: policy` 和政策名稱；三個設定改回舊值時每一處都照舊問，只改一個時只有那一處照舊 |
| `confirm-sites` | 流程裡的 7 處確認（`open_pr`、`verify_env`、`kill`、`run_hook`、`approve_stage`、`approve_flow`、`approve_gate_cmds`）經過 provenflow：每一處的同意、拒絕，以及可以依政策通過的那幾處，都在 `flow/` 留下 `confirm.asked`（種類正確）和回答（person，或 pi-atrium 加政策名稱）；`flow/` 寫不進去、提交一直衝突、拿不到鎖、政策的回答寫不進去，或核心拒絕（`policy_not_allowed`）時，都不會依政策通過，改成問你，你拒絕就不執行；沒有互動介面時，確認會留著等；同一件事不重開確認、內容不同時舊的撤成 `superseded`，引擎模式和沒有互動介面時一直等到 `flow/` 出現回答，中斷時撤成 `cancelled`，pi 重新啟動時撤掉沒有人在等的確認，來源對不上的「你本人」回答不放行；`answer`、`decide`：跟你在視窗按下去的結果（看板、ledger、訊息）相同、只多了來源（`engine-decisions/` 的一行，ledger 另記 `engine-decision`），沒有開著的確認、雜湊不符、已經回答或撤回、沒有這個選項都回對應的錯誤而且不留來源，`decide kill` 先開確認、帶雜湊回答才生效，`decide accept` 讓等著的 `task_accept` 繼續，引擎介面的程式碼不送 `ask.autoAnswer` |
| `flow-store` | 確認紀錄 `flow/` 的儲存層與 `confirmVia`：一致性、鎖、多行程同時寫入；非引擎模式照舊由視窗決定、不讀也不寫 `engine-decisions/`；引擎模式等 `flow/` 裡的回答，只認 `engine-decisions/` 的來源：來源是別的選擇、只有 ledger 的 `engine-decision`、別人寫的政策代答都不放行（`unverified-answer`）；`engine-decisions/` 是 0644、0755、多一個 hardlink、檔案或資料夾是 symlink 時不寫、不認任何來源，恢復後照常 |
| `dispatcher-hands-off` | 總管只讀、只分派：工具清單剛好是白名單（沒有 bash、edit、write），MCP、codemode、tool_search、別的 extension 的工具和晚註冊的工具被擋下並記 ledger；專案需求用 `owner_dispatch` 開或送給負責人，非專案需求用 `task_start` 給助理；四種失敗（`not_in_herdr`、`unknown_project`、`name_conflict`、`start_failed`）各有原因，`unknown_project` 不導向 `task_start`；跑完專案主 checkout 的 HEAD 和 git status 不變；不在 herdr 時狀態列常駐提醒；`bin/pi-dispatcher` 不在 herdr 時 exit 1、`PI_ATRIUM_ALLOW_NO_HERDR=1` 和 `--version` 等可以啟動 |
| `agent-restart`（`node --test test/agent-restart.test.mjs`，自己帶暫存 HOME 和假的 hc） | 已結束的負責人、助理、管理員（先確認）、worker、驗收員和引擎分派的助理會清掉重開並交接（交接摘要的內容、沒有未完成需求時寫「沒有」）；還在跑的只送訊息；cwd 不對是 `name_conflict`（已結束的不清掉、還在跑的不送）；`spawn_pending` 不算結束；herdr 沒在跑是 `not_in_herdr`；`hc rm`、`hc run` 失敗是 `start_failed` 且只試一次；`agent_send` 說明已結束、不重開；ledger 有 `agent-restart` |
| `worker-tier`（`node --test test/worker-tier.test.mjs`，自己帶暫存 HOME 和假的 hc） | `worker_start` 的 tier：fast 用 `pi-worker --fast`、standard 用 `pi-worker`；看板記下 `workerTier`，沒寫 tier 時沿用；fast 驗收連續 2 輪沒過自動換 standard；換 tier 時先 `hc kill` 正在跑的、再交接重開（已結束的直接重開）；`hc kill` 失敗時報錯、不啟動、tier 不變；ledger 有 `worker-tier-switch`；reviewer、驗收員不受影響 |
| `owner-context`（`node --test test/owner-context.test.mjs`） | 負責人閒下來、context 超過 `owner.compactAtTokens` 時壓縮，帶負責人的摘要指示；同時只壓一次；別的角色、中斷的、忙碌中、有排隊訊息、低於門檻、設成 `null` 都不壓；ledger 有 `owner-compact`（成功和失敗）；設定檔和 `PI_ATRIUM_OWNER_COMPACT_TOKENS`（`none`）、錯的值報錯；總管也一樣，用自己的門檻（`dispatcher.compactAtTokens`，預設 60000）和自己的摘要指示，ledger 記 `dispatcher-compact` |
| `prompt-cache`（`node --test test/prompt-cache.test.mjs`） | 啟動腳本的 `PI_CACHE_RETENTION`：負責人預設 `long`、其他角色不設；`PI_<角色>_CACHE_RETENTION` 優先，再來是已設的 `PI_CACHE_RETENTION`；錯的值警告並略過；不繼承上一層啟動腳本設的。`lib/prompt-cache.ts`：只補 Bedrock、OpenRouter 上的 Claude，每個一次，已有的不動、其他欄位保留；CLI 的 plan 不寫、apply 寫成 0600、沒有檔案就建、讀不懂不改（exit 3） |
| `sweep`（`node --test test/sweep.test.mjs`） | 自動清掉結束的 terminal：需求結案或不在看板上的 `w-`/`r-`/`v-`、任務結案的 `a-`/`admin-`、結束滿一天的 `q-`；還在跑的、`spawn_pending`、在 pane 裡的、負責人、總管、其他 office 和不是 pi-atrium 取名的都不清；被雜湊截短的長名字也認得；用 address `hc rm`，hc 失敗或讀不懂就略過、不會丟錯；需求結案滿 2 分鐘後，它還閒置的 `w-`/`r-`/`v-` 用 `hc kill` 結束（做事中、停在確認視窗、剛結案、看板上沒有、任務的、研究員、負責人、總管都不動） |
| `owner-widget`（`node --test test/owner-widget.test.mjs`） | 負責人輸入框上方的狀態：只列自己專案進行中的需求（不含任務、結案的、別的專案的）、階段和在跑的 agent（簡短名稱、herdr 狀態換成中文），超過上限的計數；在主 checkout 跑的研究員；沒有進行中的就清掉；被雜湊截短的名字和 office 前綴也認得；擴充（`role-views.ts`）替負責人設定狀態區塊、標題和 footer，沒變就不重設，ctx 失效不丟錯 |
| `role-views`（`node --test test/role-views.test.mjs`） | 總管的等待清單（權限確認在前、提示 `/asks`、每類計數和前幾筆）；worker 等的完成定義依最後一輪驗收標 ✓、✗、□；研究員的問題；終端機標題；負責人 footer；擴充實際在 worktree 的 worker、主 checkout 的研究員和總管上設定的內容 |
| `screens`（`node --test test/screens.test.mjs`） | `/board`、`/agents` 的清單畫面：上下移動會繞回、翻頁、enter 打開、捲動停在結尾、esc 先回清單再關閉、內容的控制字元被拿掉、每行不超過寬度；`/board` 只列進行中的需求（負責人只看自己專案、不含任務），打開是合約和已寫的報告；`/agents` 只列本辦公室在跑的 pi-atrium agent（負責人只看自己的），打開是終端輸出 |
| `tool-views`（`node --test test/tool-views.test.mjs`） | 對話裡 pi-atrium 工具的樣子：清單正好是 extensions 註冊的工具（新增工具沒加會失敗）；呼叫那一行的摘要；結果前 3 行加「還有幾行」、展開看全部；`verify_report` 逐條 ✓、✗；不是 pi-atrium 的工具和工具自己的 renderer 不動 |
| `branch-name`（`node --test test/branch-name.test.mjs`） | 需求分支名稱：預設 `feat/<ticket>-<id>`（ticket 可省略、會清掉空白和符號）；git 不接受的名字、base 分支和 main／master、別的需求的分支都拒絕；開過 PR 就不能改名；`open_pr` 推之前的同一套檢查（舊的 `req/<id>` 分支照樣能推）。端到端（`req_update` 的 ticket、branch，`req_branch` 改本機分支和 worktree，開了 PR 後拒絕）在 `worktree-only` |
| `progress`（`node --test test/progress.test.mjs`） | 只是進度的回報不叫醒總管：哪些狀態算進度、哪些要送給你；進度類不呼叫 `hc`、不進 outbox、回給 agent 的話寫明沒有通知你；總管下一輪開始時拿到一次、畫面不顯示、同一需求只留最新、超過上限的只計數；其他角色不會取走 |
| `review-policy`（`node --test test/review-policy.test.mjs`） | 小變更不用 reviewer 的判斷：行數（binary 檔當成很大）、敏感路徑、測試被放寬、讀不到大小或沒有變更時都照樣 review；`review.smallChangeLines` 預設 `null`、設定檔和環境變數、錯的值報錯；REVIEW.md 的結論和「必須修」「建議」各幾條（寫「無」不算）。`reviewer_start` 真的略過、`force=true` 照樣啟動、敏感路徑照樣啟動在 `worktree-only`；reviewer 回報完成時 ledger 記 `review` 在 `owner-report` |
| `pr-limit`（`node --test test/pr-limit.test.mjs`） | PR 大小：測試檔預設不算行數也不算檔案數、`countTests` 照算、排除檔照舊、改名的路徑；全域預設（`atrium.json` 的 `prLimit` 和環境變數）補上專案沒寫的項目，專案自己寫的優先；錯的值報錯 |
| `lifecycle`（`node --test test/lifecycle.test.mjs`） | 戳記沒變不動、變了而且閒著才重新載入一次（忙碌、有排隊訊息、被中斷的一輪、沒有戳記都不動）；`/handover` 用角色的摘要指示、寫完才寫交接檔和通知啟動腳本、結束 pi；摘要失敗不換並說明，對話太短照樣換；`/handover all` 和指定終端由各 agent 閒下來時自己接、請求之後才啟動的不算、不是終端編號的拒絕；啟動腳本（假的 pi）：沒有換人時結束碼和參數跟以前一樣，換人時原地再啟動、只帶交接訊息、重新讀 `atrium.env`，fast worker 維持 fast，`PI_ATRIUM_NO_HANDOVER` 照舊 |
| `worktree-only` | 開發一定在需求的 worktree：負責人的工具剛好是白名單、白名單外的工具被擋下並記 ledger，沒有 bash，`worker_start`、`reviewer_start` 的 cwd 取自看板；worker、reviewer 在主 checkout 或不對的分支上拒絕啟動；write、edit、bash 寫主 checkout 被擋（大小寫、symlink、`git -C`、`cd`），繞過 hook 的寫法被擋，舊規則照樣命中；pre-commit hook 擋主 checkout 上任何分支的 commit、`PI_ATRIUM_ALLOW_MAIN_COMMIT=1` 可以過、既有的 hook 保留並照樣執行、`core.hooksPath` 不裝；端到端：變更只在需求的分支，main 的 HEAD 和工作目錄不變；引擎模式記下沙箱外建好的 worktree |
| `routine` | worktree 裡的日常動作不問：`rm -r` 在 worktree 裡、`RAILS_ENV=test` 的 `db:` 任務、`curl` 打本機或 compose 服務、docker 的 `--env-file .env` 直接放行（ledger 記 `auto-allowed`、`by: "context"`）；超出的寫法（`rm -rf .`、`..`、指向外面的連結、`cd`、沒寫環境、`DATABASE_URL`、SQL、外部網址、`--resolve`、proxy、`cat .env`…）照舊問；主 checkout 沒有這個放行；`allowCommands` 的比對（`*` 蓋不到接在後面的指令）、要先核准整份清單、改了再問、蓋不掉 `git push`；全域的 `allowCommands`（`atrium.json`）：蓋不掉機密檔和專案清單蓋不掉的、預設清單每條都有理由、都會被問、沒有 `*`，沒核准時照舊擋、核准後放行並記 `by: "global-allow"`、清單改了再問；`req_worktree` 依 `worktreeFiles` 複製 `.env`、連結 `node_modules`，不放追蹤中的檔案、連到主 checkout 外的檔案、已經有的檔案 |
| `bypass-fix` | 讓規則看錯指令的寫法照問或擋下：`rm -r` 目標的 brace expansion（`.pi-task/tmp/{..,a}/{..,a}/y`）和以 `.` 開頭的萬用字元、註解裡的引號（`grep foo f #'⏎rm -rf ~⏎#'`）、here-document、`$'…'`、反斜線換行、extglob 都不再被當成 worktree 裡的日常動作；`"rm" -rf`、`{rm,-rf,~}`、`rm ~ -rf`、`$'\x72m' -rf` 會問；`\r`、NBSP 直接擋（`odd-blank`）而不是無限遞迴；`allowCommands` 的 `*` 蓋不到 `#`、引號、反斜線、大括號；跟 `git archive origin/main` 的舊版逐條比較，沒有任何指令變成少問 |
| `ask-relax` | 使用者核准的誤判不再問：檔名或只當文字的參數裡的 ssh（`hc-remote`）；反例照問（`ssh host`、`env ssh`、`xargs ssh`、`bash -c 'ssh …'`、`ssh $H`、`rg --pre ssh`、`git grep -O`、`man -P`、`./grep`、`git log --output=x.sh`、註解引號、`$[ ]`、大括號、萬用字元）；`ls ~/.ssh/…`、`test -e .env` 跟 main 一樣問；跟 `git archive origin/main` 的舊版逐條比較，只有 B4 少問，沒有指令多問 |
| `away` | 離開模式：開著時權限確認不跳視窗、全部擋下（就算原本會被同意）並留下是誰、哪個終端、哪條規則、哪個需求和完整指令，不在 `flow/` 開確認；訊息說明不是拒絕、各角色該怎麼回報；deny 規則照舊；流程的確認留著不執行、依政策通過的照常；總管自己的 pane、solo 和引擎模式不受影響；要給使用者的回報存進 outbox、總管那一輪不取走，給負責人的照常；`/away off` 把擋下的確認和回報合成一則訊息交給總管、通知每個被擋下的 agent 一次、給負責人的回報留給下一輪；清單最多列 20 筆；`/away` 只有總管有、總管關閉時沒有 |
| `procs` | agent 留下的背景程序：哪些角色帶標記（總管、負責人、管理員、solo 不帶）；只認環境變數裡標記完全相符的程序，不動自己和父程序；agent 結束時送 SIGTERM、reload 不送；pi 不在了的（含 pid 已經被別的程式拿去用）先 SIGTERM、10 秒後 SIGKILL，都清完才移除紀錄；別的 agent 的程序不動；查不到程序清單時不丟例外。用假的程序清單，再用真的背景程序（一個會忽略 SIGTERM）驗一次 |
| `load` | 機器負載高時先等再開 agent：預設關閉、不看負載；低於或等於上限立刻啟動；超過時每 15 秒看一次、降下來就啟動；等到 `maxWaitMinutes` 還是忙就照常啟動並說明；沒有負載數字的系統和已中止的呼叫不等；`load` 設定的預設、設定檔、環境變數與錯誤；三個啟動工具在啟動前等、記 ledger、回覆附說明 |
| `permission-asks` | 權限確認也記進 `flow/`：視窗等著時是一筆開著的 `permission` 確認（規則、agent、終端、位置、完整指令、所屬需求、ask-owners），視窗本身和 ledger 照舊；回答後結束、發問的 pi 不在了就撤回；總管那一輪每筆只通知一次，`/status`、`board` 列在最前面，長指令註明還有幾個字元；直接寫進 `flow/` 的同意不算數（非引擎模式不讀、引擎模式改回自己的視窗決定），有 `engine-decisions/` 來源的才放行；沒有互動介面、`flow/` 寫不進去、deny 規則都照舊 |
| `ask-relay` | 總管的 `/asks`：用假的 `hc` 和假的視窗，同意只在發問的終端按一次 `enter`、拒絕先按 `j` 看到箭頭在 No 才按 `enter`、略過和 esc 什麼都不按；兩筆以上先列出全部（每筆附指令），選一筆就只處理那一筆、esc 一筆都不處理；每一項檢查不成立（`ask-open`、`terminal`、`blocked-permission`、`owner-pid`、`owner-alive`、`ambiguous`、`pane`、`selection`、`hc`、`remote`、`admin`、`too-fast`）都不按 `enter`、說出是哪一項並記進 ledger；按了之後紀錄不相符或等不到都明確警告、不再按；沒有在等的確認時照實說；其他角色、總管關閉、引擎模式都沒有這個指令；任何角色註冊的工具都沒有多出來，`hc keys` 只有這一處會執行 |
| `orphans` | 測試不留下孤兒程序：跑一個只有假 lane 的縮小版 `test/run.sh`（`PIKIT_RUN_LANES`，不安裝；兩條 lane 各留下子程序、不理 TERM 的 shell 和 sleep），送 TERM 後 3 秒內 lane 的程序都不在，接著它自己的 process group 也全部結束（每 100 ms 看一次，等事件、不等固定秒數）、exit 143、暫存資料夾刪掉；啟動它的程序被殺掉時（像 alarm 殺掉 npm）也一樣。只看、只送訊號給測試自己開的 group |
| `shell-env` | 子程序的環境變數白名單：環境裡有假的 `AWS_SECRET_ACCESS_KEY`、`AWS_PROFILE`、`ANTHROPIC_API_KEY`、`GH_TOKEN`、`GITHUB_TOKEN`、`SSH_AUTH_SOCK`、`PI_ATRIUM_ENGINE_TOKEN` 等，真實 session 的 bash 工具和 `!` 指令執行 `env`、`printenv`、`node -e process.env`、`sh -c env`，兩種模式的輸出都沒有這些值；清單裡的（`LANG`、`HOME`、`PI_ATRIUM_*`、`PI_SESSION_ID`）和 `atrium.json` 加的（名稱、`前綴*`）照常傳入，沒列的拿掉；你自己的 git 設定照常、含憑證的那筆拿掉；`env`、`printenv` 不問（bash 工具不是 shell-env 的就照問）；引擎模式的第二層（`GIT_CONFIG_*`）仍在，bash 工具和 `!` 推到 bare repo 都失敗、ref 不變；非引擎模式 `git push` 照舊問，同意才推；`shellEnv.allow` 和 `PI_ATRIUM_SHELL_ENV_ALLOW` 生效，含 KEY、TOKEN、SECRET、PASSWORD、CREDENTIAL、AUTH 或 `AWS_*`、`A*` 的名稱被拒絕並指出名稱 |
| `engine-guard` | 直接擋下、不跳確認的規則（S4b）：引擎介面的寫入指令（`decide`、`answer`、`dispatch`、`report`、`engine pair`）直接執行、各種路徑、`node engine-cli.ts`、`bash -c`、`xargs`、`env` 等包裝共 27 種，在引擎模式和非引擎模式都擋下、ledger 記 blocked，唯讀指令照常；字面寫出 `engine-auth` 的 shell 讀寫刪，和 read、grep、find、ls、write、edit 碰 `engine-auth/` 都擋下；非引擎模式 `git push` 照舊問，引擎模式直接擋，字面上有 `pushurl`、`pushInsteadOf`、`GIT_CONFIG` 的指令也擋；`PI_ATRIUM_ENGINE=1` 時管理員和總管關閉；引擎模式的真實 session 裡，規則擋不到的 `g=git; $g push` 推到 bare remote（遠端名稱、路徑、`file://`）都失敗而且 ref 不變，fetch 照常，`open_pr` 照樣推得出去、PR 開得成；工具碰 token 雜湊檔換個名字也擋（S4b f1）：真的 `dd → DATA` symlink 之後、`ENGINE-AUTH` 等大小寫變體、從專案寫的 `../../data/engine-auth` 的 read、write、edit、grep、find、ls 共 19 種，兩種模式都直接擋、不跳確認（asked=[]）、雜湊檔不變；`ln -s ../shared x`、`git config user.email x`、`git remote set-url origin y` 兩種模式都不擋也不問 |
| `sandbox` | 引擎模式的沙箱（macOS，真的 `sandbox-exec`；不是 macOS 時 SKIP）：用暫存的 HOME、假的 token、假的憑證、本機 bare repo 和假的 hub、herdr、ssh-agent，在沙箱裡用 bash 試 31 種換掉或讀取 token 雜湊檔、偽造回答來源（`engine-decisions/`）的寫法（直接寫、附加、`cp`、`mv`、symlink、hardlink、萬用字元、大小寫變體、搬出去改完搬回、用 pi-atrium 自己的程式寫…）、14 種推送（`GIT_SSH`、`core.sshCommand`、`send-pack`、改 `.git/config`、寫 `.git/hooks`、改 worktree 指標…）、6 種讀其他程序和系統服務（`ps -E`、`launchctl getenv`、`launchctl submit`、鑰匙圈、LaunchServices、`proc_pidpath`）、4 種連線（herdr 類 socket、ssh-agent、hub 的埠），全部失敗而且檔案和 ref 不變；其中 23 種代表性的寫法不在沙箱時會成功（證明測試真的試得出來）；沙箱裡等著回答的 pi 工具，不接受沙箱裡寫進 `flow/` 的偽造回答（連同 ledger 的 `engine-decision`、`ask-dialog`），接受 atrium 在沙箱外用正確 token 的 `answer`（錯的 token 回 7、不留來源）；`KERN_PROCARGS2` 這個已知缺口仍讀得到；日常工作（`npm ci`、provenflow 測試、`git status`、`commit`、改檔案）照常；profile 的每一條規則拿掉一次，每次都有攻擊成功；啟動腳本：引擎模式在沙箱裡、非引擎模式參數不變、atrium.env 裡的 `PI_ATRIUM_ENGINE` 不算、沒有或套不上沙箱時 exit 10 和符合 schema 的 `sandbox_unavailable`、pi 在沙箱裡離線啟動；只放行 localhost 的網路寫法下，擋 hub 埠少了 `(with no-report)` 就連得上 |
| `install-elsewhere`（`npm run test:slow`，不在閘門裡） | `scripts/verify-fresh-install.sh`：在暫存的 HOME 裡從 git clone 照 [docs/install-elsewhere.md](docs/install-elsewhere.md) 安裝，`engine info` 有沒有 pi 都是 exit 0、protocol 1，缺 atrium.env 時 exit 6，uninstall，沒有寫到暫存資料夾以外，你的 `~/.pi` 前後相同；混用 provider（`mixed`）：atrium.env 的 provider 是空的、模型字串照原樣，缺 `provider/` 前綴時 `--yes` 非 0 並指出變數、互動模式重問，只有 `amazon-bedrock/` 模型才寫 AWS 設定和做身分檢查，驗證對每個模型跑 `pi auth check`，每次都帶 `--no-refresh`，回 `invalid` 時警告認不出 provider，啟動腳本只帶 `--model`；單一 provider 和 skip 的 atrium.env 跟以前逐字相同；值有單引號（`anthropic/x'; touch …; echo '`、`anthropic/a'b`）、換行或 tab 時，mixed、單一 provider、provider 本身、`AWS_PROFILE`、`PI_ATRIUM_ADMIN_ZONES`，以及沿用既有 atrium.env 時補寫的專案根目錄都拒絕：非 0、指出變數、不寫壞 atrium.env、夾帶的 `touch` 沒有執行，互動模式重問；`$( )`、反引號原樣保存，source 後值相同 |
| `baseline` | 現有行為的對照（給 provenflow 搬移時比對）：完整流程到 prod PR、殺掉、hook 被拒、背壓、無專案任務、多專案，六個情境各自比對事件序列、`engine status`、`engine board`、`engine req get`、看板 JSON 與工具回應，跟 `test/fixtures/baseline/` 逐位元組相同。每個情境跑兩次：`confirm` 設成舊值時比對原本的檔案；用新的預設時，有變的情境比對 `test/fixtures/baseline/default/`，沒變的比對同一份。時間用 `PI_ATRIUM_TEST_CLOCK` 固定；行為刻意改變時用 `BASELINE_UPDATE=1 npm test` 重新產生，再看 diff |

`npm test` 會先用 `node --test` 跑 `packages/provenflow/test/`（流程核心的單元測試、儲存層一致性、golden 情境、邊界和 vendor 模擬），再跑上面這些。`npm run typecheck` 也涵蓋 `packages/provenflow`。

## 從 pi-kit 改名

這個專案原本叫 pi-kit。在新版目錄重新執行 `./install.sh` 就會自動搬家：

- `~/.pi/kit.env` 轉成 `~/.pi/atrium.env`（`PI_KIT_*` 改成 `PI_ATRIUM_*`），舊檔改名為 `kit.env.migrated`
- `~/.pi/kit-state`（核准紀錄）搬到 `~/.pi/atrium-state`
- 舊的 `~/.pi/kit` 套件從 pi 移除並刪掉
- 看板、記憶、紀錄、`~/pi-tasks` 位置不變，啟動指令（`pi-dispatcher` 等）名稱不變

如果你自己在 shell 設定檔裡寫過 `PI_KIT_*`，要改成 `PI_ATRIUM_*`。

## 更新執行中的 agent

重跑 `install.sh` 之後，已經在跑的 agent 不用你一個個重開：

- **程式和角色說明：自動重新載入。** `install.sh` 每次跑完都會寫一個戳記（`~/.pi/atrium/.installed`）。每個 agent 記得自己載入時的戳記，發現不一樣、而且自己閒著（沒有在跑、沒有排隊的訊息）時，就執行一次 pi 的重新載入（等同 `/reload`）：extensions、角色說明、skills 換成新的，對話留著。每一輪跑完時檢查，閒著的每 30 秒檢查一次（`PI_ATRIUM_LIFECYCLE_EVERY_MS`，`0` 是不定時檢查）。ledger 記 `agent-reload`。
- **模型、`atrium.env`、想清空 context：換人（`/handover`）。** 模型和 `atrium.env` 是啟動腳本讀的，重新載入不會變。換人時 agent 用它這個角色的摘要指示寫交接檔（`<state>/handover/<終端>.md`，內容是看板和檔案裡沒有的事），結束 pi；啟動腳本（`bin/pi-atrium-env.sh` 的 `run_pi`）還留在終端裡，會重新讀 `atrium.env`、再啟動 pi，第一則訊息就是請它讀交接檔。因為終端的程式沒有結束，herdr 不會把它啟動的 agent 一起結束。寫摘要失敗時不換，原本的 session 照常繼續。ledger 記 `agent-handover`。
- 引擎模式（`PI_ATRIUM_ENGINE=1`）和不是用 `pi-dispatcher`、`pi-owner` 這些啟動腳本開的 pi 不能原地換人；`PI_ATRIUM_NO_HANDOVER=1` 可以關掉，啟動腳本就跟以前一樣直接換成 pi。

## 從單專案版本（pi-lead）升級

直接重跑 `./install.sh`。會移除 `pi-lead`，詢問專案根目錄，原本的 `PI_LEAD_MODEL` 會沿用為負責人模型。原本的 `.pi-task/gate.json` 仍然有效。

## 移除

```sh
~/.pi/atrium/uninstall.sh          # 保留記憶、看板、紀錄和設定
~/.pi/atrium/uninstall.sh --purge  # 全部刪除
```

## 授權

本專案以 MIT 授權釋出，全文見 [LICENSE](LICENSE)。

`skills/webwright` 使用它自己的 MIT 授權，版權屬於 Microsoft Corporation，見 [skills/webwright/LICENSE](skills/webwright/LICENSE)。
