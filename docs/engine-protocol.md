# pi-atrium 引擎介面（engine protocol）

> **版本 1，草案，待 atrium 團隊（Yuna）確認。**
> 欄位、子指令名稱和事件型別在確認前都可能改；確認後的變更規則見〈版本與相容性〉。

atrium 把 pi-atrium 當成工作流程引擎時，只透過這份文件描述的介面互動：一支指令 `pi-atrium`，每個子指令輸出 JSON。不綁語言、不綁行程，換引擎時只要另一個引擎提供同名子指令、同樣的輸出格式即可。atrium 那一側只需要一個設定：引擎指令（例如 `engine.command = "pi-atrium"`）。

機器可讀的定義在 [`engine.schema.json`](engine.schema.json)（JSON Schema 2020-12）。文件與 schema 不一致時，以 schema 為準並回報。

## 範圍

| 子指令 | 狀態 | 用途 |
| --- | --- | --- |
| `engine info` | 第一階段實作 | 引擎名稱、版本、協定版本、能力 |
| `status` | 第一階段實作 | 等使用者處理的事（含等驗證的數量），加上看板 |
| `board` | 第一階段實作 | 看板上的需求 |
| `req get` | 第一階段實作 | 一個需求的完整內容與歷程 |
| `events` | 第一階段實作 | 看板變化的事件串流（JSONL） |
| `dispatch` | **草案，尚未實作** | 把使用者的需求交給專案負責人 |
| `decide` | **草案，尚未實作** | 使用者的驗證、核准、殺掉、收下 |

第一階段全部是**唯讀**：不改看板、不啟動 agent、不呼叫 PR 平台。`dispatch` 與 `decide` 待與 atrium 團隊確認安全機制（R1，見最後一節）後才實作。

## 共通約定

### 呼叫

```sh
pi-atrium <子指令> [參數...]
```

- 安裝後指令在 `~/.local/bin/pi-atrium`（pi-atrium 本體的 `bin/pi-atrium`）。它會讀 `PI_ATRIUM_ENV` 指定的 atrium.env（沒設定時讀 `~/.pi/atrium.env`，沒有也可以），再用 node 執行 `extensions/lib/engine-cli.ts`；需要 Node 22.19 以上。
- `engine status`、`engine board`、`engine req get`、`engine events` 跟不加 `engine` 的寫法完全相同，兩種都可以用。
- 輸出一律是 JSON，寫在 stdout；`events` 以外的子指令輸出**恰好一個** JSON 物件加一個換行。
- 每個輸出物件（`events` 則是每一行）都帶 `"protocol": 1`。
- 時間一律是 ISO 8601 UTC 字串（例如 `2026-12-07T15:04:05.000Z`），日期（`killBy`）是 `YYYY-MM-DD`。
- 文字欄位（`title`、`note`、`statusLabel`…）是給人看的，語言跟引擎設定一致（目前是繁體中文）；程式判斷只用識別字欄位（`status`、`kind`、`type`）。
- 需求的識別是 `project` + `id`，在參數裡寫成 `<project>/<id>`。不屬於任何專案的任務，`project` 是 `_tasks`。

### 資料位置

引擎讀的是自己的資料，路徑規則跟 pi-atrium 其他部分一樣（`extensions/lib/common.ts`）。atrium 要讓引擎讀另一份資料（每個 office 一份、測試），設定環境變數即可，不需要額外參數。

| 環境變數 | 作用 |
| --- | --- |
| `PI_ATRIUM_DATA` | 一個 office 的資料根目錄。設定後，下表的資料預設都放在它底下（括號內是相對位置）；agent 的對話紀錄也改放 `<PI_ATRIUM_DATA>/sessions`（啟動腳本會傳 `--session-dir` 給 pi），不再寫進 `~/.pi`。沒設定時一切照舊 |
| `PI_ATRIUM_STATE` | 狀態資料夾（`atrium-state/`，預設 `~/.pi/atrium-state`） |
| `PI_ATRIUM_EVENTS` | 事件檔（預設 `<狀態資料夾>/events.jsonl`） |
| `PI_ATRIUM_BOARD` | 看板（`board/`，預設 `~/.pi/board`） |
| `PI_ATRIUM_LEDGER` | 成本與操作紀錄（`ledger/`，預設 `~/.pi/ledger`） |
| `PI_ATRIUM_MEMORY` | 專案記憶（`memory/`，預設 `~/.pi/memory`）。每個 office 的專案記憶各自分開 |
| `PI_ATRIUM_TASKS_ROOT` | 無專案任務的資料夾（`tasks/`，預設 `~/pi-tasks`；`atrium.json` 的 `tasksRoot` 優先於 `PI_ATRIUM_DATA` 推出的預設） |
| `PI_ATRIUM_IMPOSSIBLE` | 做不到的事（`impossible.json`，預設 `~/.pi/impossible.json`） |
| `PI_ATRIUM_CONFIG` | 設定檔（`atrium.json`，預設 `~/.pi/atrium.json`） |
| `PI_ATRIUM_ENV` | 這個 office 的 atrium.env（模型、帳號）。**有設定但檔案不存在時，引擎和啟動腳本都回 `config_missing` 並結束**，絕不退回 `~/.pi/atrium.env`（每個 office 各自計費） |
| `PI_ATRIUM_PI_BIN` | 啟動腳本執行的 pi（預設 PATH 上的 `pi`）；`engine info` 的 `pi.version` 也看它 |

優先順序：個別的環境變數 > `PI_ATRIUM_DATA` 推出的位置 > `~/.pi` 底下的預設。

### 錯誤

失敗時 exit code 不為 0，stdout 不輸出任何東西，stderr 是一個 JSON 物件：

```json
{ "protocol": 1, "error": { "kind": "not_found", "message": "找不到需求 shop/add-cart" } }
```

| `kind` | exit code | 意思 |
| --- | --- | --- |
| `usage` | 2 | 子指令或參數不對 |
| `not_found` | 3 | 指定的專案或需求不存在 |
| `protocol` | 4 | 呼叫端要求的協定版本，這個引擎不支援 |
| `unsupported` | 5 | 子指令存在於協定中，但這個引擎沒實作（例如第一階段的 `dispatch`、`decide`） |
| `config_missing` | 6 | `PI_ATRIUM_ENV` 指定的設定檔不存在（引擎和啟動腳本都一樣，不會改用 `~/.pi` 的設定） |
| `io` | 1 | 讀不到資料（權限、損毀的檔案…） |
| `internal` | 1 | 其他錯誤 |

`message` 給人看；程式只看 `kind`。之後可能加新的 `kind`，呼叫端遇到不認得的 `kind` 要當成 `internal` 處理。

### 指定協定版本

每個子指令都接受 `--protocol <n>`。引擎不支援 `n` 時回 `protocol` 錯誤。不帶時，引擎用它支援的最新版本回答，呼叫端應先看 `engine info` 的 `protocols`。

## 子指令

### `engine info`

輸入：無。

```json
{
  "protocol": 1,
  "engine": "pi-atrium",
  "version": "0.7.0",
  "commit": "abe0efe5d0769983abc4db0e1c4234d2ca004ad5",
  "protocols": [1],
  "capabilities": ["status", "board", "req", "events"],
  "stageKinds": ["approve", "implement", "gate", "hook", "pr", "verify", "wait"],
  "pi": { "version": "1.5.2" }
}
```

- `version`：引擎自己的版本（pi-atrium 的 `package.json`）。
- `commit`：pi-atrium 的 commit。`install.sh` 安裝時寫進安裝目錄的 `COMMIT`；直接在 repo 裡執行時用 `git rev-parse HEAD`；都拿不到時是 `null`。
- `stageKinds`：流程關卡的種類，也就是需求 `stages[].kind` 和 `stage.type` 可能的值。之後可能增加。
- `pi.version`：啟動腳本會執行的 pi（`PI_ATRIUM_PI_BIN`，否則 PATH 上的 `pi`）的版本；拿不到時是 `null`。
- `protocols`：支援的協定版本。
- `capabilities`：實作了哪些子指令。目前是 `status`、`board`、`req`、`events`；`dispatch`、`decide` 是草案。呼叫端看到才去用，沒列出的子指令回 `unsupported`。

### `status`

輸入：`[--all]`（`requirements` 也包含已結束的需求；`awaiting` 和 `attention` 永遠只看進行中的）。

```json
{
  "protocol": 1,
  "generatedAt": "2026-12-07T15:04:05.000Z",
  "eventsSeq": 42,
  "awaiting": {
    "count": 2,
    "limit": null,
    "items": [
      { "project": "shop", "id": "add-cart", "kind": "verify", "reqKind": "requirement", "title": "購物車", "env": "staging", "url": "https://github.com/acme/shop/pull/12" }
    ]
  },
  "attention": [
    { "kind": "verify", "items": [ { "project": "shop", "id": "add-cart", "title": "購物車", "detail": "staging https://github.com/acme/shop/pull/12" } ] }
  ],
  "requirements": [ "…Requirement，見下方…" ]
}
```

- `eventsSeq`：讀看板之前最後一筆事件的 `seq`（還沒有事件時是 `0`）。接著用 `events --since-seq <eventsSeq> --follow` 追後續變化，就不會漏；可能會看到一兩筆 `status` 已經反映的變化，照常套用即可。
- `awaiting`：等使用者的事。`count` 是數量，`limit` 是設定的背壓上限，`null` 表示無上限（預設）。atrium 用 `count` 顯示提醒。
  - 目前列的都是等使用者驗證的 PR：一個需求可能有多個環境的 PR 在等，每個 PR 一個 `item`，`count` 就是 PR 的數量。
  - `item.kind`：**為什麼在等使用者**，跟 atrium 的 `attention[].kind`（Need.kind）一致。pi-atrium 自己 `attention[].kind` 的值不同（`verify`、`overdue_experiment`、`accept`、`approve`、`plan_review`、`blocked`），目前只有 `verify` 共用。`verify` 是 pi-atrium 先使用、atrium 目前還沒有的值（atrium 的 Need.kind 還沒有它）。值：

    | `kind` | 意思 |
    | --- | --- |
    | `verify` | 等使用者在某個環境驗證（`env`、`url` 是那個 PR） |
    | `plan` | 等核准計畫或閘門指令 |
    | `land` | 等合併 |
    | `question` | 等使用者選擇或回答 |
    | `stuck` | 卡住了 |
    | `refused` | 宿主擋下了一個動作 |

    pi-atrium 目前只會給 `verify`。之後可能出現其他值，呼叫端遇到不認得的值時，直接顯示 `title`。
  - `item.reqKind`：那個需求的種類（`requirement` 或 `task`，同 Requirement 的 `kind`）。`item.title` 是需求的標題。
  - 預留的選用欄位：`askId`（等的是哪一個提問）和 `choices`（`[{ id, label, risk?, default? }]`，對應 provenflow 的 `Ask.choices`）。流程裡的 7 處確認已經記在 provenflow 的 flow store（資料夾的 `flow/`，見 README〈確認次數〉），但 `engine status` 和 `attention` 還沒讀它：目前不列提問，`count` 也不算它們。之後**未回答的提問將以 `kind: "question"` 列入**，帶上這兩個欄位，`count` 也會是「等驗證的 PR 加上未回答的提問」，跟 `items` 對得上。
  - **意思變更**：`item.kind` 原本是需求的種類，現在改成等待原因，需求的種類移到 `reqKind`。這是 protocol 1 中已公開欄位的意思變更，不是向後相容的新增；原因是對齊 atrium 的 `attention[].kind`，而且改的時候還沒有任何呼叫端讀這個欄位，所以沒有升 protocol 版本。
- `attention`：等使用者處理的事，依急迫程度排序（跟 `/status` 一樣），只列出有項目的類別。

| `kind` | 意思 |
| --- | --- |
| `verify` | PR 等你驗證 |
| `overdue_experiment` | 實驗已過殺掉日期 |
| `accept` | 任務已交付，等你確認收下 |
| `approve` | 流程關卡等你核准 |
| `plan_review` | 計畫待你確認 |
| `blocked` | 卡住，需要你決定 |

之後可能加新的 `kind`；呼叫端遇到不認得的，可以用 `detail` 直接顯示。

### `board`

輸入：`[--project <project>] [--all]`。預設只列進行中的需求；`--all` 包含 `done`、`killed`、`cancelled`。`--project` 指定的專案在看板上沒有資料時回空陣列，不是錯誤。

```json
{ "protocol": 1, "generatedAt": "2026-12-07T15:04:05.000Z", "requirements": [ "…Requirement…" ] }
```

依 `updated` 由新到舊排序。

### `req get`

輸入：`<project>/<id>`。找不到時回 `not_found`。

```json
{
  "protocol": 1,
  "requirement": { "project": "shop", "id": "add-cart", "…": "Requirement 物件的其他欄位，見下方" },
  "history": [
    { "ts": "2026-12-07T10:00:00.000Z", "status": "planning", "note": "開始規劃", "by": "owner" }
  ]
}
```

`history` 由舊到新。

### Requirement 物件

`status`、`board`、`req get` 共用。這是看板檔（`~/.pi/board/<project>/<id>.json`）**正規化後**的子集合：看板檔的內部欄位可能改，這個物件的欄位只照版本規則改。

| 欄位 | 型別 | 說明 |
| --- | --- | --- |
| `project` | string | 專案（看板資料夾名稱）；任務是 `_tasks` |
| `id` | string | 需求 id，`^[a-z0-9][a-z0-9-]{2,63}$` |
| `kind` | `"requirement"` \| `"task"` | 任務沒有 PR，使用者收下就完成 |
| `title` | string | |
| `status` | 見下表 | |
| `statusLabel` | string | 給人看的階段說明 |
| `open` | boolean | `status` 不是 `done`、`killed`、`cancelled` |
| `branch` | string | |
| `worktree` | string \| null | 還沒建立時是 `null` |
| `projectPath` | string | 專案主 checkout 的絕對路徑 |
| `owner` | string \| null | 負責的 herdr 終端名稱（例如 `owner-shop`） |
| `created`、`updated` | string | ISO 時間 |
| `stage` | object \| null | 目前的流程關卡：`{ id, name, type, who }`，`who` 是 `person` 或 `owner` |
| `stages` | array | 整條流程，依順序：`{ id, kind, name, index }`，`kind` 是 `engine info` 的 `stageKinds` 之一，`index` 從 0 開始。任務沒有流程，是空陣列。需求自己記下的流程優先；更早建立、還沒記下的需求，用專案目前的設定推出 |
| `index` | integer \| null | 目前關卡在 `stages` 裡的 `index`；全部完成時等於 `total`。兩種情況是 `null`：沒有流程（任務，`total` 是 0）；或目前的關卡不在 `stages` 裡（還沒記下流程的舊需求，專案的流程後來改過，`stage` 指的關卡已經不在推出的流程裡；這時 `total` 大於 0） |
| `total` | integer | 關卡數（`stages` 的長度） |
| `stagesDone` | object | 已完成的關卡，key 是關卡 id：`{ at, by, note? }` |
| `spec` | object \| null | 合約：`kind`（`feature`/`experiment`）、`goal`、`guardrails`、`done`、`checks`、`constraints`，實驗另有 `metric`、`killBy`、`scope` |
| `prs` | object | key 是環境名稱：`{ url, base, opened, lines, files, commit? }` |
| `verified` | object | key 是環境名稱，值是使用者確認驗證的時間 |
| `awaiting` | string[] | 等使用者驗證的環境名稱 |
| `evidence` | object \| null | 最近一次閘門證據：`{ at, commit, gate, reqChecks? }` |
| `killed` | object \| null | `{ at, reason }` |
| `rework` | integer | PR 開出後又回頭修改的次數 |

`status` 的值：`queued`、`planning`、`plan_review`、`implementing`、`verifying`、`in_pr`、`delivered`、`blocked`、`done`、`killed`、`cancelled`。意思見 README〈需求的階段〉。

### `events`

輸入：`[--since-seq <n> | --since <ts>] [--follow]`（`--since-seq` 和 `--since` 只能擇一）。

- 輸出 JSONL：每行一個事件物件，依 `seq` 由小到大。
- `seq`：事件的流水號，從 1 開始，每筆加 1，**不會重複也不會跳號**，引擎重開後也不變（就是事件檔的行號）。多個 pi 行程同時寫入時也成立。
- `--since-seq <n>`：只輸出 `seq` 大於 `n` 的事件。**續接一律用這個**：呼叫端記住最後處理的 `seq`，斷線或重開後帶上，就不會漏也不會重複。
- `--since <ts>`：只輸出 `ts` 晚於 `<ts>` 的事件。只適合「看看某個時間之後發生了什麼」，**不保證不漏**：不同行程可能在同一毫秒寫入，`ts` 也不保證跟 `seq` 同順序。
- 都不帶時輸出目前保留的全部事件。
- `--follow`：輸出完既有事件後不結束，有新事件就輸出一行，直到被終止（SIGTERM / SIGINT 時 exit 0）。斷線後用 `--since-seq <最後的 seq> --follow` 重新接上。
- 事件只記錄引擎實作之後發生的變化，不會從看板歷程回推。atrium 啟動時先呼叫 `status` 取得完整狀態，再用 `events --since-seq <status.eventsSeq> --follow` 追後續變化。

每個事件都有：

| 欄位 | 說明 |
| --- | --- |
| `protocol` | `1` |
| `seq` | 流水號，續接用（見上方） |
| `ts` | 發生時間 |
| `type` | 見下表 |
| `project`、`id` | 哪個需求（`awaiting.changed` 沒有） |

| `type` | 額外欄位 | 什麼時候 |
| --- | --- | --- |
| `req.created` | `title`、`kind` | 新的需求或任務 |
| `req.status` | `from`、`to`、`note` | 需求換階段 |
| `req.stage` | `stage`（`{ id, name, type, who }`，流程結束時為 `null`） | 換到下一個流程關卡 |
| `pr.opened` | `env`、`url` | PR 開好 |
| `pr.verified` | `env` | 使用者確認某個環境驗證通過 |
| `awaiting.changed` | `count`、`limit` | 等驗證的 PR 數量改變（同 `status.awaiting`） |

之後可能加新的 `type`；呼叫端遇到不認得的要略過，不能當成錯誤。

- 同一次看板寫入產生的事件 `ts` 相同、`seq` 連續，而且一次寫入：讀的人會看到整批，或整批都還沒看到。
- 只看看板檔真的寫入的變化：只改了證據、時間之類協定不追蹤的欄位時，不會有事件。

實作方式（不屬於契約，供參考）：`writeReq` 寫看板時比對寫入前後，把事件追加到 `~/.pi/atrium-state/events.jsonl`（`extensions/lib/events.ts`）。寫入的行程先取得 `events.jsonl.lock`（`O_EXCL` 建立；超過 10 秒沒放的鎖視為行程已死，會被接手），讀最後一行的 `seq`，再用 `O_APPEND` 一次寫入，每行小於 4 KB（太長的 `note`、`title` 會截短）。`--follow` 每 250 ms 讀一次新增的完整行；寫到一半的行等寫完才輸出。ledger（`~/.pi/ledger`）照原本的用途記成本與稽核紀錄，不再放事件。

## 草案：尚未實作

> 以下兩個子指令**草案，尚未實作，待與 atrium 團隊確認安全機制（R1）**。第一階段的引擎呼叫它們會回 `unsupported`（exit 5），`engine info` 的 `capabilities` 也不會列出。

### `dispatch`（草案）

輸入：`--project <project> --text <需求>`，或 `--task --text <需求>`（不屬於任何專案的任務）。

輸出：`{ "protocol": 1, "project": "shop", "id": "add-cart", "owner": "owner-shop" }`

行為：負責人不存在就在 herdr 裡啟動，存在就把需求傳給它。待確認：需求 id 由誰決定、負責人啟動失敗時的錯誤形式。

### `decide`（草案）

輸入：`verify|approve|kill|accept <project>/<id> [--env <env>] [--reason <理由>]`

輸出：`{ "protocol": 1, "ok": true, "requirement": { "project": "shop", "id": "add-cart", "…": "Requirement 物件" } }`

這是使用者本人的決定。目前由使用者跟總管說，總管呼叫 `req_verify`、`stage_approve`、`req_kill`；進 prod 前的驗證和核准、以及殺掉，還要在總管的確認視窗按下（其他關卡是否也要按，看 `atrium.json` 的 `confirm.doubleConfirm`，見 README〈確認次數〉）。這些確認都經過 provenflow 的 `ask`：視窗是 pi 的，問題和回答記在 `flow/`；你說一次就算數的關卡，由 pi-atrium 依政策 `single-confirm` 回答（`confirm.answered` 的 `by` 是 host 並帶 `policy`），不記成你本人按的。

**R1（安全機制，待確認）**：`decide` 把「只有使用者能驗證、核准、殺掉」從 pi 的確認視窗搬到一個指令上；如果 agent 能在 shell 執行它，就能繞過使用者核准。實作前要先定好：

1. 確認閘（`extensions/lib/rules.ts` 的 `BASH_RULES`）一律擋下 agent 執行 `pi-atrium decide`。
2. atrium 呼叫時要證明是使用者本人：用只有 hub 持有的憑證（例如環境變數帶 token），或改成 hub 的 socket，而不是任何人都能執行的指令。
3. 每次決定都寫進 ledger，記錄來源。

## 版本與相容性

- 協定版本 1 之內只做**向後相容**的變更：新增欄位、新增 `attention.kind`、事件 `type`、錯誤 `kind`、新增子指令。呼叫端必須略過不認得的欄位和值。
- 移除或改名欄位、改變欄位意思或型別，要升協定版本（`protocol: 2`），並在一段時間內同時支援舊版（`--protocol 1`）。
- 例外：`status` 的 `awaiting.items[].kind` 在協定版本 1 之內改了意思（從需求的種類改成等待原因），沒有升版本。原因是對齊 atrium，而且當時還沒有任何呼叫端讀這個欄位；見 `status` 一節。
- schema 的 `$id` 是 `https://github.com/YangHungTW/pi-atrium/docs/engine.schema.json`（符合 JSON Schema 2020-12，不帶 fragment）；協定版本看 `$defs.protocol`（`const: 1`）和每個輸出的 `protocol` 欄位。呼叫端可以用這份 schema 驗證輸出。
