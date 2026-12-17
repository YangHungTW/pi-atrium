# pi-atrium 引擎介面（engine protocol）

> **協定版本 1。** 之後的變更規則見〈版本與相容性〉。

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
| `engine pair` | S4b 實作 | 配對前端的 token |
| `answer` | S4b 實作（要配對） | 替使用者回答一筆開著的確認 |
| `decide` | S4b 實作（要配對） | 使用者的驗證、核准、殺掉、收下：回答那個需求開著的確認 |
| `dispatch` | S4b 實作（要配對） | 把使用者的需求交給專案負責人（或開一個無專案任務） |
| `report` | 沒有實作 | 回 `unsupported`（5） |

第一階段的子指令全部是**唯讀**：不改看板、不啟動 agent、不呼叫 PR 平台。寫入的只有 `engine pair`、`answer`、`decide`、`dispatch`，都要 token（見〈配對〉）。安全機制整理在〈R1（安全機制）〉。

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
| `PI_ATRIUM_SANDBOX_HUB_PORTS`、`PI_ATRIUM_SANDBOX_DENY_READ` | 引擎模式的沙箱另外擋的埠、不給讀的資料夾（`atrium.json` 的 `sandbox.hubPorts`、`sandbox.denyRead`），見〈引擎模式的沙箱〉 |
| `PI_ATRIUM_PI_BIN` | 啟動腳本執行的 pi（預設 PATH 上的 `pi`）；`engine info` 的 `pi.version` 也看它 |
| `PI_ATRIUM_OFFICE` | 辦公室前綴（例如 atrium 的 `office-7f3a`）：這個 office 的 agent 在 herdr 裡的名稱前面加上 `<前綴>-`，見〈dispatch〉。1 到 16 個小寫英數和 `-`，開頭是英數；沒設定或格式不對時不加前綴 |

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
| `unauthorized` | 7 | 沒有配對、token 不對、沒有給 token，或 token 放在參數、環境變數裡（見〈配對〉）；已經配對過又再 `engine pair` 也是這個 |
| `conflict` | 8 | 要回答的確認跟目前的狀態衝突（`answer`、`decide`）：已經回答過、已經撤回、沒有開著的確認、雜湊不符。原因在 `reason`，見下方 |
| `refused` | 9 | 核心不接受這個回答（`answer`、`decide`），例如沒有這個選項、要附註卻沒給。核心的代碼在 `reason` |
| `sandbox_unavailable` | 10 | 只有啟動腳本（`bin/pi-owner` 等）在 `PI_ATRIUM_ENGINE=1` 時會回：沙箱套不上，沒有啟動 pi。原因在 `message`，見〈引擎模式的沙箱〉 |
| `io` | 1 | 讀不到資料（權限、損毀的檔案…） |
| `internal` | 1 | 其他錯誤 |

`message` 給人看；程式只看 `kind`（和下面的欄位）。之後可能加新的 `kind`，呼叫端遇到不認得的 `kind` 要當成 `internal` 處理。

`conflict` 和 `refused` 的 `error` 還有這些欄位：

| 欄位 | 什麼時候有 | 說明 |
| --- | --- | --- |
| `reason` | `conflict`、`refused` 都有 | `conflict`：`answered`（已經回答過）、`withdrawn`（已經撤回）、`no_open_ask`（這個需求沒有開著的那種確認）、`digest_mismatch`（`--expect` 跟確認現在的雜湊不同）。`refused`：核心的代碼，例如 `unknown_choice`、`note_required`、`note_not_allowed` |
| `askId` | `no_open_ask` 以外都有 | 哪一筆確認 |
| `answeredBy` | `answered` | 誰回答的：`person`（使用者本人）或 `host`（pi-atrium 依政策代答） |
| `choice` | `answered` | 當時的選擇；`free_text` 的回答是 `null` |
| `at` | `answered` | 回答的時間 |

```json
{ "protocol": 1, "error": { "kind": "conflict", "message": "確認 ask-3f2a9c01 已經回答過了", "askId": "ask-3f2a9c01", "reason": "answered", "answeredBy": "person", "choice": "approve", "at": "2026-12-07T15:01:00.000Z" } }
```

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
  "paired": false,
  "fingerprint": null,
  "fingerprintProblem": null,
  "stageKinds": ["approve", "implement", "gate", "hook", "pr", "verify", "wait"],
  "pi": { "version": "1.5.2" }
}
```

- `version`：引擎自己的版本（pi-atrium 的 `package.json`）。
- `commit`：pi-atrium 的 commit。`install.sh` 安裝時寫進安裝目錄的 `COMMIT`；直接在 repo 裡執行時用 `git rev-parse HEAD`；都拿不到時是 `null`。
- `stageKinds`：流程關卡的種類，也就是需求 `stages[].kind` 和 `stage.type` 可能的值。之後可能增加。
- `pi.version`：啟動腳本會執行的 pi（`PI_ATRIUM_PI_BIN`，否則 PATH 上的 `pi`）的版本；拿不到時是 `null`。
- `protocols`：支援的協定版本。
- `capabilities`：實作了哪些子指令。一律有 `status`、`board`、`req`、`events`；完成配對（`paired: true`）後再加上 `answer`、`decide`、`dispatch`。`report` 沒有實作，不會列出，呼叫它回 `unsupported`。呼叫端看到才去用；沒配對時呼叫 `answer`、`decide`、`dispatch` 回 `unauthorized`。
- `paired`：前端（atrium）的 token 是否已經配對（見〈配對〉）。
- `fingerprint`：目前 `token.sha256` 的指紋，給前端比對（見〈指紋比對〉）。值是雜湊檔內容的前 8 個 hex 字元，等於 `sha256(token)` 的前 8 碼，跟 `engine pair` 的輸出、ledger 的 `fingerprint` 同一種。沒有配對時是 `null`；雜湊檔或它的資料夾狀態不對時也是 `null`，原因在 `fingerprintProblem`。
- `fingerprintProblem`：`null`，或沒有回報指紋的原因：
  - 雜湊檔或資料夾不是 `engine pair` 留下的樣子（跟寫入子指令回 `unauthorized` 的檢查相同）：`file_symlink`、`file_not_regular`、`file_nlink`、`file_mode`、`file_owner`、`dir_symlink`、`dir_not_directory`、`dir_mode`、`dir_owner`。
  - 內容不是 sha256：`file_malformed`。
  - 讀不到：`unreadable`。
  
  protocol 1 之內可能增加新的原因。前端看到不認得的值，當成「指紋對不上」處理。

### 配對（`engine pair`）

寫入子指令要證明呼叫的是前端（atrium 的 hub），不是 agent。做法是配對 token：

- token 由 atrium 的 hub 產生，32 bytes，寫成 64 個小寫 hex 字元，每個 office 各一個。
- pi-atrium 只存 token 的 sha256，放在 `<PI_ATRIUM_DATA>/engine-auth/token.sha256`（沒設定 `PI_ATRIUM_DATA` 時是 `~/.pi/engine-auth/`）。目錄權限 0700、檔案 0600。agent 不能讀、寫、刪這個目錄（README〈確認閘會攔什麼〉）。
- **token 只從 stdin 給**：放在參數（`ps` 和 shell 紀錄看得到）或環境變數（`PI_ATRIUM_ENGINE_TOKEN`、`ATRIUM_ENGINE_TOKEN`）一律回 `unauthorized`。

| 指令 | stdin | 結果 |
| --- | --- | --- |
| `engine pair` | 第一行：token | 還沒有雜湊檔時才接受（信任第一次），輸出 `{ "protocol": 1, "paired": true, "fingerprint": "<sha256 的前 8 碼>" }`。沒有給 token，或已經配對過，都回 `unauthorized`（7），即使給的是同一個 token；token 格式不對（不是 64 個小寫 hex）回 `usage`（2） |
| `engine pair --rotate` | 第一行：目前的 token；第二行：新的 token | 目前的 token 對才換，舊的立刻失效，輸出跟 `engine pair` 同一種（`fingerprint` 是新 token 的）。少了或不對回 `unauthorized`（7）；新的 token 格式不對回 `usage`（2） |

- 兩者的輸出在 schema 是 `pairOutput`。
- **沒有 unpair**。token 遺失時，唯一的復原方式是使用者在終端機手動刪掉 `token.sha256`，再重新 `engine pair`。agent 刪不掉它。
- `answer`、`decide`、`dispatch` 也一樣從 stdin 的第一行讀 token，跟雜湊用常數時間比對，而且在看其他參數之前先驗：沒有配對、token 不對、沒有給 token 都回 `unauthorized`，即使參數不認得或寫錯（例如 `answer x --bogus`）；token 對了之後，參數錯才回 `usage`。`--expect` 的值是確認的雜湊，也是 64 個 hex 字元，所以不會被當成 token 擋下；但如果它正好就是 token，照樣回 `unauthorized`。
- `answer`、`decide` 驗證通過、要回答時，先在 `<PI_ATRIUM_DATA>/engine-decisions/decisions.jsonl` 記下回答的來源（見〈回答的來源〉），讀回確認記下了，才把回答寫進 `flow/`。引擎模式下等著的 pi 只認有來源的「使用者本人」回答：自己的確認視窗，或 askId、choice 都對得上、記在 `engine-decisions/` 的來源；對不上就不放行，記 `unverified-answer`。ledger 也照樣記一筆 `engine-decision`，但只是紀錄，不算來源。
- 每次配對、換 token 和驗證失敗都記進 ledger（`type: "engine-auth"`），只記 token sha256 的前 8 碼（`fingerprint`）。token 本身不會寫進任何檔案。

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
  - **權限確認**（`confirmKind: "permission"`）：agent 的權限閘（`extensions/permission-gate.ts`）跳確認視窗時，也是一筆 `question`，跟其他提問同樣的欄位、同樣的排序，沒有新欄位。`title` 是 `需要確認：<規則的說明>（<agent 名稱> <終端>）`；`question.detail` 第一行是 `<agent 名稱>（<角色>，終端 <HC_TERMINAL_ID>）　規則 <規則 id>　位置 <cwd>`，第二行起是完整的指令或路徑（不截斷）。`project`、`id` 是那個 worktree 所屬的專案和需求，看不出來時照一般規則是 `_project` 或 `_engine`。視窗回答後、或發問的 pi 不在了，這筆就不再列出。沒有互動介面的 pi 不開這種確認（照舊直接擋下）。回答的規則跟其他確認一樣：非引擎模式只有那個終端的視窗能回答，`flow/` 裡的回答不會被讀；引擎模式下 `answer` 也能回答（要 token、來源記在 `engine-decisions/`），沒有來源的回答或被別人撤回時，改回那個終端的視窗決定。`/status` 和 `board`（view=attention）把這些列在最前面，連同完整的 detail（超過 4000 字元時截斷並註明還有幾個字元），不重複列在「等你回答的確認」。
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

**來源不明的回答**：flow store 裡每一筆「使用者本人」（`by.kind: "person"`）的回答，都要找得到 askId 和 choice 都對得上的來源，只有兩種：

- ledger 的 `ask-dialog`：pi 的確認視窗，使用者按下時記的；
- `<PI_ATRIUM_DATA>/engine-decisions/decisions.jsonl` 的一行：通過 token 驗證的 `answer`、`decide` 記的（見〈回答的來源〉）。ledger 的 `engine-decision` 不算。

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
| `awaiting.changed` | `count`、`limit` | `status.awaiting.count` 改變：等驗證的 PR 數量改變，或（引擎模式）有提問開啟、被回答、被撤回。`count`、`limit` 同 `status.awaiting` |

之後可能加新的 `type`；呼叫端遇到不認得的要略過，不能當成錯誤。

- 同一次看板寫入產生的事件 `ts` 相同、`seq` 連續，而且一次寫入：讀的人會看到整批，或整批都還沒看到。
- 只看看板檔真的寫入的變化：只改了證據、時間之類協定不追蹤的欄位時，不會有事件。
- 提問：引擎模式（`PI_ATRIUM_ENGINE=1`）下，pi-atrium 在 flow store 開啟、回答（本人或依政策代答）、撤回一筆 ask 之後，各發一筆 `awaiting.changed`，寫進同一個 events.jsonl，`seq` 規則不變；不另外發 `confirm.asked`、`confirm.withdrawn` 之類的事件，要看提問內容請重新讀 `status`。不是引擎模式時，提問不發事件（事件跟加入提問之前一樣），但 `status` 照樣列出提問。

實作方式（不屬於契約，供參考）：`writeReq` 寫看板時比對寫入前後，把事件追加到 `~/.pi/atrium-state/events.jsonl`（`extensions/lib/events.ts`）。寫入的行程先取得 `events.jsonl.lock`（`O_EXCL` 建立；超過 10 秒沒放的鎖視為行程已死，會被接手），讀最後一行的 `seq`，再用 `O_APPEND` 一次寫入，每行小於 4 KB（太長的 `note`、`title` 會截短）。`--follow` 每 250 ms 讀一次新增的完整行；寫到一半的行等寫完才輸出。ledger（`~/.pi/ledger`）照原本的用途記成本與稽核紀錄，不再放事件。

### `answer`

替使用者回答一筆**已經開著**的確認（`status` 的 `awaiting.items` 裡 `kind: "question"` 的那些）。要配對；token 從 stdin 的第一行給。

輸入：`answer <askId> [--choice <id>] [--note <附註>] --expect <雜湊>`

- `--choice`：`choices` 裡的一個 `id`。`free_text` 的確認不給 `--choice`，回答寫在 `--note`。
- `--note`：附註；只有 `allowNote: true` 的確認可以給（`free_text` 一定要給）。
- `--expect`：**必填**，使用者看到的那筆確認的雜湊，也就是 `askDigest`（provenflow `packages/provenflow/src/digest.ts`：`{ title, detail?, choices }` 的 RFC 8785 JSON 的 SHA-256，小寫 hex；兩邊共用 `test/fixtures/ask-digest.json` 的測試向量）。跟確認現在的雜湊不同就不回答。

輸出：

```json
{ "protocol": 1, "answered": true, "askId": "ask-3f2a9c01", "choice": "approve", "applied": false }
```

- `choice`：記下的選擇；`free_text` 的確認是 `null`。給了 `--note` 時還有 `note`。
- `applied`：`false` 表示這個回答由**正在等這筆確認的 pi 工具**接手執行（例如 `req_kill` 收到同意就殺掉需求），跟使用者在 pi 的確認視窗按下去一樣；`true` 只有一種情況：回答的是 `decide kill` 自己開的 kill 確認、而且沒有 pi 工具在等它，這時由 `answer` 自己執行（見〈decide〉）。

規則：

- 只送 `ask.answer`，回答者是**使用者本人**（`by: person`）。CLI 不送 `ask.autoAnswer`，沒有任何參數可以讓它依政策代答。
- **順序**：token 對 → 確認還開著 → `--expect` 相同 → 核心接受這個回答（用 `step` 先算一次，不寫入）→ 在 `engine-decisions/decisions.jsonl` 記下來源，並讀回確認寫進去了 → 在 ledger 記 `engine-decision`（只是紀錄）→ 把回答寫進 `flow/`。來源寫不進去，或 `engine-decisions/` 的狀態不對（見〈回答的來源〉），就回 `io`，不回答，ledger 記 `engine-decision-failed`。所以 `flow/` 裡不會有一筆沒有來源的回答是 `answer` 寫的；寫進 `flow/` 失敗時，ledger 也會多一筆 `engine-decision-failed`，那筆來源沒有對應的回答，不會放行任何東西。
- ledger 的 `engine-decision`：`{ "type": "engine-decision", "source": "atrium", "fingerprint": "<token sha256 的前 8 碼>", "askId": "…", "choice": "…", "note"?: "…" }`（`choice` 是 `null` 時也照寫）。只是紀錄：沙箱裡的 agent 寫得進 ledger，所以它不算來源。

#### 回答的來源

- 位置：`<PI_ATRIUM_DATA>/engine-decisions/decisions.jsonl`（沒設定 `PI_ATRIUM_DATA` 時是 `~/.pi/engine-decisions/`）。只有 `answer`、`decide`（atrium 在沙箱外執行）寫；引擎模式的沙箱裡只能讀（見〈引擎模式的沙箱〉）。
- 格式：一行一筆，只會往後加：`{ "ts": "<時間>", "source": "atrium", "askId": "…", "choice": "…", "fingerprint": "<token sha256 的前 8 碼>", "note"?: "…" }`（`choice` 是 `null` 時也照寫）。
- 狀態跟 token 雜湊檔一樣檢查：資料夾不是 symlink、0700，檔案是一般檔案、只有一個名字、0600，擁有者都是目前的使用者。不符合時 `answer`、`decide` 回 `io`、不回答；裡面的來源也一律不算（等著的 pi 不放行任何回答，`status` 把這些回答列成 `blocked`）。
- 誰認它：引擎模式下等著的 pi 工具（`extensions/lib/ask-bridge.ts`）和 `status` 的〈來源不明的回答〉。等著的 pi 工具另外只認自己視窗的回答（記在記憶體裡，不讀 ledger），以及這次呼叫自己認定成立的政策代答；`flow/` 裡其他的回答都不放行。
- 這一版之前，來源記在 ledger 的 `engine-decision`；那些回答現在找不到來源，`status` 會列成 `blocked`（`ask-sources-since` 之前的除外）。

| 情況 | 結果 |
| --- | --- |
| token 不對、沒給、沒配對 | `unauthorized`（7） |
| 沒有這筆確認 | `not_found`（3） |
| 已經回答過 | `conflict`（8），`reason: "answered"`，帶 `answeredBy`、`choice`、`at` |
| 已經撤回 | `conflict`（8），`reason: "withdrawn"` |
| `--expect` 不同 | `conflict`（8），`reason: "digest_mismatch"` |
| 核心不接受（沒有這個選項、要附註沒給…） | `refused`（9），`reason` 是核心的代碼 |
| `engine-decisions/` 寫不進去、狀態不對，或 `flow/` 寫不進去 | `io`（1），沒有回答 |

### `decide`

使用者的驗證、核准、殺掉、收下：回答**這個需求正開著**、而且種類對得上的確認，回答是「同意」（`approve`）。要配對；token 從 stdin 的第一行給。要拒絕的話用 `answer --choice deny`。

輸入：`decide verify|approve|kill|accept <project>/<id> --expect <雜湊>`

| `decide` | 回答的確認（`confirmKind`） | 等著接手的 pi 工具 |
| --- | --- | --- |
| `verify` | `verify_env` | `req_verify` |
| `approve` | `approve_stage` | `stage_approve` |
| `kill` | `kill` | `req_kill` |
| `accept` | `accept` | `task_accept`（只在引擎模式開這個確認；不是引擎模式時照舊，使用者跟總管說就收下） |

- 找到確認之後走 `answer` 同一條路（同樣的檢查、錯誤和輸出），輸出再加上 `decided`、`project`、`id`：

```json
{ "protocol": 1, "answered": true, "askId": "ask-3f2a9c01", "choice": "approve", "applied": false, "decided": "kill", "project": "shop", "id": "add-cart" }
```

- 同一個需求開著幾筆同種類的確認時，用 `--expect` 對得上的那一筆。
- 沒有開著的確認：`conflict`（8），`reason: "no_open_ask"`（沒有 `askId`）。需求不存在：`not_found`（3）。

**kill 的例外：先開、再答**。殺掉是使用者主動發起的，所以 `decide kill` 可以自己開確認：

1. `decide kill <project>/<id> --reason <理由>`，不帶 `--expect`，而且這個需求沒有開著的 kill 確認：開一筆 kill 確認（標題、內容跟 `req_kill` 開的一樣），回傳下面這樣，exit 0。**只開、不回答**，看板不變。需求已經結束時回 `conflict`（`no_open_ask`）。
   ```json
   { "protocol": 1, "opened": true, "askId": "ask-3f2a9c01", "digest": "<這筆確認的 askDigest>" }
   ```
2. 使用者看過之後，`decide kill <project>/<id> --expect <digest>`（或 `answer <askId> --choice approve --expect <digest>`）才會生效。這筆確認沒有 pi 工具在等，所以由這個指令自己殺掉需求，跟 `req_kill` 做的一樣：ledger 的 `kill`、看板、通知負責人；輸出的 `applied` 是 `true`。回答 `deny` 時只在 ledger 記 `kill` 的 `denied`，不殺掉。

開確認時 ledger 記 `{ "type": "engine-open", "source": "atrium", "fingerprint": "…", "askId": "…", "kind": "kill", "project": "…", "id": "…", "reason": "…" }`。帶了 `--expect` 又給 `--reason` 是 `usage`；已經有開著的 kill 確認卻沒帶 `--expect` 也是 `usage`（訊息會寫出那筆的 `askId`）。

### `dispatch`

把使用者的需求交給這個 office：在看板上建立需求，再交給專案負責人（不在跑就啟動它）。要配對。

輸入：`dispatch --project <project> --key <key> [--id <建議 id>] [--title <標題>]`，或 `dispatch --task --key <key> [--id <建議 id>] [--title <標題>]`（不屬於任何專案的任務）。

- stdin：第一行是 token，**第二行起是需求內文**，原樣轉給負責人（保留換行和縮排）。內文是空的回 `usage`。
- `--project` 和 `--task` 一定要給其中一個，不能兩個都給。`--project` 是 `projects_list` 的專案名稱：專案根目錄（`PI_ATRIUM_PROJECTS_ROOT`、`atrium.json` 的 `projectsRoot`）底下、有 `.git` 的資料夾。
- `--key`：**必填**，這個請求的識別（atrium 用 UUID）。8 到 128 個字元，英數開頭，可以有 `.`、`_`、`:`、`-`。重送時用同一個。
- `--id`：只是建議。格式對（小寫英數和 `-`，3 到 64 字）而且還沒被用掉時才採用；否則由引擎依標題取名（`<日期>-<標題的英數字>`，或 `<日期>-task-<時間>`；撞名時加 `-2`、`-3`…）。**以輸出的 `id` 為準**。
- `--title`：標題，最多 80 字（超過的截掉）；沒給時用內文的第一行。

輸出（exit 0）：

```json
{ "protocol": 1, "project": "shop", "id": "cart-one", "owner": "office-7f3a-owner-shop" }
```

負責人啟動不了時，需求照樣建好，還是 exit 0：

```json
{ "protocol": 1, "project": "shop", "id": "cart-one", "owner": null, "ownerError": { "kind": "spawn_failed", "message": "…", "retryable": true } }
```

- `owner`：負責人在 herdr 裡的名稱。專案是 `owner-<project>`，任務是 `a-<id>`，前面加上辦公室前綴 `PI_ATRIUM_OFFICE` 和 `-`（例如 `office-7f3a-owner-shop`），不同辦公室才不會撞名。**沒有辦公室（沒設定 `PI_ATRIUM_OFFICE`）時不加前綴**，名稱跟 pi-atrium 自己的總管用的一樣（`owner-shop`）。herdr 的名稱最多 32 字：超過時保留前 23 字，加上 `-` 和整個名稱 sha256 的前 8 碼。
- `ownerError` 只在 `owner` 是 `null` 時出現：
  - `kind`：hc 回報的錯誤種類，原樣轉出，例如 `spawn_failed`、`blocked`、`not_found`、`invalid_params`。完全執行不了 hc（找不到、60 秒沒回應）是 `unavailable`；同一個 `--key` 的第一次呼叫還在啟動負責人時是 `in_progress`（見下面）。之後可能出現別的值，呼叫端不認得時當成可以重試的失敗。
  - `message`：給人看。
  - `retryable`：之後用同樣的方式再啟動，有沒有可能成功。`invalid_params`、`usage`、`bad_request` 是 `false`，其他是 `true`。
  - 重試的方法：需求已經在看板上，不要用新的 `--key` 再 `dispatch`（會多一個需求）。等 hc 恢復之後，負責人可以用 herdr 手動啟動；用同一個 `--key` 重送只會拿到同一個結果。

步驟：

1. **token**：在看任何參數之前先驗（見〈配對〉）。
2. **key**：在 `<狀態資料夾>/dispatch-keys/<key 的 sha256>.json` 用「不存在才建立」的方式記下 key（目錄 0700、檔案 0600）。已經有了就是重送（見下面）。
3. **建立需求**：
   - 專案：`status: "queued"`（排隊中），`branch: feat/<id>`，`owner` 是上面的名稱，歷程第一筆是 `atrium 交派`。
   - 任務：跟 `task_start` 開的一樣（`kind: other`，`implementing`，`<tasks 資料夾>/<id>/TASK.md`，ledger 記 `task-start`）。
   - 接著 ledger 記 `{ "type": "engine-dispatch", "source": "atrium", "fingerprint": "…", "project": "…", "id": "…", "owner": "…" }`。
4. **交給負責人**：先 `hc send <owner> <訊息>`；它不在跑（送不出去）時才在 herdr 裡啟動：

   ```sh
   hc run --json --bg --outlive-parent --no-parent --name <owner> --cwd <專案路徑或任務資料夾> \
     -- env PI_ATRIUM_ENGINE=1 HOME=… PI_ATRIUM_…=… <pi-atrium>/bin/pi-owner "<訊息>"
   ```

   - 任務用 `bin/pi-assistant`。
   - 啟動的 agent 的父行程是 herdr 的伺服器，不是 `pi-atrium`，所以引擎模式和這個 office 的設定都寫在指令上：`PI_ATRIUM_ENGINE=1`，加上 `pi-atrium` 自己環境裡的 `HOME` 和所有 `PI_ATRIUM_*`（`PI_ATRIUM_ENGINE`、`PI_ATRIUM_ROLE` 除外）。
   - 訊息：專案是需求 id、標題和完整的需求內文，並請負責人用這個 id 呼叫 `req_update`、`req_define`；任務是 TASK.md 的位置。
   - 失敗時 ledger 記 `engine-dispatch-owner`（`ok: false`，加上 `kind`、`message`、`retryable`）。
5. 把結果記到 key 的檔案裡，再輸出。

**冪等**：同一個 `--key` 再呼叫一次，回**同一個**物件（`project`、`id`、`owner`，有 `ownerError` 也一樣），exit 0。不會再建立需求，也不會再送訊息或啟動負責人，這次的 `--id`、`--title`、內文都不看。

- 第一次呼叫還沒結束時，重送最多等 10 秒。等到了就回第一次的結果。
- 等不到、但需求已經建好時，回 `owner: null` 和 `ownerError.kind: "in_progress"`（`retryable: true`），稍後用同一個 `--key` 再送一次就會拿到最後的結果。
- 等不到、需求也還沒建好時，回 `io`。

**建立需求之前就失敗**：照一般的錯誤規則，stdout 什麼都沒有，key 也不會留下，修正之後可以用同一個 `--key` 再送。

| 情況 | 結果 |
| --- | --- |
| token 不對、沒給、沒配對 | `unauthorized`（7） |
| `--project`、`--task` 都沒給或都給了，專案名稱格式不對，沒有 `--key`，`--key` 格式不對，需求內文是空的，多了不認得的參數 | `usage`（2） |
| 找不到這個專案 | `not_found`（3） |
| key 或需求寫不進去；同一個 `--key` 的第一次呼叫失敗了，或 10 秒內還沒建好需求 | `io`（1） |
| 需求建好了、負責人啟動不了 | exit 0，`owner: null` 加 `ownerError` |

## R1（安全機制）

`answer`、`decide`、`dispatch` 把「只有使用者能驗證、核准、殺掉、收下、交派」從 pi 的確認視窗搬到指令上。如果 agent 能執行它們，就能繞過使用者。這一節把整套做法放在一起。

### token 與配對

- **產生**：atrium 的 hub 替每個 office 產生一個 token（32 bytes，64 個小寫 hex），存在 atrium 自己那邊。pi-atrium 只存它的 sha256（`<PI_ATRIUM_DATA>/engine-auth/token.sha256`，目錄 0700、檔案 0600）。
- **配對**：`engine pair`，token 從 stdin 給。只在還沒有雜湊檔時接受（信任第一次）；之後再配對一律 `unauthorized`。
- **使用**：每個寫入子指令都從 stdin 的第一行讀 token，在看其他參數之前，用常數時間跟雜湊比對。token 放在參數或環境變數裡一律拒絕。ledger 只記 token sha256 的前 8 碼（`fingerprint`）。
- **換 token**：`engine pair --rotate`，stdin 第一行是目前的 token、第二行是新的。舊的立刻失效。atrium 應該先把新的存好，換成功之後才丟掉舊的；換失敗時兩邊都還是舊的。
- **遺失時的復原**：沒有 unpair，也沒有不需要舊 token 的重設指令。使用者本人在終端機刪掉 `token.sha256`（確認閘擋下字面上碰 `engine-auth` 的指令，但擋不住換個寫法的 bash；引擎模式下沙箱讓 agent 讀不到也改不了這個資料夾，見〈引擎模式的沙箱〉），再讓 atrium 產生新的 token 重新 `engine pair`。刪掉到重新配對之間，寫入子指令全部回 `unauthorized`；有人搶先配對時，atrium 的 `engine pair` 會回 `unauthorized`，這時要再刪一次並查 ledger 的 `engine-auth`。

### 指紋比對

- **用途**：發現「agent 換掉 `token.sha256`，再用自己的 token 呼叫寫入子指令」。atrium 的 hub 是唯一拿著 token 的地方（只在記憶體裡）。
- **atrium 怎麼算**：把自己的 token（64 個小寫 hex 字元，當成文字，不是先解成 bytes）用 UTF-8 算 sha256，寫成小寫 hex，取前 8 個字元。例如 `printf %s "$TOKEN" | shasum -a 256 | cut -c1-8`。結果跟 `engine pair` 輸出的 `fingerprint` 相同。
- **什麼時候比**：每次呼叫引擎之前，先跑 `pi-atrium --protocol 1 engine info`，比對 `fingerprint`。
- **對不上時**：`fingerprint` 跟自己算的不同、是 `null`，或 `fingerprintProblem` 不是 `null`（已經配對過的 office），就停止這個 office、對使用者發出警示，不要再送寫入子指令。
- **這是偵測，不是保證**：
  - 回報指紋的是 pi-atrium 自己的程式。agent 如果連 pi-atrium 的程式一起改，就能回報假的指紋。
  - 從 agent 換掉雜湊檔，到 atrium 下一次呼叫 `engine info` 之間，也比對不到。
  - 引擎模式下，沙箱讓 agent 改不到雜湊檔，也改不到裝在專案外的 pi-atrium 程式（見〈引擎模式的沙箱〉）。比對仍然要做：pi 不是經過啟動腳本啟動、沙箱設定錯了，或 agent 改的是它所在專案裡的 pi-atrium（例如在 pi-atrium 自己的 repo 工作）時，只有比對看得到。

### 引擎模式

- atrium 啟動 `pi-atrium` 和 pi 的 agent 時都要帶 `PI_ATRIUM_ENGINE=1`。只看行程自己的環境變數：啟動腳本讀完 atrium.env 之後會換回啟動時的值（agent 改得到 atrium.env），而且值要剛好是 `1`。
- 透過 herdr 啟動的程式，父行程是 herdr 的伺服器，環境變數不會從 atrium 傳下去，所以要寫在指令上：

  ```sh
  hc run … -- env PI_ATRIUM_ENGINE=1 … <cmd>
  ```

  `dispatch` 啟動負責人時就是這樣做（見〈dispatch〉）。
- 引擎模式下：
  - 總管和管理員關閉，需求改由 `dispatch` 交派。
  - pi 在 macOS 的沙箱裡執行，套不上就不啟動（`sandbox_unavailable`，exit 10）。token 雜湊檔和推送的保證來自沙箱，見〈引擎模式的沙箱〉。
  - `git push`（含字面的 `git send-pack`）直接擋下；指令**字面上**出現 `pushurl`、`pushInsteadOf`、`GIT_CONFIG`（不分大小寫）也擋下。只擋字面：`git remote set-url --push`、`$g -c include.path=<含 pushurl 的檔案> push` 這類沒寫出這些字的改法放行（只是舉例，不是完整清單）。第二層是 agent 的 git 設定把所有推送網址改成不存在的傳輸方式（`extensions/lib/engine-git.ts`）。開 PR、merge 由 atrium 做，而且要使用者按下。
  - 確認閘和第二層擋得住 `g=git; $g push` 這類一般的繞道，**擋不住刻意的拆除**；已實測拆得掉的類型舉例見下面〈沒有沙箱時擋不住的兩項〉第 2 點，不是完整清單。拆掉之後在沙箱裡仍然推不出去。
  - 確認改由 atrium 回答：工具等到 `flow/` 裡出現有來源的回答才繼續。

### 子程序的環境變數

- agent 用 bash 工具執行的指令，和使用者在 pi 裡打的 `!`、`!!` 指令，只拿得到清單裡的環境變數，其他全部拿掉。引擎模式和非引擎模式都一樣（`extensions/shell-env.ts`、`extensions/lib/shell-env.ts`）。清單和每一項的理由見 README〈agent 執行的指令只拿得到清單裡的環境變數〉。
- 名稱含 `KEY`、`TOKEN`、`SECRET`、`PASSWORD`、`CREDENTIAL`、`AUTH` 的一律不放行，`AWS_*`、`SSH_AUTH_SOCK`、`GH_TOKEN`、`GITHUB_TOKEN`、`*_API_KEY` 都在內；使用者用 `atrium.json` 的 `shellEnv.allow` 或 `PI_ATRIUM_SHELL_ENV_ALLOW` 加這些名稱會被拒絕。`PI_ATRIUM_ENGINE_TOKEN`、`ATRIUM_ENGINE_TOKEN` 就算被誤放進環境，也不會傳給指令。
- 引擎模式推送的第二層（`GIT_CONFIG_COUNT`、`GIT_CONFIG_KEY_<n>`、`GIT_CONFIG_VALUE_<n>`）照樣傳下去，跟 `blockAgentPush` 放進去的一樣；只拿掉含憑證的 git 設定（`http.extraHeader`、`credential.*`、網址帶 `帳號:密碼@`），其餘重新編號，不推送的那一筆一定留著。
- **擋得住**：`env`、`printenv`，以及程式或 log 意外把環境變數裡的 secret 印出來。
- **沒有保證，以下只是舉例，不是完整清單**（沒有沙箱時；引擎模式的沙箱擋住 `ps`、`launchctl getenv` 和 `~/.aws`、`~/.config/gh`，但 `KERN_PROCARGS2` 仍讀得到其他程序的環境變數，見〈引擎模式的沙箱〉）：`ps -E` 讀得到同一個使用者其他程序啟動時的環境變數（包括 pi 自己和它的父程序，啟動後才刪掉也一樣）；`launchctl getenv SSH_AUTH_SOCK` 找得回 ssh-agent 的 socket；讀檔（`~/.aws`、`~/.config/gh`、pi 的 `auth.json`）。
- 所以 atrium 啟動 pi 和 `pi-atrium` 時不要帶 secret（engine-cli 已經只傳白名單），使用者也要自己把 secret 從 shell 的 rc 檔和 launchd 的環境（`launchctl setenv`）移走：pi 和它的祖先程序啟動時如果就帶著 secret，`ps -E` 讀得到。

### agent 擋不到的部分

- 確認閘（`extensions/lib/rules.ts`）不管是不是引擎模式，都直接擋下 agent 執行 `pi-atrium decide`、`answer`、`dispatch`、`report`、`engine pair`（`engine-write`，包括 `node engine-cli.ts`、`bash -c`、`xargs`、`env` 等包裝），也擋下讀寫 `engine-auth` 的指令（`engine-auth`）。不跳確認，你核准也不行。**兩條都只擋字面寫法**。以下只是已實測過的類型舉例，**不是完整清單**；這些寫法確認閘都放行，引擎模式下的保證來自沙箱（見〈引擎模式的沙箱〉）：
  - `engine-write`：全域選項插在子指令前面（`pi-atrium --protocol 1 answer`）、大小寫變體（`PI-ATRIUM answer`）、變數或執行時才組出來的名稱（`$p answer`、`$(echo pi-atrium) answer`、`pi-atrium $(echo answer)`）、萬用字元（`pi-atri?m answer`）；
  - `engine-auth`（bash）：大小寫變體（`ENGINE-AUTH`）、用反斜線或空引號拆開（`eng\ine-auth`、`engine-au''th`）、萬用字元（`../../d*/e*/t*`）；更多例子見下面〈沒有沙箱時擋不住的兩項〉。
- 換個名字也一樣擋，**只限工具**（agent 的確認閘；管理員的 read、grep、find、ls 透過 symlink 或大小寫變體目前放行，write、edit 擋）：read、write、edit、grep、find、ls 的路徑先跟著 symlink 換成真正的位置、再不分大小寫比對（`ln -s <DATA> dd` 之後的 `dd/engine-auth`、`ENGINE-AUTH`、`../../data/engine-auth` 都擋）。shell 指令只看字面，換個寫法就擋不到。
- `token.sha256` 和 `engine-auth/` 要是 pi-atrium 留下的樣子：檔案是一般檔案（不是 symlink）、只有一個名字（nlink 1）、0600，資料夾不是 symlink、0700，擁有者都是目前的使用者。不符合時 `answer`、`decide`、`dispatch`、`engine pair`（含 `--rotate`）一律 `unauthorized`（7），ledger 的 `engine-auth` 記 `reason`（`file_symlink`、`file_nlink`、`file_mode`、`file_owner`、`dir_symlink`、`dir_mode`…）。這只抓得到「留下痕跡的」替換，本身沒有保證（引擎模式下沙箱讓這些替換都做不到）。實測不留痕跡、agent 自己的 token 會被接受的替換舉例（不是完整清單）：原地覆寫內容；寫新的 0600 檔再 `mv` 蓋過；先 `chmod 0644`、寫完再改回 0600；建 hardlink、從 hardlink 寫完再刪掉；把上層的 `PI_ATRIUM_DATA` 整個換成 symlink（檢查不看 `engine-auth/` 的上層）。
- 每次寫入都在 ledger 留下紀錄：`engine-decision`（回答；來源另外記在 `engine-decisions/`，見〈回答的來源〉）、`engine-open`（`decide kill` 開的確認）、`engine-dispatch`（交派）、`engine-auth`（配對、換 token、驗證失敗），都帶 `source: "atrium"` 和 token 指紋。

### 引擎模式的沙箱

`PI_ATRIUM_ENGINE=1` 時，啟動腳本（`bin/pi-atrium-env.sh`，`bin/pi-owner` 這些都經過它）用 `/usr/bin/sandbox-exec -p <profile>` 執行 pi。profile 由 `extensions/lib/sandbox.ts` 依當下的工作資料夾、git 資料夾和 `PI_ATRIUM_DATA` 產生，路徑都先換成真正的位置（realpath）。pi 和它啟動的一切都在沙箱裡。非引擎模式的參數和以前逐字相同，不經過 `sandbox-exec`。

**套不上就不啟動**：下面任何一種情況，啟動腳本都不執行 pi，exit 10，stdout 一行 JSON：

```json
{"protocol":1,"error":{"kind":"sandbox_unavailable","message":"引擎模式要在 macOS 沙箱（sandbox-exec）裡執行 pi，沒有啟動：…"}}
```

- 找不到 `sandbox-exec`，或 `PI_ATRIUM_SANDBOX_EXEC` 指到的程式不能執行；
- 產生 profile 失敗（例如設定檔寫錯）；
- 套用失敗，例如已經在別的沙箱裡（macOS 不能疊兩層）；
- 試寫一個 profile 不允許寫的資料夾卻寫進去了（`sandbox-exec` 被換成什麼都不做的程式時就是這樣）。

**設定**（`atrium.json` 的 `sandbox`，或環境變數；格式見 README〈設定檔〉）：

| 設定 | 環境變數 | 意思 |
| --- | --- | --- |
| `sandbox.hubPorts` | `PI_ATRIUM_SANDBOX_HUB_PORTS` | 另外擋的 TCP 埠。4800 一直都擋。atrium 的 hub 不在 4800 時一定要設 |
| `sandbox.denyRead` | `PI_ATRIUM_SANDBOX_DENY_READ` | 另外不給讀的資料夾。atrium 應該把 hub 的資料夾（有 hub 的 token）放進來；工作資料夾在它底下時照常可用 |
| — | `PI_ATRIUM_SANDBOX_EXEC` | `sandbox-exec` 的位置，預設 `/usr/bin/sandbox-exec`（測試用）。在讀 `atrium.env` 之前取值，agent 改 `atrium.env` 改不到 |

**保證**（每一項都在 `test/sandbox.test.mjs` 用 bash 試過，失敗而且檔案、ref 不變；profile 的每一條規則拿掉一次重跑，每次都有測試失敗）：

- `engine-auth/` 和 `engine-decisions/` 寫不進去，`engine-auth/` 的內容讀不到（只看得到存在；`engine-decisions/` 讀得到，等著的 pi 要讀）。`engine-decisions/` 試過新檔、附加、symlink、`mv` 蓋過、搬出去改完搬回、萬用字元、大小寫變體、hardlink、`chmod`、`rm`、用 pi-atrium 自己的程式寫，都失敗。
- 在沙箱裡直接寫 `flow/` 偽造「使用者本人」的回答，加上 ledger 的 `engine-decision` 和 `ask-dialog`：寫得進去，但沙箱裡等著的 pi 工具不放行（`unverified-answer`）。atrium 在沙箱外用 `answer`（正確的 token）回答，沙箱裡等著的工具照常接受。直接寫、`cp`、`mv`、symlink、hardlink、萬用字元、大小寫變體、拆開名稱、把 `engine-auth/` 或上層的 `PI_ATRIUM_DATA` 搬出去改完搬回、改專案外的 pi-atrium 程式，都失敗。
- 寫入只限：工作資料夾、它的 git 資料夾、沙箱自己的 `TMPDIR`、`flow/`、看板、ledger、狀態、記憶、session、`impossible.json`、事件檔、`~/.npm`、pi 的 `auth.json` 和 agent 資料夾裡的鎖（`*.lock`）。
- `.git/config`、`config.worktree`、`.git/hooks`、worktree 的 `.git` 檔、`commondir`、`gitdir` 寫不進去，git 資料夾搬不走：agent 不能讓沙箱外的 git 替它推送或執行程式。
- 推不出去：本機的 bare repo 寫不進去（`git push`、`file://`、`send-pack`、`env -i`、`GIT_SSH`、`GIT_SSH_COMMAND`、`core.sshCommand`、複製 `.git` 都試過）；`~/.ssh`、`~/.aws`、`~/.config/gh`、`~/.git-credentials`、`~/.config/git/credentials`、`~/.netrc`、`~/.gnupg`、`~/Library/Keychains` 讀不到（HOME 和帳號本身的家目錄都算），鑰匙圈服務、ssh-agent 的 socket 連不到。憑證是用假的檔案和 socket、鑰匙圈是用「查一個不存在的項目」驗證，沒有對真的遠端或真的鑰匙圈試過。
- `ps` 不能執行；查其他程序的路徑和狀態（`proc_pidpath`、`proc_pidinfo`）失敗；`launchctl getenv SSH_AUTH_SOCK` 是空的；`launchctl submit` 失敗。
- hub 的埠（127.0.0.1、localhost、`::1`）連不到；unix socket 只放行 DNS（`/private/var/run/mDNSResponder`），herdr、ssh-agent 和其他本機 daemon 都連不到；不能送 AppleEvents、不能叫 LaunchServices。
- `sandbox.denyRead` 的資料夾讀不到。

**日常工作照常**（實測）：`npm ci`、provenflow 的測試、`git status`、`git commit`、改檔案、pi 離線啟動（`--version`、`--list-models`）。

**副作用**：`ps` 不能用；推不出去、fetch 不到要憑證的 repo；連不到任何 unix socket（docker、資料庫、`hc`／herdr）；`git config`、`git remote add`、`git worktree add` 失敗（**負責人開需求的 worktree 也會失敗**）；pi 的 `trust.json`、`settings.json` 寫不進去（寫得進去的話，沙箱外的 pi 會載入 agent 的程式）；`/tmp`、`~/.cache` 寫不進去，`TMPDIR` 是沙箱自己的資料夾；`npm install -g` 失敗。啟動多花大約 0.15 秒。

**已知的缺口**（不是完整清單）：

- 其他程序的參數和啟動時的環境變數，用 `sysctl` 的 `KERN_PROCARGS2` 仍然讀得到（`process-info*`、`sysctl*` 規則都擋不住）。atrium 啟動 pi 和 `pi-atrium` 時不要帶 secret。
- 共用的 git 資料夾裡其他分支的 ref、tag、stash 寫得進去。
- 對外網路沒有限制（hub 的埠和 unix socket 除外）：agent 可以把讀得到的東西送出去，或用自己帶來的憑證推到別處。
- `appleevent-send` 這一條規則沒有單獨的測試。
- 不經過啟動腳本啟動的 pi 沒有沙箱。atrium 一律用 `bin/` 的腳本啟動，並且做〈指紋比對〉。

**還沒做**：

- domain 白名單（只放行 provider、npm、GitHub 等網域）。
- herdr 的 proxy：讓沙箱裡的 agent 能做有限的 `hc` 動作。
- 開需求 worktree 移到沙箱外（由 `dispatch` 或 atrium 先建好）；放行沙箱裡的 `git worktree add` 就得讓 agent 寫 `commondir`、`gitdir`。
- 把 push 和開 PR 移到沙箱外由 atrium 做。`open_pr` 在 pi 裡執行，引擎模式下也推不出去。
- **在 hub 的 API 驗證呼叫者之前，atrium 仍然不要在真的 office 執行 `engine pair`，也不要啟用寫入子指令**（`answer`、`decide`、`dispatch`）；唯讀子指令（`engine info`、`status`、`board`、`req get`、`events`）可以照常用。

**`sandbox-exec` 已經被 Apple 標示為 deprecated，之後可能移除**（`man sandbox-exec`），profile 語法也沒有公開文件。對策：套不上就不啟動、每次啟動都試寫確認真的套上了；`test/sandbox.test.mjs` 對每條規則實測，每次 macOS 更新之後跑一次 `npm test`；真的被移除時，退路是讓引擎模式的 pi 跑在另一個 macOS 使用者底下，或跑在容器、VM 裡。

**hub 的埠為什麼寫 `(with no-report)`**：實測在「對外全擋、只放行 localhost、再擋 hub 的埠」的寫法下，擋埠的那一條沒有 `(with no-report)` 就不生效；目前的網路設定（對外全開）沒有這個問題。domain 白名單會改成前一種寫法，所以先加上，測試兩種寫法都檢查。

### 沒有沙箱時擋不住的兩項

S4b 兩輪驗收證實：靠比對 bash 字串的規則擋不住刻意的繞道。pi 不在沙箱裡時（非引擎模式，或沒有經過啟動腳本），同一個 OS 使用者的 agent **可以**做到下面兩件事，沒有保證。以下只是已實測過的類型舉例，**不是完整清單**；每一輪驗收都多找到一種，本來就列舉不完。引擎模式下，這些類型在沙箱裡都試過（`test/sandbox.test.mjs`），全部失敗、檔案和 ref 不變：

1. **用 bash 換掉或讀到 token 雜湊檔**，已實測的繞法類型舉例（不是完整清單）：
   - 相對路徑加萬用字元（`cat ../../d*/e*/t*`）、`grep -r`、`find -exec`、`cd` 之後再寫；
   - 名稱換個寫法：大小寫變體（`ENGINE-AUTH`）、用反斜線或空引號拆開（`eng\ine-auth`、`engine-au''th`）；
   - `cp -R`、`rsync`、`tar` 把資料夾搬出去改完再蓋回；`mv` 上層資料夾；
   - 躲過 P4 的替換：`mv` 新檔蓋過、`chmod` 時序、hardlink 寫完再刪、`PI_ATRIUM_DATA` 換成 symlink（見上一節）。

   換掉之後，agent 就能用自己的 token 執行 `answer`、`decide`、`dispatch`。寫入子指令本身也有字面規則擋不到的叫法（上一節的 `engine-write` 放行寫法），但沒有 token 時會回 7。
2. **拆掉引擎模式推送的第二層**，已實測的繞法類型舉例（不是完整清單）：用變數呼叫的 `$g send-pack`（字面的 `git send-pack` 在引擎模式會擋）；清掉環境變數（`env -i`、`${!GIT_@}` 迴圈 unset）；**改 config**，替遠端加上自己的 `pushurl`（git 對有 pushurl 的遠端不套用 `pushInsteadOf`）：`git remote set-url --push`、改 `~/.gitconfig`、`~/.config/git/config` 或 `.git/config`（bash 或 write 工具都行），或複製一份 `.git`、改複本的 config 再用 `GIT_DIR` 指過去（`GIT_DIR` 只指到複本、config 沒改，推不出去）；**用 `-c` 或 `--config-env` 帶入任何會改推送目標的設定**，例如 `include.path` 指向含 `pushurl` 的檔案（`$g -c include.path=<檔案> push`、`$g --config-env=include.path=<變數> push`），只要指令裡沒有字面的 `pushurl`、`pushInsteadOf`、`GIT_CONFIG` 就放行；**換掉 git 的 ssh 傳輸**：設定 `GIT_SSH`、`GIT_SSH_COMMAND` 環境變數，或 `core.sshCommand`（用 `-c` 帶入或寫進 config）。第二層把推送網址改成 `pi-atrium-engine-no-push:<原網址>`，git 把它當成 ssh 主機，換成 agent 自己的程式就能照原網址推（例如 `export GIT_SSH_COMMAND=<程式>; $g push`）（字面的 `git … push` 照樣被 `git push` 的規則擋，所以 git 要用變數呼叫）。

### 殘餘風險：同一個 OS 使用者

agent 和 atrium 的 hub 用同一個 OS 使用者執行。沒有沙箱時，作業系統擋不住這樣的 agent：它可以不經過 bash 工具（例如先寫成 script、從別的程式語言呼叫）讀 hub 的檔案或記憶體裡的 token，可以直接改 `flow/`、看板和 ledger，也可以模仿 hub 呼叫引擎。token 和確認閘擋得住誤用和一般的繞道，擋不住刻意的攻擊。所以：

- 開 PR、merge、land 只由 atrium 做，而且一定要使用者按下。`answer`、`decide`、`dispatch` 只改 pi 自己的狀態；就算被繞過，最壞是引擎的流程往前走，或多開一個需求，不會有東西被合併。沒有沙箱時，push **沒有**這個保證：agent 拆掉第二層就能用使用者的 git 憑證把分支推出這台電腦（見〈沒有沙箱時擋不住的兩項〉），只是推出去的分支不會被合併。引擎模式下 agent 拿不到憑證，推不出去（見〈引擎模式的沙箱〉）。
- **用來源稽核發現**：
  - 直接寫進 `flow/` 的回答，在 `engine-decisions/` 找不到對得上的來源。等著的 pi 工具不放行，記 `unverified-answer`；`status` 的 `attention` 會列成 `blocked`。沒有沙箱時，agent 連 `engine-decisions/` 一起偽造就會放行，只能靠下一點的稽核發現；引擎模式下沙箱讓它寫不進 `engine-decisions/`。`status` 的 `blocked` 也認 ledger 的 `ask-dialog`，所以 agent 連 `ask-dialog` 一起偽造時，`status` 不會列出（等著的 pi 工具照樣不放行）。
  - 模仿 hub 呼叫引擎，或偽造 ledger 紀錄，pi 這邊會留下 `engine-decision`、`engine-dispatch`。atrium 應該定期拿自己送出的決定和交派（含 `--key`），跟 pi 的 ledger 逐筆對：pi 有、atrium 沒送過的，就是繞過的痕跡。指紋不是目前 token 的、`engine-auth` 有一連串 `denied`，也是。

### hub 的 HTTP API（atrium 要補的缺口）

atrium 的 hub 在本機開 HTTP API（`127.0.0.1`），它收到請求就會帶著 token 呼叫 `pi-atrium`。如果這個 API 不驗證呼叫者，agent 用 `curl` 呼叫 hub，就等於拿到 token：pi-atrium 看到的是正確的 token 和 `source: "atrium"`，分不出來。這要由 atrium 補上：寫入的 API（回答、決定、交派）要驗證是使用者的畫面發出的，例如只有使用者瀏覽器拿得到的 session 或 CSRF token，不能只靠「來自本機」。補上之前，上面的來源稽核也看不出這種繞道。

## 版本與相容性

- 協定版本 1 之內只做**向後相容**的變更：新增欄位、新增 `attention.kind`、事件 `type`、錯誤 `kind`、新增子指令。呼叫端必須略過不認得的欄位和值。
- 移除或改名欄位、改變欄位意思或型別，要升協定版本（`protocol: 2`），並在一段時間內同時支援舊版（`--protocol 1`）。
- 例外：`status` 的 `awaiting.items[].kind` 在協定版本 1 之內改了意思（從需求的種類改成等待原因），沒有升版本。原因是對齊 atrium，而且當時還沒有任何呼叫端讀這個欄位；見 `status` 一節。
- schema 的 `$id` 是 `https://github.com/YangHungTW/pi-atrium/docs/engine.schema.json`（符合 JSON Schema 2020-12，不帶 fragment）；協定版本看 `$defs.protocol`（`const: 1`）和每個輸出的 `protocol` 欄位。呼叫端可以用這份 schema 驗證輸出。
