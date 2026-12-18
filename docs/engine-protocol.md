# pi-atrium 引擎介面（engine protocol）

> **協定版本 1。** 之後的變更規則見〈版本與相容性〉。

一支指令 `pi-atrium`，每個子指令輸出 JSON，把看板和等你處理的事交給 pi 以外的程式讀：pi-atrium 自己的 Herdr App mod 讀 `pi-atrium status`，其他程式也可以讀。**全部唯讀**：回答確認、核准、殺掉、交派需求都在總管（pi）裡做。

> 0.8 以前這份介面還有寫入的子指令（`engine pair`、`answer`、`decide`、`dispatch`）和引擎模式（`PI_ATRIUM_ENGINE=1`，在 macOS 沙箱裡跑 pi），是為了讓 atrium 專案當前端驅動 pi-atrium。atrium 後來走自己的路，沒有用到，所以都拿掉了：呼叫它們回 `unsupported`（`engine pair` 回 `usage`），`PI_ATRIUM_ENGINE` 不再有作用。

機器可讀的定義在 [`engine.schema.json`](engine.schema.json)（JSON Schema 2020-12）。文件與 schema 不一致時，以 schema 為準並回報。

## 範圍

| 子指令 | 狀態 | 用途 |
| --- | --- | --- |
| `engine info` | 第一階段實作 | 引擎名稱、版本、協定版本、能力 |
| `status` | 第一階段實作 | 等使用者處理的事（含等驗證的數量），加上看板 |
| `board` | 第一階段實作 | 看板上的需求 |
| `req get` | 第一階段實作 | 一個需求的完整內容與歷程 |
| `events` | 第一階段實作 | 看板變化的事件串流（JSONL） |
| `answer`、`decide`、`dispatch`、`report` | 0.8 移除 | 回 `unsupported`（5） |

每個子指令都是**唯讀**：不改看板、不啟動 agent、不呼叫 PR 平台。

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
| `PI_ATRIUM_OFFICE` | 辦公室前綴（例如 atrium 的 `office-7f3a`）：這個 office 的 agent 在 herdr 裡的名稱前面加上 `<前綴>-`。1 到 16 個小寫英數和 `-`，開頭是英數；沒設定或格式不對時不加前綴 |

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
| `unsupported` | 5 | 子指令存在於協定中，但這個引擎沒實作（例如 `report`） |
| `config_missing` | 6 | `PI_ATRIUM_ENV` 指定的設定檔不存在（引擎和啟動腳本都一樣，不會改用 `~/.pi` 的設定） |
| `io` | 1 | 讀不到資料（權限、損毀的檔案…） |
| `internal` | 1 | 其他錯誤 |

`message` 給人看；程式只看 `kind`。之後可能加新的 `kind`，呼叫端遇到不認得的 `kind` 要當成 `internal` 處理。0.8 以前寫入子指令用過的 `unauthorized`（7）、`conflict`（8）、`refused`（9）和啟動腳本的 `sandbox_unavailable`（10）不會再出現。



### 指定協定版本

每個子指令都接受 `--protocol <n>`。引擎不支援 `n` 時回 `protocol` 錯誤。不帶時，引擎用它支援的最新版本回答，呼叫端應先看 `engine info` 的 `protocols`。

## 子指令

### `engine info`

輸入：無。

```json
{
  "protocol": 1,
  "engine": "pi-atrium",
  "version": "0.8.0",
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
- `capabilities`：實作了哪些子指令：`status`、`board`、`req`、`events`。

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
      { "project": "shop", "id": "add-cart", "kind": "verify", "reqKind": "requirement", "title": "購物車", "env": "staging", "url": "https://github.com/acme/shop/pull/12" },
      {
        "project": "shop", "id": "add-cart", "kind": "question", "title": "開 prod PR", "askId": "ask-3f2a9c01",
        "choices": [ { "id": "approve", "label": "同意" }, { "id": "deny", "label": "拒絕" } ],
        "confirmKind": "open_pr", "question": { "title": "開 prod PR", "detail": "shop add-cart" }, "allowNote": false, "askedAt": "2026-12-07T15:00:00.000Z"
      }
    ]
  },
  "attention": [
    { "kind": "verify", "items": [ { "project": "shop", "id": "add-cart", "title": "購物車", "detail": "staging https://github.com/acme/shop/pull/12" } ] },
    { "kind": "question", "items": [ { "project": "shop", "id": "add-cart", "title": "開 prod PR", "detail": "shop add-cart" } ] }
  ],
  "onHold": [
    { "project": "shop", "id": "cart-coupons", "title": "購物車折價券", "detail": "等 add-cart（PR 階段）", "waitsOn": "add-cart", "waitsOnStatus": "in_pr" }
  ],
  "requirements": [ "…Requirement，見下方…" ]
}
```

- `eventsSeq`：讀看板之前最後一筆事件的 `seq`（還沒有事件時是 `0`）。接著用 `events --since-seq <eventsSeq> --follow` 追後續變化，就不會漏；可能會看到一兩筆 `status` 已經反映的變化，照常套用即可。
- `awaiting`：等使用者的事。atrium 用 `count` 顯示提醒。
  - `items`：先列等使用者驗證的 PR（`kind: "verify"`），一個需求可能有多個環境的 PR 在等，每個 PR 一個 `item`；再列 flow store 裡還沒回答的提問（`kind: "question"`），每筆 ask 一個 `item`，最早開的在前。
  - `count`：一律等於 `items` 的長度，也就是 PR 的數量加上提問的數量。
  - `limit`：設定的背壓上限（`atrium.json` 的 `backpressure.maxAwaiting`），`null` 表示無上限（預設）。**上限只算等驗證的 PR，不算提問**：`/status` 的提醒和背壓都只數 `kind: "verify"`，所以 `count` 超過 `limit` 不一定代表 PR 超過上限。
  - `item.kind`：**為什麼在等使用者**，跟 atrium 的 `attention[].kind`（Need.kind）一致。pi-atrium 自己 `attention[].kind` 的值不同（`verify`、`question`、`overdue_experiment`、`accept`、`approve`、`plan_review`、`blocked`），目前 `verify` 和 `question` 共用。`verify` 是 pi-atrium 先使用、atrium 目前還沒有的值（atrium 的 Need.kind 還沒有它）。值：

    | `kind` | 意思 |
    | --- | --- |
    | `verify` | 等使用者在某個環境驗證（`env`、`url` 是那個 PR） |
    | `plan` | 等核准計畫或閘門指令 |
    | `land` | 等合併 |
    | `question` | 等使用者選擇或回答 |
    | `stuck` | 卡住了 |
    | `refused` | 宿主擋下了一個動作 |

    pi-atrium 目前會給 `verify` 和 `question`。之後可能出現其他值，呼叫端遇到不認得的值時，直接顯示 `title`。
  - 每個 `item` 都有 `project`、`id`、`kind`、`title`。其他欄位看 `kind`：

    | 欄位 | `verify` | `question` |
    | --- | --- | --- |
    | `project`、`id` | 那個需求 | 見下方「提問的 project 和 id」 |
    | `title` | 需求的標題 | 提問的標題（同 `question.title`） |
    | `reqKind` | 需求的種類（`requirement` 或 `task`，同 Requirement 的 `kind`） | 沒有這個欄位 |
    | `env`、`url` | 那個 PR 的環境和網址 | **沒有這兩個欄位**（不會是空字串） |
    | `askId` | 沒有 | 提問的 id（provenflow 的 `Ask.id`），回答時用 |
    | `choices` | 沒有 | `[{ id, label, risk?, default? }]`，同 provenflow 的 `Ask.choices`；`risk`、`default` 只有 ask 有設定時才出現 |
    | `confirmKind` | 沒有 | 在確認什麼，同 provenflow 的 `Ask.kind`：`approve_plan`、`approve_gate_cmds`、`accept`、`merge`、`kill`、`open_pr`、`verify_env`、`approve_stage`、`approve_flow`、`run_hook`、`permission`、`choice`、`free_text`。之後可能有新值，不認得時顯示 `question.title` |
    | `question` | 沒有 | `{ title, detail? }`：ask 沒有 detail 時沒有 `detail` 欄位（不會是空字串或 `null`） |
    | `allowNote` | 沒有 | 回答時能不能附註（`true` / `false`） |
    | `askedAt` | 沒有 | 提問開啟的時間 |

  - 提問的 `project` 和 `id`（從 ask 的 `subject` 來）：

    | 提問屬於 | `project` | `id` |
    | --- | --- | --- |
    | 某個需求（`subject` 有 `project` 和 `req`） | 那個專案 | 那個需求的 id |
    | 某個專案，但沒有需求（`subject` 只有 `project`，例如核准專案自己寫的流程） | 那個專案 | `"_project"` |
    | 不屬於任何專案（沒有 `subject`，或 `subject.project` 不是合法的專案名稱） | `"_engine"` | `"_engine"` |

    `subject.req` 不是合法的需求 id 時，當成沒有需求（`"_project"`）。
  - **意思變更**：`item.kind` 原本是需求的種類，現在改成等待原因，需求的種類移到 `reqKind`。這是 protocol 1 中已公開欄位的意思變更，不是向後相容的新增；原因是對齊 atrium 的 `attention[].kind`，而且改的時候還沒有任何呼叫端讀這個欄位，所以沒有升 protocol 版本。
  - **權限確認**（`confirmKind: "permission"`）：agent 的權限閘（`extensions/permission-gate.ts`）跳確認視窗時，也是一筆 `question`，跟其他提問同樣的欄位、同樣的排序，沒有新欄位。`title` 是 `需要確認：<規則的說明>（<agent 名稱> <終端>）`；`question.detail` 第一行是 `<agent 名稱>（<角色>，終端 <HC_TERMINAL_ID>）　規則 <規則 id>　位置 <cwd>`，第二行起是完整的指令或路徑（不截斷）。`project`、`id` 是那個 worktree 所屬的專案和需求，看不出來時照一般規則是 `_project` 或 `_engine`。視窗回答後、或發問的 pi 不在了，這筆就不再列出。沒有互動介面的 pi 不開這種確認（照舊直接擋下）。回答的規則跟其他確認一樣：只有那個終端的視窗能回答，`flow/` 裡的回答不會被讀。`/status` 和 `board`（view=attention）把這些列在最前面，連同完整的 detail（超過 4000 字元時截斷並註明還有幾個字元），不重複列在「等你回答的確認」。
- `attention`：等使用者處理的事，依急迫程度排序（跟 `/status` 一樣），只列出有項目的類別。

| `kind` | 意思 |
| --- | --- |
| `verify` | PR 等你驗證 |
| `question` | 提問等你回答（同 `awaiting.items` 的 `question`；`detail` 是提問 detail 的第一行，沒有 detail 時是空字串） |
| `overdue_experiment` | 實驗已過殺掉日期 |
| `accept` | 任務已交付，等你確認收下 |
| `approve` | 流程關卡等你核准 |
| `plan_review` | 計畫待你確認 |
| `blocked` | 卡住，需要你處理：要你決定、agent 卡在權限確認、原因不明，或在等的需求已經殺掉或取消（`detail` 開頭的〔…〕寫原因；單純要你決定時只有說明）；也包含來源不明的回答（見下方）。只是在等另一個需求的不在這裡，在 `onHold` |

之後可能加新的 `kind`；呼叫端遇到不認得的，可以用 `detail` 直接顯示。

`question` 排在 `verify` 之後（沒有 `verify` 時排第一）。attention 的 `project`、`id` 跟 `awaiting.items` 的規則一樣，所以也會出現 `"_project"`、`"_engine"`。

**來源不明的回答**：flow store 裡每一筆「使用者本人」（`by.kind: "person"`）的回答，都要找得到 askId 和 choice 都對得上的來源：ledger 的 `ask-dialog`，pi 的確認視窗在使用者按下時記的。其他紀錄都不算。

找不到的列在 `blocked`：`title` 是提問的標題，`detail` 是 `來源不明的回答：<choice>（<askId>，<回答時間>）`，choice 是 `null` 時寫 `（沒有選項）`。宿主依政策代答的回答（`by.kind: "host"`）不檢查。pi-atrium 開始記來源之前的回答不檢查：第一次啟動有這個功能的 pi 時，會把當下時間寫進 `<state>/ask-sources-since`，之前的回答略過；這個檔案不存在時全部都檢查。

- `onHold`（選填欄位：有這種需求時才出現，加入卡住原因之前的引擎沒有）：卡住、但只是在等同專案另一個需求的需求（`blocked.reason` 是 `dependency` 而且 `needsPerson` 是 `false`）。**使用者不用做任何事**，所以不列在 `attention`，也不算進 `awaiting`。每筆是 `{ project, id, title, detail, waitsOn, waitsOnStatus }`：`waitsOn` 是在等的需求 id，`waitsOnStatus` 是它現在的 `status`。在等的需求 `done` 之後，等它的需求仍列在這裡（`waitsOnStatus: "done"`），直到負責人把它改回進行中；在等的需求被殺掉或取消時，等它的需求改列到 `attention` 的 `blocked`。不讀這個欄位的呼叫端，看到的 `attention` 跟以前一樣，只是不再包含這些不需要使用者處理的需求。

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
| `blocked` | object | 選填欄位：只有 `status` 是 `blocked` 時才有，說明為什麼卡住（其他狀態沒有這個欄位，不會是 `null`；加入卡住原因之前的引擎一律沒有，這時 `blocked` 的需求當成要使用者決定）：`{ reason, needsPerson, terminal?, waitsOn?, waitsOnStatus? }`，見下表 |

`blocked.reason`：

| `reason` | 意思 | 其他欄位 |
| --- | --- | --- |
| `decision` | 要使用者決定（拆分提案、合約問題、建議殺掉…）。看板檔沒有記原因的舊需求也是這個值 | |
| `permission` | 有 agent 卡在權限確認，要使用者去按 | `terminal`：哪個 herdr 終端 |
| `dependency` | 只是在等同專案的另一個需求完成 | `waitsOn`：那個需求的 id；`waitsOnStatus`：它現在的 `status`（看板上找不到時沒有這個欄位） |

`needsPerson` 是 `false` 只有一種情況：`dependency`，而且在等的需求還在看板上、沒有被殺掉或取消。其他情況（包含之後新增、呼叫端不認得的 `reason`）都是 `true`。`statusLabel` 會跟著寫出原因（例如 `等 add-cart（PR 階段），不需要你處理`）；沒有記原因的需求，`statusLabel` 跟以前一樣。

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
| `req.status` | `from`、`to`、`note`；選填：`reason`、`terminal`、`waitsOn` | 需求換階段。`to` 是 `blocked` 而且有記原因時，多帶 `reason`（同 Requirement 的 `blocked.reason`），`permission` 再帶 `terminal`，`dependency` 再帶 `waitsOn`；沒記原因時沒有這三個欄位。需求維持 `blocked`、只有原因改變時也會發一筆（`from`、`to` 都是 `blocked`） |
| `req.stage` | `stage`（`{ id, name, type, who }`，流程結束時為 `null`） | 換到下一個流程關卡 |
| `pr.opened` | `env`、`url` | PR 開好 |
| `pr.verified` | `env` | 使用者確認某個環境驗證通過 |
| `awaiting.changed` | `count`、`limit` | `status.awaiting.count` 的 PR 部分改變：等驗證的 PR 數量改變。`count`、`limit` 同 `status.awaiting` |

之後可能加新的 `type`；呼叫端遇到不認得的要略過，不能當成錯誤。

- 同一次看板寫入產生的事件 `ts` 相同、`seq` 連續，而且一次寫入：讀的人會看到整批，或整批都還沒看到。
- 只看看板檔真的寫入的變化：只改了證據、時間之類協定不追蹤的欄位時，不會有事件。
- 提問不發事件（開啟、回答、撤回都沒有），`status` 照樣列出提問；要知道提問的變化請重新讀 `status`。

實作方式（不屬於契約，供參考）：`writeReq` 寫看板時比對寫入前後，把事件追加到 `~/.pi/atrium-state/events.jsonl`（`extensions/lib/events.ts`）。寫入的行程先取得 `events.jsonl.lock`（`O_EXCL` 建立；超過 10 秒沒放的鎖視為行程已死，會被接手），讀最後一行的 `seq`，再用 `O_APPEND` 一次寫入，每行小於 4 KB（太長的 `note`、`title` 會截短）。`--follow` 每 250 ms 讀一次新增的完整行；寫到一半的行等寫完才輸出。ledger（`~/.pi/ledger`）照原本的用途記成本與稽核紀錄，不再放事件。

## 版本與相容性

- 協定版本 1 之內只做**向後相容**的變更：新增欄位、新增 `attention.kind`、事件 `type`、錯誤 `kind`、新增子指令。呼叫端必須略過不認得的欄位和值。
- 移除或改名欄位、改變欄位意思或型別，要升協定版本（`protocol: 2`），並在一段時間內同時支援舊版（`--protocol 1`）。
- 例外：`status` 的 `awaiting.items[].kind` 在協定版本 1 之內改了意思（從需求的種類改成等待原因），沒有升版本。原因是對齊 atrium，而且當時還沒有任何呼叫端讀這個欄位；見 `status` 一節。
- schema 的 `$id` 是 `https://github.com/YangHungTW/pi-atrium/docs/engine.schema.json`（符合 JSON Schema 2020-12，不帶 fragment）；協定版本看 `$defs.protocol`（`const: 1`）和每個輸出的 `protocol` 欄位。呼叫端可以用這份 schema 驗證輸出。
