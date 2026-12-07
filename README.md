# pi-atrium

用 pi + herdr 同時管理多個專案。模型可以用 pi 支援的任何來源（Amazon Bedrock、Anthropic、OpenAI、OpenRouter…），也可以不設定，直接用 pi 自己的預設。

- **你只跟總管對話**。總管會判斷需求屬於哪個專案，交給該專案的負責人；不屬於任何專案的事（查資料、整理檔案、一次性腳本、維運）交給助理直接做。
- **每個專案有一個負責人**，常駐在 herdr 裡，從規劃一路盯到 prod PR。每個需求都有自己的分支、worktree 和一個 worker。
- **先寫合約再寫程式**：每個需求都有目標、護欄、完成定義和檢查指令。worker 只拿到合約，做法自己決定。
- **PR 帶著證據**：專案閘門加上需求自己的檢查都過了才能開 PR，結果記在看板和 PR 內文裡。
- **PR 依環境分階段**：預設先開 staging PR，你確認 staging 驗證通過後，才開 prod PR。PR 有大小上限。每個專案可以用 `flow` 自訂關卡順序。
- **驗證是瓶頸，所以有背壓**：等你驗證的 PR 太多時，就不再開新的。
- **實驗要能殺掉**：不確定的點子用實驗的方式做，附指標、殺掉日期和影響範圍，到期由你決定留或殺。
- 負責人每次切換階段、卡住或需要你決定時，都會經由總管回報。所有需求都在跨專案看板上。
- **全域設定與 skills 由管理員處理**，它做的每一件事都要你核准。
- 危險操作、push 與開 PR、環境驗證、記憶寫入，一律由你核准。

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
| 垃圾也會規模化；真正的速度是你能負責上線的數量 | 每個需求都要有可檢查的完成定義；檢查要你核准才會執行；PR 附上證據 |
| 驗證是瓶頸 | 等你驗證的 PR 超過上限（預設 3 個，`PI_ATRIUM_MAX_AWAITING`），就不再開新 PR；總管每次都先列出等你處理的事 |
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
```

需求：Node 22.19 以上、git、GitHub CLI（`gh auth login`）。重複執行沒關係，會更新程式，保留你的設定、看板和記憶。

安裝時會先問模型來源（provider）：
- **直接按 Enter（skip）**：不設定，所有角色都用 pi 自己的預設。第一次打開 pi 時用 `/login` 登入（例如 Claude 訂閱或 API key）、`/model` 選模型。
- **`amazon-bedrock`**：會再問 AWS profile 和 region。
- **其他 provider**（`anthropic`、`openai`、`openrouter`…）：只問各角色的模型；登入用 pi 的 `/login <provider>` 或對應的 API key 環境變數，atrium.env 不存任何金鑰。

各角色的模型都可以留空，留空就用 pi 的預設。之後想改，執行 `./install.sh --reconfigure`。

| 項目 | 位置 |
| --- | --- |
| pi-atrium 本體 | `~/.pi/atrium/`（註冊為 pi package） |
| 模型來源、模型、專案根目錄 | `~/.pi/atrium.env` |
| 啟動指令 | `~/.local/bin/pi-dispatcher`、`pi-owner`、`pi-worker`、`pi-reviewer`、`pi-assistant`、`pi-admin` |
| herdr templates | `~/.config/herdr-core/templates/pi-owner.md`、`pi-worker*.md`、`pi-reviewer.md`、`pi-assistant.md`、`pi-admin.md` |
| 需求看板 | `~/.pi/board/<專案>/<需求 id>.json` |
| 做不到的事 | `~/.pi/impossible.json` |
| 無專案任務的資料夾 | `~/pi-tasks/<任務 id>/`（`PI_ATRIUM_TASKS_ROOT` 可改） |
| 管理員改過的檔案備份 | `~/.pi/atrium-state/backups/<時間>/` |
| 專案記憶 | `~/.pi/memory/<git remote>/` |
| 全域規則 | `~/.pi/agent/AGENTS.md`（已存在就不覆蓋） |
| 成本與操作紀錄 | `~/.pi/ledger/YYYY-MM.jsonl` |

專案根目錄（`PI_ATRIUM_PROJECTS_ROOT`，預設 `~/projects`，可用 `:` 分隔多個）底下，每個 git repo 就是一個專案。

需求的 worktree 建在 herdr 的 worktree 資料夾：Herdr App 設定裡的 `worktrees.directory`，預設 `~/.herdr/worktrees`，路徑是 `<目錄>/<repo>/req-<需求 id>`，跟你在 Herdr App 用「New worktree」建的放在一起，側邊欄會收在所屬 repo 底下。要另外指定位置可以在 `atrium.env` 設 `PI_ATRIUM_WORKTREES`。移除時建議用 Herdr App 的 Remove worktree。

## 使用

1. 在 Herdr App 開一個分頁執行 `pi-dispatcher`（或 `hc run --name dispatcher pi-dispatcher`，再 `hc attach dispatcher`）。
2. 直接跟總管說需求。判斷不出專案時它會問你。
3. 負責人會回報計畫（目標、完成定義，以及需要你先開始處理的真正約束），**等你確認才開工**。你回總管就好，總管會轉達。
4. 實作、專案閘門、需求檢查、review 都過了，負責人會開 staging PR，你核准 push 後就會開。PR 內文會附上完成定義和驗證證據。
5. staging merge、部署、驗證都由你處理。驗證沒問題時跟總管說，它會跳確認視窗，你核准後負責人才會開 prod PR。
6. prod PR merge 後，負責人標記完成。

指令：
- `/status`：先列出等你處理的事（等驗證的 PR、過期的實驗、等你收下的任務、待確認的計畫、卡住的事），再列出整個看板；加 `all` 會包含已結束的
- `/metrics [天數]`：三個訊號，預設看過去 30 天
- `/impossible`：agent 還做不到的事，★ 代表模型更新過、可以重試
- `/gate`：跑測試閘門；`/memory`：專案記憶；`/ledger`：本月成本

每週看一次 `/metrics`。回退率偏高，就先補檢查、把 PR 切小，再加量；等你決策的時間偏長，就先清掉 `/status` 上的項目，再開新需求。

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
| `~/.pi/atrium.env`：模型與資料夾 | 核准紀錄、需求看板、成本紀錄、IMPOSSIBLE |
| herdr 的設定：templates、Herdr App 的設定 | 專案記憶（由負責人提案） |
| 你自己加在 `PI_ATRIUM_ADMIN_ZONES` 的資料夾 | 所有憑證與機密檔 |

影響特別大的檔案（全域 extension、settings.json、SYSTEM.md、MCP），確認視窗最上面會有 ⚠ 提醒：這些會在每一個 agent 裡生效，甚至可能影響安全機制。

**要改 pi-atrium 本身**（權限規則、角色規則、extensions）不經過管理員，而是把 `~/Projects/pi-atrium` 當成一個專案：負責人寫合約、`npm test` 當閘門、review、開 PR，merge 之後由你執行 `./install.sh` 套用。這樣安全機制的每次修改都有測試和紀錄。

### 需求的階段

| 階段 | 意思 |
| --- | --- |
| queued | 已接下，等空出位置（每個負責人同時最多 3 個） |
| planning | 規劃中，正在寫合約 |
| plan_review | 計畫待你確認 |
| implementing | worker 實作中 |
| verifying | 專案閘門、需求檢查、review、逐條對照完成定義 |
| in_pr | PR 階段：看板會顯示每個環境「PR 已開，等驗證」或「已驗證」 |
| delivered | 任務已交付，等你確認收下（只有無專案任務） |
| blocked | 卡住，需要你決定（規格、PR 要拆、修不好、等權限核准） |
| done | 最後一個環境的 PR 已 merge（實驗的 done 代表留下來） |
| killed | 你決定殺掉（附理由） |
| cancelled | 重複或不再需要 |

卡住時沒有 agent 會空轉：負責人回報後就去處理其他需求，或待命不花 token，等你經由總管回覆。總管每次啟動都會先讀看板，主動告訴你有哪些需求在等你。

### 專案設定

第一次在某個專案工作時，負責人會跟你確認後，寫在主 checkout 的 `.pi-task/project.json`。專案自己有 commit `.pi/project.json` 的話，優先用那份。

```json
{
  "gate": { "commands": ["bin/rails test", "bundle exec rubocop"], "timeoutSec": 900 },
  "branchFrom": "main",
  "environments": [ { "name": "staging", "base": "staging" }, { "name": "prod", "base": "main" } ],
  "prLimit": { "maxLines": 400, "maxFiles": 20, "exclude": ["*.lock", "db/schema.rb"] }
}
```

- 需求分支從 `branchFrom`（遠端的 `origin/<branchFrom>`）分出去，所以 prod PR 只會包含這個需求的變更。
- `environments` 依序開 PR，前一個環境沒驗證就開不了下一個。
- `flow`（選填）：自訂關卡順序，見下一節。有 `flow` 時，環境由 `flow` 裡的 PR 關卡決定。
- `prLimit` 用 `git diff --numstat` 計算，跟 GitHub 上看到的一樣；lockfile、schema、snapshot 預設不計。超過上限不開 PR，負責人會提議拆成幾個小需求。
- `.pi-task/` 會加進 `.git/info/exclude`，客戶 repo 不會多出任何檔案。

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
| `approve` | 你 | 跟總管說同意，`stage_approve` 跳確認視窗 |
| `implement` | 負責人 | worker commit 後，`stage_done`；這個關卡之前的關卡沒完成，不能建 worktree 開工 |
| `gate` | 負責人 | `stage_done` 跑專案閘門和需求檢查，全過才算 |
| `hook` | 負責人 | `stage_done` 由 pi-atrium 在 worktree 執行 `run`；環境變數有 `PI_ATRIUM_PROJECT`、`PI_ATRIUM_REQ`、`PI_ATRIUM_TITLE`、`PI_ATRIUM_BRANCH`、`PI_ATRIUM_STAGE`、`PI_ATRIUM_PRS`（JSON） |
| `pr` | 負責人 | `open_pr`（env=name），每次都要你核准 push；`maxLines` / `maxFiles` 可以覆蓋專案上限 |
| `verify` | 你 | 跟總管說驗證通過，`req_verify` 跳確認視窗 |
| `wait` | 負責人 | `stage_done` 檢查 PR 是否 merge（目前只支援 `"for": "merged"`） |

- 關卡一定依序完成；`id` 可以省略，會自動產生。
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

| 角色 | 啟動 | 模型 | 可以做的事 |
| --- | --- | --- | --- |
| 總管 | `pi-dispatcher` | `PI_DISPATCHER_MODEL` | 讀所有專案、啟動負責人、開無專案任務（`task_start`）、轉達、查看板和指標、記錄你確認的驗證（`req_verify`）和核准（`stage_approve`）、收下（`task_accept`）與殺掉（`req_kill`）。不寫檔案 |
| 負責人 | `pi-owner`（總管啟動） | `PI_OWNER_MODEL` | 寫合約（`req_define`）、建 worktree（`req_worktree`）、派 worker 和 reviewer、開 PR（`open_pr`）、記錄做不到的事、提案記憶。只寫 `.pi-task/` |
| worker | `pi-worker` | `PI_WORKER_MODEL` | 在需求的 worktree 實作並 commit，記憶唯讀 |
| fast worker | `pi-worker --fast` | `PI_FAST_MODEL` | 同上，用便宜模型 |
| reviewer | `pi-reviewer` | `PI_REVIEW_MODEL` | 唯讀，只寫 `.pi-task/REVIEW.md` |
| 助理 | `pi-assistant`（總管啟動） | `PI_ASSISTANT_MODEL` | 無專案任務：在任務資料夾裡讀寫、執行指令，交付 RESULT.md。不能碰專案的需求和 PR |
| 管理員 | `pi-admin`（總管啟動，先經你確認） | `PI_ADMIN_MODEL` | 全域設定與 skills。每個寫入（附 diff）和每個非唯讀指令都要你核准，改之前自動備份 |

直接執行 `pi` 是 solo 模式：只套用權限確認閘、記憶和紀錄，沒有角色限制。

## 安全性

### 用 Bedrock 時最重要的一件事：agent 只拿得到 Bedrock 權限

用 Bedrock 時，agent 執行的所有指令都會帶著 `atrium.env` 裡的 `AWS_PROFILE`。確認閘是用 regex 比對指令，擋得住模型犯錯，擋不住刻意繞過（例如把指令寫進腳本再執行）。真正的防線是讓這個 profile 只能呼叫模型：

1. 在 IAM Identity Center 建一個 permission set（或一個 IAM role），只掛 `aws/bedrock-only-policy.json`
2. 在 `~/.aws/config` 建一個專用 profile（例如 `pi-bedrock`）指向它
3. `./install.sh --reconfigure`，AWS profile 填 `pi-bedrock`

安裝結束時會顯示 agent 實際用的 AWS 身分，請確認不是你平常的管理員帳號。

### 確認閘會攔什麼

| 類別 | 例子 |
| --- | --- |
| 刪除與覆寫 | `rm -r`、`git reset --hard`、`git clean -f`、`git branch -D` |
| 對外動作 | `git push`、`gh pr merge`、`gh api -X POST`、`gh gist` |
| 機密 | `.env`、`config/master.key`、`rails credentials:show`、`~/.aws`、`~/.ssh`、`printenv`、Keychain |
| 雲端與基礎設施 | `aws`（`sts get-caller-identity` 除外）、`gcloud`、`az`、`kubectl apply/delete`、`terraform apply` |
| 資料外傳 | `curl -d/-F/-T/-X POST`、`scp`、`rsync` 到遠端、`nc`、`ngrok` |
| 其他機器 | `ssh`、`hc run/exec --on`、`hc machine add` |
| production | `RAILS_ENV=production`、`kamal deploy`、破壞性資料庫指令 |
| 代為核准 | `hc keys`、`hc send --force` |
| 改安全機制本身 | 改 `~/.pi/atrium`、`~/.pi/agent`、核准紀錄、需求看板、herdr 設定、`pi install/remove`（全域設定只有管理員能改，而且每次都要你核准） |

另外：read / grep / find 讀機密檔要確認；write / edit 不能改 pi-atrium 本身、核准紀錄和看板；寫到專案外要確認。沒有互動介面時一律擋下。

跳確認時 pi 會自動向 herdr 回報 `blocked (permission)`，負責人會收到通知並經由總管告訴你是哪個 terminal，你到該 pane 或用手機核准。總管和負責人都不能代你按（`hc keys`、`hc send --force` 會被攔）。規則在 `extensions/permission-gate.ts` 的 `BASH_RULES`。

### 檢查指令也要先核准

合約裡的 `checks` 是 agent 寫的 shell 指令，所以跟專案閘門一樣：每組指令第一次執行前會列給你看、等你核准，內容改了要重新核准。

### PR 與環境驗證

- push 和開 PR 只能透過 `open_pr`，每次都要你核准；手動 `git push`、`gh pr create` 也會被攔。
- 「某個環境驗證通過」和「殺掉」只能由你在總管那裡確認（`req_verify`、`req_kill` 會跳確認視窗），agent 的回報不算數。前一個環境沒驗證，下一個環境的 PR 開不了。
- PR 超過大小上限就不開，必須拆需求。

### PR 外掛與 token

- token 放在 `~/.pi/atrium-credentials.env`（權限 600），只有外掛自己會讀；agent 要讀這個檔會跳確認。token 不會出現在專案設定、repo 或指令參數裡。
- 你自己的外掛會用你的憑證連到 PR 平台，所以每個外掛檔第一次執行前會列出內容等你核准，內容一改就要重新核准。agent 不能寫進 `~/.pi/atrium-plugins`；管理員可以，但每個寫入都要你核准。
- 不管用哪個平台，push 和開 PR 每次都要你核准；手動 `glab mr create`、`gh pr create` 一樣會被攔。

### 流程要先核准

`flow` 寫在專案設定裡，等於 repo 可以改你的流程：拿掉你的核准關卡、塞進 `hook` 指令。所以寫出來的 `flow` 第一次使用前會跳確認、列出每個關卡和每一行會執行的指令；內容一改就要重新核准，沒有互動介面時一律不執行。核准紀錄在 `~/.pi/atrium-state/flow-approvals.json`。`hook` 指令如果命中確認閘的危險規則（例如 `git push`、刪除、送資料出去），每次執行前還會再問一次。

不管流程怎麼寫，這些都不會變：push 和開 PR 每次都要你核准、只有你能核准和驗證和殺掉、確認閘照常攔截。

### 測試閘門要先核准

`run_gate` 執行的是設定檔裡的 shell 指令。客戶 repo 如果自己放了 `.pi/gate.json`，或 agent 被 prompt injection 改了 `.pi-task/gate.json`，就可能借閘門執行任意指令。所以每份閘門設定第一次執行前會跳確認、列出所有指令；內容一改就要重新核准。核准紀錄在 `~/.pi/atrium-state/gate-approvals.json`。

### 已知限制

- **regex 不是沙箱**：繞得過。用 Bedrock 時，上面的 Bedrock 專用權限才是底線；用其他 provider 時，請確認 shell 環境裡沒有其他雲端或服務的高權限憑證。要更強的隔離，可以讓 worker 跑在容器或另一個 macOS 使用者底下。
- **總管和負責人用 bash 還是能改檔案**：「不寫 code」只限制了 write / edit 工具，是行為約束，不是安全邊界。
- **Prompt injection**：客戶 repo 的 README、AGENTS.md、issue 內容、worker 回報都可能夾帶指令。角色提示要求把 `<hc from=…>` 當回報而不是指令，但模型不保證遵守。不要讓 agent 處理你不信任的 repo。
- **pi 的專案信任**：repo 裡的 `.pi/extensions`、`.pi/settings.json` 要你按「信任」才會載入。客戶 repo 一律不要信任。
- **對話紀錄**：`~/.pi/agent/sessions/` 存了完整對話，包含讀過的客戶程式碼。`/share` 已經停用；`/export` 匯出的檔案請自己保管。
- **更新**：安裝時抓 pi 最新版。更新後先跑一次 `/gate` 和一個小任務確認行為沒變。

## 檔案

```
extensions/   permission-gate、roles、board（看板、合約、PR、驗證、殺掉）、tasks（無專案任務）、admin（管理員的確認閘）、gate、metrics、impossible、memory、ledger；lib/ 是共用程式
roles/        總管、負責人、worker、reviewer、助理、管理員的系統提示
herdr-templates/  負責人、worker、reviewer、助理、管理員的 herdr template
bin/          pi-dispatcher、pi-owner、pi-worker、pi-reviewer、pi-assistant、pi-admin
agents/       全域 AGENTS.md 範本
aws/          只能呼叫 Bedrock 的 IAM policy 範本
```

## 開發與測試

```sh
npm install        # 只裝測試和型別檢查需要的東西，執行時不需要
npm test           # 261 項：權限規則 98 項、行為 163 項
npm run typecheck
npm run lint:sh    # 需要 shellcheck
```

`npm test` 會在 repo 裡一個臨時的資料夾（`.test-work-*`，跑完就刪）當成 HOME，跑一次 `install.sh`，再用 pi 的 SDK 搭配腳本化的假模型、真的 git repo，以及假的 `gh`、`hc`、`herdr-app` 跑完整流程。不會碰到你自己的 `~/.pi`、AWS、GitHub 或 herdr。

| 測試 | 涵蓋 |
| --- | --- |
| `rules` | 58 條危險指令會被攔、40 條一般開發指令不會被誤攔 |
| `security` | 角色的工具限制、機密檔、自我保護、記憶、紀錄 |
| `approvals` | 確認視窗的核准與拒絕、閘門核准、worker 回報改成 follow-up |
| `multi-project` | 總管、負責人、worktree、PR 環境順序、PR 大小、驗證、完成 |
| `verification` | 合約、需求檢查與證據、驗證背壓、回退次數、實驗與殺掉、指標、IMPOSSIBLE |
| `tasks` | 無專案任務：開任務、助理交付、收下、要求修改、殺掉，以及助理的權限範圍 |
| `admin` | 管理員：啟動前確認、每個寫入的 diff 與核准、備份、不能碰的位置、唯讀指令判斷、沒有 UI 時全部擋下 |

## 從 pi-kit 改名

這個專案原本叫 pi-kit。在新版目錄重新執行 `./install.sh` 就會自動搬家：

- `~/.pi/kit.env` 轉成 `~/.pi/atrium.env`（`PI_KIT_*` 改成 `PI_ATRIUM_*`），舊檔改名為 `kit.env.migrated`
- `~/.pi/kit-state`（核准紀錄）搬到 `~/.pi/atrium-state`
- 舊的 `~/.pi/kit` 套件從 pi 移除並刪掉
- 看板、記憶、紀錄、`~/pi-tasks` 位置不變，啟動指令（`pi-dispatcher` 等）名稱不變

如果你自己在 shell 設定檔裡寫過 `PI_KIT_*`，要改成 `PI_ATRIUM_*`。

## 從單專案版本（pi-lead）升級

直接重跑 `./install.sh`。會移除 `pi-lead`，詢問專案根目錄，原本的 `PI_LEAD_MODEL` 會沿用為負責人模型。原本的 `.pi-task/gate.json` 仍然有效。

## 移除

```sh
~/.pi/atrium/uninstall.sh          # 保留記憶、看板、紀錄和設定
~/.pi/atrium/uninstall.sh --purge  # 全部刪除
```
