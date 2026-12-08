# provenflow

atrium 和 pi-atrium 共用的流程核心。整個核心就是一個純函式：

```ts
step(state, command, env: { now, newId }) → { state, events, effects, reply }
```

核心負責**決定**，宿主（pi-atrium 的 extension 和 CLI、atrium 的 hub）負責**執行**：跑指令、問人、開 PR、派 agent。宿主做完後，再用 command 把結果回報給核心。

- **events**：已經發生的事實，寫進共用的事件流（`docs/engine-protocol.md`，協定 1）。`seq` 和 `ts` 由儲存層加上。
- **effects**：請宿主去做的事。

> **核心行為要變更，必須先更新 golden 和 storeConformance。** 先改 `golden/` 的情境或 `testkit/conformance.ts`，讓它們描述新的行為，看到測試失敗之後，再改 `src/`。兩個宿主都靠這兩組測試確認自己沒有偏離核心。

## 目前的範圍（骨架）

已實作：確認（ask）的開、答、撤回，以及宿主依政策自動核准；effect 結果的回報；等你處理的事（attention）；等待數量（awaiting）；需求流程（`src/flow/`，見〈需求流程〉）。計畫（Plan，DAG）的規則之後再搬進來，型別已經先定好。

## 規則（`test/boundary.test.ts` 會檢查）

`src/` 會被 atrium 原樣複製進它自己的 repo，所以：

- **零 runtime 相依**：不 import pi、typebox 或任何 npm 套件，也不 import `src/` 以外的檔案。
- **只用相對 import，而且要寫 `.ts` 副檔名**：例如 `./types.ts`。
- **不做 I/O、不讀外部狀態**：不碰 `node:fs`、`node:child_process`、`process`（包括 `process.env`）、網路（`fetch`）、時鐘（`Date.now`、沒有參數的 `new Date()`、`performance.now`）、亂數（`Math.random`、`crypto.randomUUID`），也不用 `require`。時間由 command 的 `at` 和 `env.now` 帶進來，id 由 `env.newId` 產生。
- **只用可擦除的 TS 語法**：不用 enum、namespace、parameter properties。`tsconfig.json` 開了 `erasableSyntaxOnly` 和 `verbatimModuleSyntax`；`src/` 的 `types` 是空的，所以寫到 `process` 或 `Buffer` 時，型別檢查就會報錯。
- **純 ESM，沒有 postinstall，也沒有 build**。Node 下限是 22.19：不用 22 沒有的 API。
- **`testkit/` 只 import `node:test` 和 `node:assert`**；對 `src/` 只用 `import type`。這樣宿主可以把 testkit 複製到自己的 store 旁邊直接執行。
- **step 不改動傳進來的 state**：測試會把 state 深度凍結後再呼叫 step。

## 名詞

| 名詞 | 意思 |
|---|---|
| stage kind `verify` | 使用者驗證某個環境（例如 staging） |
| `proof` | item 自己的檢查指令，由系統執行 |
| `check` | 由不是作者的人做的驗收 |
| `gate` | 對整個成果、在乾淨 checkout 上執行的指令 |
| ask / confirm | 等使用者決定的事。在事件流上叫 `confirm.*` |
| attention | 等你處理的事的完整清單 |
| awaiting | 等使用者的數量：等驗證的 PR，加上還沒回答的確認 |

狀態值：
- Plan：`proposed`、`running`、`gating`、`done`、`blocked`、`rejected`、`cancelled`、`landed`
- Item：`planned`、`queued`、`running`、`done`、`failed`、`blocked`、`cancelled`

## Command

形狀是 `{ type, at, by, cmdId, payload }`。`by`（Actor）有三種：

| kind | 欄位 | 是誰 |
|---|---|---|
| `person` | `name?` | 使用者本人。只有 person 能回答確認（`ask.answer`） |
| `agent` | `role`、`name`、`office?` | 正在工作的 LLM。`role` 是宿主對它職務的稱呼，`office` 是它所在的 office（宿主有多個 office 時用，例如 atrium） |
| `host` | `name` | 宿主程式本身，或它的某個部分；`name` 說明是哪一個 |

已知的值列在 `src/types.ts` 的 `AGENT_ROLES` 和 `HOST_NAMES`，其他字串也接受：

| 宿主 | Actor |
|---|---|
| atrium 的使用者 | `{ kind: "person" }` |
| atrium 的 desk、manager、worker、checker、post | `{ kind: "agent", role: "desk" \| "manager" \| "worker" \| "checker" \| "post", name, office }` |
| atrium 的 hub | `{ kind: "host", name: "hub" }` |
| hub 自己跑 verify、gate，追蹤 PR，重啟後還原，自動核准 | `{ kind: "host", name: "hub:verify" \| "hub:gate" \| "hub:pr" \| "hub:restore" \| "hub:auto-approve" }` |
| atrium 的 routine | 由 host 發起（`{ kind: "host", name: "routine" }`），實際由 agent 執行：routine 開始時的 command 是 host 送的，之後 routine 自己的 command 由執行它的 agent 送出（`{ kind: "agent", … }`） |
| pi-atrium 的使用者 | `{ kind: "person" }` |
| pi-atrium 的 dispatcher、owner、reviewer 等 | `{ kind: "agent", role, name }` |
| pi-atrium 本身 | `{ kind: "host", name: "pi-atrium" }` |

**安全：核心不驗證身分。** `by` 寫什麼，核心就照著相信。宿主只有在入口確認是使用者本人之後，才能把 `by` 填成 person。atrium 提醒過：本機來的請求只檢查 Host 和 Origin，光靠請求本身證明不了是使用者；宿主要另外確認（例如使用者在 UI 上的操作、帶有使用者 token 的請求），不能因為請求來自本機就填 person。宿主自己決定的核准，要用 `ask.autoAnswer` 以 host 的名義送出，不能冒用 person。

| type | 誰能送 | 說明 |
|---|---|---|
| `ask.open` | host | 開一個確認。`kind` 可以是 approve_plan、approve_gate_cmds、merge、kill、choice、free_text；另外帶 `title`、`detail`、`choices[{id, label, risk?, default?}]`、`allowNote?`、`subject?`、`autoPolicies?`、`deadlineMs?` |
| `ask.answer` | **只有 person** | 帶 `{ id, choice }`。free_text 改帶 `{ id, note }`，`allowNote` 的確認也可以附 `note` |
| `ask.autoAnswer` | **只有 host** | 宿主依政策自己核准：帶 `{ id, choice, policy }`。只有確認在開啟時的 `autoPolicies` 列了這個 `policy` 才接受，否則回 `policy_not_allowed`。free_text 的確認不能自動回答 |
| `ask.withdraw` | host | `reason` 只能是 `superseded`、`expired`、`cancelled` |
| `effect.report` | host | 帶 `{ effectId, outcome: ok \| failed \| cancelled \| guard_denied, data?, reason? }` |
| `attention.dismiss` | person | 清掉一筆通知（例如 guard_denied）。確認本身不能清，只能回答 |

規則：
- **被拒的 command 什麼都不改**：不認得的 type、寄件者不對、格式錯、違反規則，都回 `{ ok: false, code, detail? }`，沒有事件也沒有 effect。`code` 只是代碼，給人看的文字由各宿主自己決定。
- **同一個 `cmdId` 再送一次是 noop**：回 `{ ok: true, noop: true }`。核心記得最近 500 個 cmdId；被拒的 command 不會占用它的 cmdId。
- **人的決定只接受 `by.kind` 為 person**。agent 或 host 用 `ask.answer` 代答都會被拒（`not_allowed`）。宿主要負責證明一個 command 真的來自使用者本人（見上面的〈安全〉）。
- **自動核准不冒用 person**：確認在 `ask.open` 時用 `autoPolicies`（例如 `["single-project-with-gate"]`）宣告可以依哪些政策自動核准。之後 host 送 `ask.autoAnswer`，產生的事件是 `confirm.answered{ by: { kind: "host", name }, policy }`，看得出是宿主依哪個政策核准的。沒宣告政策的確認只能等使用者回答；agent 送 `ask.autoAnswer` 會被拒（`not_allowed`），都不產生事件。
- **沒有 UI 時，確認一直等**：核心不會讓確認自己過期或自動拒絕；等待中的確認會算進 awaiting。宿主可以依照 effect 的 `deadlineMs` 自己決定撤回，這時理由是 `expired`。
- **`guard_denied` 會變成一筆 attention**：宿主的守門（權限閘或使用者）拒絕執行某個 effect 時，核心不會自動重試，而是新增一筆 `guard_denied` 等使用者處理。

## Event

pi-atrium 協定 1 既有的事件（`docs/engine-protocol.md`），名稱和欄位都不變：

`req.created`、`req.status`、`req.stage`、`pr.opened`、`pr.verified`、`awaiting.changed`。

已和 atrium 定案、尚未在 pi-atrium 實作的事件（`docs/engine-protocol.md` 還沒有，實作時才加進去）：

`attention`、`confirm.asked`、`confirm.withdrawn`、`pr.prepared`、`merge.requested`、`close.requested`、`usage`。

新增的事件（屬於相容的新增）：
- `confirm.answered{ id, choice, by, note?, policy? }`：使用者回答時 `by` 是 person；宿主依政策自動核准時 `by` 是 host，並帶 `policy`
- `dispatch.requested{ effectId, item, role, project, brief, readOnly }`：不帶路徑
- `land.requested`
- `plan.status`
- `item.status`
- `finding{ severity: info | warning | error, what, … }`

各事件的細節：
- `confirm.asked`：帶 `id`、`effectId`、`kind`、`title`、`detail`、`choices`、`allowNote`、`subject?`、`autoPolicies?`。
- `attention`：每次都送**完整清單**，`rev` 逐次加 1，只有清單內容改變時才送。
- `awaiting.changed`：`{ count, limit }`，只有數量改變時才送。

排列順序：同一個 command 產生的事件，先放這個 command 自己的事件，再放 `awaiting.changed`，最後是 `attention`。

完整型別在 `src/types.ts`。

## Effect

每個 effect 都帶 `effectId`，可以帶 `deadlineMs`。目前定義的種類：

`ask.person`、`proof.run`、`gate.run`、`pr.open`、`pr.merge`、`pr.close`、`agent.dispatch`、`git.integrate`、`git.land`、`notify`

規則：
- 還沒回報的 effect 留在 `state.pending`。
- `ask.person` 只能靠回答或撤回來關閉，不能用 `effect.report` 回報。
- `failed` 會產生一筆 `finding`；`ok` 和 `cancelled` 只把它從 pending 移除，後續怎麼處理由發出這個 effect 的那部分規則決定。

## 儲存：`FlowStore`

```ts
load()                                  → { state, rev }
commit({ state, events, at, expectRev? }) → { ok: true, rev, events: 加上 seq、ts 的事件 } | { ok: false, conflict: true, rev }
readEvents(afterSeq, limit?)            → seq > afterSeq 的事件
lastSeq()
```

規則：
- seq 從 1 開始，每筆加 1，不重複、不跳號，重開後也不變。檔案版的 seq 就是事件在 `events.jsonl` 的行號。
- 一次 commit 的事件 seq 連續、`ts` 都等於 commit 的 `at`，讀的人會看到整批或整批都看不到。
- 帶了 `expectRev`、而 store 已經前進時，commit 會被拒，被拒的 commit 什麼都不留下。
- `MemoryStore` 在 `src/store.ts`。
- 任何 store 都要通過 `testkit/conformance.ts` 的 `storeConformance(makeStore)`：seq 從 1 開始且連續、同一毫秒、並行 commit、afterSeq 嚴格大於、rev conflict、回傳的是複本。

## Golden 情境

情境放在 `golden/*.json`，runner 在 `testkit/golden.ts` 的 `runGolden(scenario, { step, initialState, makeStore, project? })`。跑之前會先用 `validateScenario` 檢查格式，一次列出所有問題。

```jsonc
{
  "format": 2, "name": "…", "description": "…",
  "actors": { "user": { "kind": "person" } },  // 選用：step 的 by 可以寫這裡的名字
  "given": { "config": { "maxAwaiting": null }, "state": { /* 蓋在 initialState 上的欄位 */ } },
  "steps": [
    { "at": "2026-12-08T09:00:00.000Z",
      "cmd": { "type": "ask.open", "cmdId": "c1", "by": { "kind": "host", "name": "x" }, "payload": { } },
      // 或者不寫 cmd，改寫宿主對 effect 的回報（runner 以 host 的名義送 effect.report）：
      // "report": { "effect": "git.land" 或 "effectId": "eff-3", "outcome": "failed", "data": { }, "reason": "…", "by": "hub" },
      "group":   "do-3",          // 相鄰、同名的 step 是同一組（對應 atrium 的一個 do）；沒寫就自己一組
      "reply":   { "ok": true },  // 部分比對；沒寫就是 { "ok": true }
      "events":  [ ],             // 完全相同、順序相同，帶 seq、不寫 ts（ts 一律要等於 at）
                                  //   沒寫：不檢查；寫 []：要求沒有事件
      "effects": [ ],             // 完全相同、順序相同；沒寫：不檢查；寫 []：要求沒有 effect
      "changes": [ ] }            // 宿主的 projector 算出的變化，以「組」為單位比對（見下）
  ],
  "final": { "state": { }, "lastSeq": 6 }  // state 部分比對
}
```

- **changes 以組比對**：預期的是組內任何一步寫的 changes 合在一起；實際的是組內每一步各自用 `project(前一步, 這一步)` 算出的列，全部合在一起（聯集，保留重複）。兩邊都不分順序。所以中間狀態也看得到，例如 `planned→queued`、`queued→running` 兩列，而不是只有 `planned→running`。組內沒有任何一步寫 changes 就不檢查。
- **events 和 effects 沒寫就不檢查**；要求「沒有」就明寫 `[]`。`golden/` 裡的情境每一步都明寫。
- **宿主回報**：宿主才知道的結果（verify 和 gate 的 exit、合併衝突、land 被拒、GitHub 的回覆）寫成 `report` step。`effect` 寫 effect 的種類時，當下必須正好有一個那種 effect 在等，否則情境失敗；不確定時用 `effectId`。
- id 由 runner 產生：`<prefix>-<n>`，每個 prefix 各自從 1 開始數，所以每次跑的結果都一樣。
- 測試會逐一改動每個預期的事件、effect、reply 和 final，確認 runner 一定會失敗。
- 目前有 4 個情境：`confirm-answered`、`confirm-auto-approved`、`confirm-withdrawn`、`guard-denied`。

### 對照 atrium 的 fixture

atrium 的 10 個 fixture（atrium main `c2627d0` 的 `test/fixtures/flow-golden/`，`docs/flow-golden.md`）原樣複製在 `test/fixtures/atrium/`。`testkit/atrium.ts` 的 `fromAtrium(fixture)` 把它轉成上面的格式，`test/atrium.test.ts` 確認 10 個都轉得過、格式沒有錯誤：
- 每個 `do` 是一組，組名是 `<第幾個 do>:<do>`。
- 這個 `do` 之後、下一個 `do` 之前的 `on` 列，就是這組的 `changes`。
- 時間照 atrium 的規則：從 2026-01-01T00:00:00Z 開始，每個 `do` 加 10 秒。
- atrium 的 fixture 沒有事件、effect 和 reply，所以轉出來的 step 都不寫，也就不檢查。

人名對 Actor（`ATRIUM_ACTORS`）：

| atrium fixture 的 `by` | Actor |
|---|---|
| `user` | `{ kind: "person" }` |
| `Nadia` | `{ kind: "agent", role: "manager", name: "Nadia", office: "main" }` |
| `Mika`、`Jun` | `{ kind: "agent", role: "worker", name, office: "main" }`（c1 這類檢查由沒寫那份工作的 worker 做） |
| 沒寫 `by` 的 `follow_pr` | `{ kind: "host", name: "hub:pr" }` |
| `hub`、`hub:verify`、`hub:gate`、`hub:pr`、`hub:restore`、`hub:auto-approve`、`routine` | `{ kind: "host", name }` |

**還不能跑**：Plan 和 Item 是 S5 的範圍。要讓這 10 個情境真的通過，核心還缺這些 command（`test/atrium.test.ts` 會比對這份清單和 `COMMAND_TYPES`）：

| atrium 的 `do` | 缺的 command | 用到的情境 |
|---|---|---|
| `submit_plan` | `plan.submit` | 全部 |
| `approve_plan` | `plan.approve` | b–j |
| `report_done` | `item.report` | 全部 |
| `retry_item` | `item.retry` | e、f |
| `revise` | `item.revise` | g |
| `cancel_plan` | `plan.cancel` | h |
| `land` | `plan.land` | a、i |
| `open_pr` | `pr.open` | j |
| `follow_pr` | `pr.observed` | j |
| `merge_pr` | `pr.merge` | j |

另外還要：
- 每組補上宿主的 `report` step，例如 verify、gate、合併、land 的結果。
- atrium 提供 `project(before, after)`，產生 `plan`、`item`、`verify`、`land`、`pr.*` 這些列。
- i 的 `{"on":"land","result":"refused",…}` 由宿主的守門決定，用 `report` 回報 `git.land` 失敗，再由 projector 從核心記下的結果產生。

## 需求流程（`src/flow/`）：核心只回傳代碼

`src/flow/` 放的是從 pi-atrium 搬進來的需求流程規則，從套件入口以 `flow` 匯出：關卡、board 寫入代表的事件、等你處理的事、engine 的顯示格式。

**核心只回傳代碼，不放給人看的文字。** 需要給人看的地方，核心會回傳 `{ code, …值 }`（型別 `FlowMessage`，見 `src/flow/messages.ts`），由宿主決定怎麼寫成文字。pi-atrium 的寫法在 `extensions/lib/flow-text.ts`，內容跟搬家前一字不差。`test/flow-rules.test.ts` 會確認 `src/` 的程式碼（註解除外）沒有任何中日韓文字。

用法有兩種：

- 函式直接回傳代碼：`stageName(s)`、`blockedBy(r, stages, target)`，還有 `parseFlow(raw)` 回傳的 `{ error }`。
- 函式要產生存起來或顯示的字串時，宿主傳入 `say: (m: FlowMessage) => string`：
  - `pointTo(r, stages, say)` 和 `completeStage(…, at, say, note?)`：需求上記錄的關卡名稱；
  - `toEngineRequirement(r, projectFlow, say)`：`statusLabel`；
  - `attention(reqs, daysLeft, say)`：`detail`。

時間也一樣由宿主決定：`overdueExperiment(r, daysLeft)` 和 `attention` 拿的是宿主算好的天數，型別是 `DaysLeft = (date) => number`，表示到那天結束還有幾天，過了就是負的。哪個時區、一天在哪裡結束，由宿主決定，核心不碰時鐘，也不碰時區。pi-atrium 照舊用本地時間的 23:59:59 計算（`extensions/lib/board-store.ts` 的 `daysUntil`）。

代碼清單：`FLOW_MESSAGE_CODES` 會列出全部代碼。`FlowMessage` 新增代碼卻漏列時，型別檢查會失敗。

| 代碼 | 值 | 用在 |
|---|---|---|
| `stage.label` | `label` | 關卡名稱：關卡自己寫的 label |
| `stage.pr`、`stage.verify`、`stage.wait`、`stage.hook` | `name`、`env`、`pr`、`run` | 關卡名稱：依類型 |
| `stage.type` | `type` | 關卡名稱：approve、implement、gate 用類型的名稱 |
| `flow.preset` | `preset` | parseFlow：flow 寫成預設名稱（還沒支援） |
| `flow.empty` | — | parseFlow：不是陣列，或陣列是空的 |
| `flow.not_object` | `at` | parseFlow：第 `at` 個關卡（從 1 開始）不是物件 |
| `flow.bad_type` | `at`、`type`、`allowed` | parseFlow：不支援的 type |
| `flow.unknown_fields` | `at`、`type`、`fields`、`allowed` | parseFlow：不認得的欄位 |
| `flow.pr_base` | `at` | parseFlow：pr 沒有 base |
| `flow.env_repeated` | `at`、`name` | parseFlow：環境名稱重複 |
| `flow.not_positive` | `at`、`field` | parseFlow：maxLines、maxFiles、timeoutSec 不是正整數 |
| `flow.verify_env` | `at` | parseFlow：verify 的 env 不是前面的 pr 關卡 |
| `flow.wait_for`、`flow.wait_pr` | `at` | parseFlow：wait 的 for 不是 merged，或 pr 不是前面的 pr 關卡 |
| `flow.hook_run` | `at` | parseFlow：hook 沒有 run |
| `flow.bad_id`、`flow.id_repeated` | `at`、`id` | parseFlow：id 格式不對，或重複 |
| `blocked.verify` | `env` | blockedBy：前面有環境還沒驗證 |
| `blocked.approve` | `stage`（關卡名稱的代碼） | blockedBy：前面有關卡還沒核准 |
| `blocked.pr` | `name` | blockedBy：前面的 PR 還沒開 |
| `blocked.stage` | `stage`、`id` | blockedBy：前面有其他關卡還沒完成 |
| `status` | `status` | 需求狀態的名稱（engine 的 `statusLabel`） |
| `attention.verify` | `prs: { env, url }[]` | attention `verify` 的 detail |
| `attention.overdue` | `days`、`metric` | attention `overdue_experiment` 的 detail |

## atrium 怎麼使用（vendor）

1. 把 `packages/provenflow/src/` 整個複製到 atrium 的 `src/vendor/provenflow/`。
2. 加一個 `VERSION` 檔，寫上來源的 commit。
3. 從 `src/vendor/provenflow/index.ts` import，用一般的 node 直接執行，不需要 build、flag 或 node_modules。
4. 要測試自己的 store 時，也可以把 `testkit/` 一起複製。它只依賴 `node:test`、`node:assert` 和 `src/` 的型別。

`test/vendor.test.ts` 會模擬這個流程：把 `src/` 複製到沒有 node_modules 的暫存資料夾，分別在有 `type: module` 的 package.json 和完全沒有 package.json 兩種情況下，直接 import 並跑一次 step 和 commit。

注意：Node 不會對 `node_modules` 裡的 `.ts` 做型別剝除（`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`），所以要用複製的方式，不能當成 npm 套件安裝。

## 開發

```sh
node --test "packages/provenflow/test/*.test.ts"   # 已包含在 npm test
npm run typecheck                                   # 已涵蓋 src（不含 node 型別）和 testkit/test
```
