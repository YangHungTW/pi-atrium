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

已實作：確認（ask）的開、答、撤回，以及宿主依政策自動核准；effect 結果的回報，連同宿主帶的 data 一起記進 state；計畫的 land 結果（`landed` 欄位）；等你處理的事（attention）；等待數量（awaiting）；需求流程（`src/flow/`，見〈需求流程〉）。計畫（Plan，DAG）的其他規則（送出、核准、排程、gate）之後再搬進來（S5）。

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
- Plan：`proposed`、`running`、`gating`、`done`、`blocked`、`rejected`、`cancelled`。**「已 land」不是狀態**，是 Plan 的 `landed` 欄位：land 成功或被拒之後，status 都仍然是 `done`（跟 atrium 的 `Plan.landed` 一樣）。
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
| `ask.open` | host | 開一個確認。`kind` 是 `CONFIRM_KINDS` 之一（見〈確認種類〉）；另外帶 `title`、`detail?`、`choices[{id, label, risk?, default?}]`、`allowNote?`、`subject?`、`autoPolicies?`、`deadlineMs?`。沒有 `detail` 時，確認和 `confirm.asked` 都不帶這個欄位；送空字串則照舊記成 `""` |
| `ask.answer` | **只有 person** | 帶 `{ id, choice }`。free_text 改帶 `{ id, note }`，`allowNote` 的確認也可以附 `note` |
| `ask.autoAnswer` | **只有 host** | 宿主依政策自己核准：帶 `{ id, choice, policy }`。只有確認在開啟時的 `autoPolicies` 列了這個 `policy` 才接受，否則回 `policy_not_allowed`。free_text 的確認不能自動回答 |
| `ask.withdraw` | host | `reason` 只能是 `superseded`、`expired`、`cancelled` |
| `effect.report` | host | 帶 `{ effectId, outcome: ok \| failed \| cancelled \| guard_denied, data?, reason? }`。`data` 要是物件，否則回 `bad_payload`；回報的內容會記進 `state.results`（見〈Effect〉） |
| `attention.dismiss` | person | 清掉一筆通知（例如 guard_denied）。確認本身不能清，只能回答 |

規則：
- **被拒的 command 什麼都不改**：不認得的 type、寄件者不對、格式錯、違反規則，都回 `{ ok: false, code, detail? }`，沒有事件也沒有 effect。`code` 只是代碼，給人看的文字由各宿主自己決定。
- **同一個 `cmdId` 再送一次是 noop**：回 `{ ok: true, noop: true }`。核心記得最近 500 個 cmdId；被拒的 command 不會占用它的 cmdId。
- **確認的 id 在同一個 state 裡只用一次**：id 由宿主的 `env.newId("ask")` 產生。開著的確認，或已回答、已撤回的確認（記在 `state.closedAsks`）用過的 id 再拿來開新確認，會被拒（`id_taken`，`detail` 帶 `id`、`effectId`）。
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
- `plan.landed{ plan, effectId }`：宿主回報 `git.land` 成功；計畫的 status 不變
- `plan.status`
- `item.status`
- `finding{ severity: info | warning | error, what, … }`

各事件的細節：
- `confirm.asked`：帶 `id`、`effectId`、`kind`、`title`、`detail?`、`choices`、`allowNote`、`subject?`、`autoPolicies?`。`ask.open` 沒帶 `detail` 時，事件也沒有這個欄位，呼叫端看得出「沒有 detail」。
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
- **回報的內容記進 state**：每次被接受的 `effect.report`，都在 `state.results` 加一筆 `EffectResult{ effectId, kind, outcome, at, by, data?, reason?, plan?, subject? }`，`data` 是複本，跟宿主說的一樣。只留最近 `RESULTS_LIMIT`（200）筆，舊的在前。這樣宿主才知道的結果（land 被拒時擋住的檔案和 checkout 有沒有變、proof 的 exit、合併進去的 commit）也是 state 的一部分，projector 可以像其他變化一樣，用 `project(before, after)` 產生列（跟 atrium 的做法一致）。
- **`git.land` 的結果記在計畫上**（計畫要在 `state.plans` 裡）：
  - 不管成功或失敗，都記成計畫的 `lastLand`；
  - `ok`：計畫多了 `landed{ at, by, effectId, commits }`（`commits` 取自 `data.commits` 裡的字串值），並送出 `plan.landed`；
  - `failed`、`guard_denied`、`cancelled`：沒有 `landed`；
  - 兩種情況計畫的 status 都不變，done 的計畫仍是 done。
  - 宿主回報 land 被拒時，`data` 寫 `{ result: "refused", files, checkoutUnchanged }`，跟 atrium i 情境的那一列一樣。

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
- 目前有 5 個情境：`confirm-answered`、`confirm-auto-approved`、`confirm-withdrawn`、`effect-data`、`guard-denied`。`effect-data`：回報的 data 記進 `state.results`，land 被拒和 land 成功之後計畫都仍是 done，成功時多了 `landed`。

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
- atrium 的 `project(before, after)`，產生 `plan`、`item`、`verify`、`land`、`pr.*` 這些列。`testkit/atrium.ts` 的 `projectAtrium` 是它目前能做的部分：`plan`、`landed`，以及從 `state.results` 產生的 `land`。`item`、`verify`、`gate`、`pr.*` 等 S5 有了對應的規則再加。
- i 的 `{"on":"land","result":"refused",…}` 由宿主的守門決定，用 `report` 回報 `git.land` 失敗（`data: { result: "refused", files, checkoutUnchanged }`），再由 projector 從核心記下的結果產生。`test/atrium.test.ts` 已經這樣跑 i 和 a 的 land 那一組：從一個 done 的計畫和等著的 `git.land` 開始，宿主回報後，`projectAtrium` 算出的列必須正好是 fixture 的那幾列（i：`land` refused；a：`landed` false → true），計畫仍是 done。`plan.land` 本身（使用者的 `do`）還要等 S5。

## 確認種類（`CONFIRM_KINDS`）

`ask.open` 的 `kind`。宿主用它決定怎麼顯示，atrium 也靠它把 pi-atrium 的確認畫成卡片。對照的是 pi-atrium main（`a75b4d2`）的 12 處 `ctx.ui.confirm`，以及 atrium 的卡片。S3 之後表裡的 7 處都經過 `extensions/lib/ask-bridge.ts` 的 `confirmVia`。

| kind | 用途 | atrium | pi-atrium 的確認處 |
|---|---|---|---|
| `approve_plan` | 核准計畫（可以順便改 gate） | 核准計畫卡 | — |
| `approve_gate_cmds` | 核准要執行的 gate 或檢查指令（第一次跑，或內容變了） | 核准計畫卡上改 gate | `extensions/lib/gate-core.ts` `approved()`：專案閘門指令和需求的檢查 |
| `accept` | 收下：使用者確認成果可以收下 | atrium 的收下（accept） | —（S4b 的引擎寫入介面會用到） |
| `merge` | 合併 PR | 合併 PR 卡 | —（pi-atrium 不 merge，使用者在平台上 merge） |
| `kill` | 殺掉需求或實驗 | 引擎協定的 `decide kill` | `extensions/board.ts` `req_kill` |
| `open_pr` | push 並開某個環境的 PR | 合併計畫卡的 open pr | `extensions/board.ts` `open_pr` |
| `verify_env` | 使用者說某個環境驗證過了，下一個環境的 PR 才解鎖 | 引擎協定的 `decide verify` | `extensions/board.ts` `req_verify` |
| `approve_stage` | 核准流程裡的 `approve` 關卡（例如計畫） | 引擎協定的 `decide approve` | `extensions/board.ts` `stage_approve` |
| `approve_flow` | 核准專案自己寫的 flow（第一次使用，或內容變了） | — | `extensions/lib/flow.ts` `approveFlow()` |
| `run_hook` | 執行流程裡有風險的 hook 指令 | — | `extensions/board.ts` `stage_done` 的 hook 關卡 |
| `permission` | agent 這一次的工具呼叫要不要放行（危險的指令、機密檔、專案外的寫入、免確認清單） | —（之後可以畫成卡片） | `extensions/permission-gate.ts` 的每個確認視窗（`extensions/lib/permission-ask.ts`） |
| `choice` | 一般的選擇 | ask_user（有選項時） | — |
| `free_text` | 自由回答，沒有選項 | ask_user | — |

pi-atrium 走核心的是這 7 處（S3 已完成）：board.ts 的 `open_pr`、`req_verify`、`req_kill`、`stage_done` 的 hook、`stage_approve`，`lib/flow.ts` 的 `approveFlow()`，`lib/gate-core.ts` 的 `approved()`。每一處都先 `ask.open`（帶 `kind`、`subject`；有政策的帶 `autoPolicies`：`open_pr` 是 `auto-staging-pr`，`approve_stage` 和 `verify_env` 是 `single-confirm`，`approve_gate_cmds` 是 `gate-cmds-with-plan`）。政策成立時由宿主送 `ask.autoAnswer`，否則跳 pi 的視窗，再用 `ask.answer` 記下使用者的回答。政策的回答要核心接受、而且寫進 store 才算數；store 寫不進去或核心拒絕時，改成問使用者。

`permission` 是後來加的：權限確認的視窗只在發問的 agent 自己的終端，使用者要等別人轉告才知道有人在等（實際卡過 42 和 88 分鐘），所以現在每個有視窗的權限確認也先 `ask.open`（`kind: "permission"`，title 帶 agent 和終端，detail 帶規則、位置和完整的指令或路徑），回答後 `ask.answer`。只有跳視窗的才記，直接放行或直接擋下的不進事件流。

**留在 pi-atrium、不走核心的 4 處**（S3 照這樣做了）：它們是 pi 本身的權限和管理確認，不是流程裡的決定，沒有需求或計畫可以掛，所以仍然直接用 `ctx.ui.confirm`。

| 確認處 | 理由 |
|---|---|
| `extensions/admin.ts` `approve()`：管理員的每個寫入和指令 | 守的是管理員這一次的工具呼叫，不是流程的決定；管理員的視窗就在使用者面前，回答完就結束。 |
| `extensions/lib/providers.ts` `approvePlugin()`：自訂 PR 外掛第一次執行或內容變了 | 核准的是「要不要信任這個檔案（依 sha256）、讓它用使用者的憑證執行」，是宿主自己的信任設定，跟需求走到哪一步無關；atrium 沒有 PR 外掛（直接用 `gh`）。所以不另外加 `approve_plugin`。之後如果要讓 atrium 顯示，用 `choice` 就夠。 |
| `extensions/memory.ts` `memory_propose`：寫進專案記憶 | pi-atrium 自己的記憶功能，不改變需求或計畫的狀態；atrium 的 `remember` 不需要確認。 |
| `extensions/tasks.ts` `task_start`（kind=admin）：交給管理員 | 沒有專案的任務，不在需求流程裡；之後管理員的每個動作還會經過 `admin.ts` 的確認。 |

## 需求流程（`src/flow/`）：核心只回傳代碼

`src/flow/` 放的是從 pi-atrium 搬進來的需求流程規則，從套件入口以 `flow` 匯出：關卡、board 寫入代表的事件、等你處理的事、engine 的顯示格式。

**核心只回傳代碼，不放給人看的文字。** 需要給人看的地方，核心會回傳 `{ code, …值 }`（型別 `FlowMessage`，見 `src/flow/messages.ts`），由宿主決定怎麼寫成文字。pi-atrium 的寫法在 `extensions/lib/flow-text.ts`，內容跟搬家前一字不差。`test/flow-rules.test.ts` 會確認 `src/` 的程式碼（註解除外）沒有任何中日韓文字。

用法有兩種：

- 函式直接回傳代碼：`stageName(s)`、`blockedBy(r, stages, target)`，還有 `parseFlow(raw)` 回傳的 `{ error }`。
- 函式要產生存起來或顯示的字串時，宿主傳入 `say: (m: FlowMessage) => string`：
  - `pointTo(r, stages, say)` 和 `completeStage(…, at, say, note?)`：需求上記錄的關卡名稱；
  - `realignFlow(r, stages, say, settledPrs?)`：專案的流程在需求建立之後改了，把需求移到新流程（先用 `flowDrift(r, stages)` 判斷有沒有不同：關卡的 id 和類型依序相同就是同一個流程）。已完成的關卡只有在新流程有相同 id、相同類型時保留（舊類型不明時，只保留不是使用者的關卡），所以新流程的 `approve`、`verify` 不會因為搬移而算完成；再用 `pointTo` 指到第一個還沒完成的關卡。新流程沒有 PR 的環境，如果還有 PR（宿主沒有放進 `settledPrs`，也就是還沒 merge 或關掉）或已經記錄驗證，回傳 `{ refused: [{ code: "realign.open_pr" | "realign.verified", env, … }] }`，需求不變。已經在這個流程上時回傳 `changed: false`，什麼都不動。歷程、通知、要不要先問使用者，都由宿主決定。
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

## 確認的雜湊：`askDigest`

`askDigest(ask)` 算出一個確認「給使用者看了什麼」的 sha256，兩個宿主算出來的一樣，可以用來確認一個回答對應的是這一版的確認，而不是標題、說明或選項後來改過的。`askCanonical(ask)` 是它雜湊前的字串。

- 只看 `{ title, detail?, choices: [{ id, label, risk?, default? }] }`：Ask 的其他欄位（`id`、`kind`、`subject`…）不算進去。
- 沒有值的欄位直接省略，不寫 null；`detail` 是空字串、`default` 不是 `true` 時也省略。
- `choices` 保持原順序；字串不做 Unicode 正規化（組合字的 é 和單一字元的 é 雜湊不同）。
- 依 RFC 8785（JCS）產生 canonical JSON：鍵依 UTF-16 code unit 排序、token 之間沒有空白、字串的跳脫跟 `JSON.stringify` 一樣。再對 UTF-8 bytes 取 sha256，輸出小寫 hex。
- sha256 用核心自己的 `sha256Hex`（`src/flow/text.ts`，純 TS、不用 `node:crypto`），所以核心仍然零相依、可以原樣複製。

共用的測試向量在 `test/fixtures/ask-digest.json`（13 筆，每筆有 `input`、`canonical`、`sha256`），涵蓋中文、emoji、引號、反斜線、換行和控制字元、沒有 detail、空的 detail、帶 `risk` 和 `default`、非 ASCII 的選項 id、正規化前後的 é、沒有選項、選項順序。這些向量是用 Python 的 `json` 和 `hashlib` 另外算的，`test/ask-digest.test.ts` 會比對核心的結果，再用 `node:crypto` 和 `JSON.parse` 各自驗證一次。atrium 可以把這個檔案複製過去，用同一組向量測自己的實作。

## atrium 怎麼使用（vendor）

1. 把 `packages/provenflow/src/` 整個複製到 atrium 的 `src/vendor/provenflow/`。
2. 加一個 `VERSION` 檔，寫上來源的 commit。
3. 從 `src/vendor/provenflow/index.ts` import，用一般的 node 直接執行，不需要 build、flag 或 node_modules。
4. 要測試自己的 store 時，也可以把 `testkit/` 一起複製。它只依賴 `node:test`、`node:assert` 和 `src/` 的型別。

`test/vendor.test.ts` 會模擬這個流程：把 `src/` 複製到沒有 node_modules 的暫存資料夾，分別在有 `type: module` 的 package.json 和完全沒有 package.json 兩種情況下，直接 import 並跑一次 step 和 commit。

注意：Node 不會對 `node_modules` 裡的 `.ts` 做型別剝除（`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`），所以要用複製的方式，不能當成 npm 套件安裝。

## 對 atrium 的變更紀錄

共用的型別和 export 有變更時記在這裡，atrium 更新 vendor 時照這份調整。新的在前。

### pi-atrium 0.8：拿掉引擎的寫入介面和引擎模式

- atrium 專案沒有用 pi-atrium 當引擎，兩邊各走各的。下面 s4、s2、h2、S4b 的寫入介面（`engine pair`、`answer`、`decide`、`dispatch`）、引擎模式（`PI_ATRIUM_ENGINE=1`）、沙箱和 `engine-decisions/` 都從 pi-atrium 拿掉了；以下是當時的紀錄。
- `pi-atrium` 只剩唯讀的 `engine info`、`status`、`board`、`req get`、`events`；寫入的子指令回 `unsupported`。
- 「你本人」的回答只認 pi 確認視窗的來源（ledger 的 `ask-dialog`）；`flow/` 裡的回答不會被讀回來當成決定。

### 沙箱 s4：回答的來源記在 `<DATA>/engine-decisions/`

- 核心的型別、export 和 `step` 的行為都沒有變，atrium 更新 vendor 時不用調整。`docs/engine.schema.json` 和 `answer`、`decide` 的輸出也沒有變。
- pi-atrium 的 `answer`、`decide` 先把回答的來源寫進 `<PI_ATRIUM_DATA>/engine-decisions/decisions.jsonl`（一行一筆：`ts`、`source: "atrium"`、`askId`、`choice`、`fingerprint`、`note`），讀回確認之後才寫 `flow/`。資料夾 0700、檔案 0600，跟 token 雜湊檔一樣檢查；狀態不對時回 `io`（1），不回答。ledger 照樣記 `engine-decision`，但只是紀錄。
- 引擎模式下等著的 pi 工具和 `status` 的〈來源不明的回答〉只認 `engine-decisions/`。ledger 的 `engine-decision` 不再算來源；這一版之前用 `answer`、`decide` 回答的，現在在 `status` 列成 `blocked`。等著的 pi 工具也不再接受 `flow/` 裡別人寫的政策代答（`ask.autoAnswer`），除非它自己這次認定那個政策成立。
- 引擎模式的沙箱裡 `engine-decisions/` 只能讀，所以沙箱裡的 agent 偽造得了 `flow/` 和 ledger，偽造不了來源。
- atrium 要做的：用 `pi-atrium answer`、`decide` 回答（在沙箱外執行），不要自己寫 `flow/`。不用讀 `engine-decisions/`。
- 細節見 pi-atrium 的 `docs/engine-protocol.md`〈answer〉的〈回答的來源〉。

### 沙箱 s2：引擎模式的 pi 在 `sandbox-exec` 裡執行

- 核心的型別、export 和 `step` 的行為都沒有變，atrium 更新 vendor 時不用調整。`test/flow-boundary.test.ts` 只改了子行程的環境（多傳 `TMPDIR`），讓它在沙箱裡也能跑。
- pi-atrium 的啟動腳本在 `PI_ATRIUM_ENGINE=1` 時用 macOS 的沙箱執行 pi；套不上時不啟動，exit 10，stdout 是 `{"protocol":1,"error":{"kind":"sandbox_unavailable",…}}`。`docs/engine.schema.json` 的錯誤 `kind` 多了 `sandbox_unavailable`。
- atrium 要做的：用 `bin/` 的腳本啟動 pi；hub 不在 4800 時設 `PI_ATRIUM_SANDBOX_HUB_PORTS`；把 hub 的資料夾放進 `PI_ATRIUM_SANDBOX_DENY_READ`；收到 exit 10 時告訴使用者原因，不要改用非引擎模式啟動。
- 還沒做：domain 白名單、herdr 的 proxy、開 worktree 和推送移到沙箱外、回答的來源改由沙箱外寫。在那之前仍然不要在真的 office 執行 `engine pair` 和寫入子指令。
- 細節見 pi-atrium 的 `docs/engine-protocol.md`〈引擎模式的沙箱〉。

### hook 方案 h2：`engine info` 回報配對 token 雜湊檔的指紋

- 核心的型別、export 和 `step` 的行為都沒有變，atrium 更新 vendor 時不用調整。
- pi-atrium 的 `engine info`（`engineInfoOutput`）多兩個必填欄位：
  - `fingerprint`：`token.sha256` 內容的前 8 個 hex 字元，等於 `sha256(token)` 的前 8 碼。token 是 64 個小寫 hex 字元，當成 UTF-8 文字算 sha256，跟 `engine pair` 輸出的 `fingerprint` 相同。沒有配對時是 `null`。
  - `fingerprintProblem`：`null`，或沒有回報指紋的原因（`file_symlink`、`file_nlink`、`file_mode`、`file_owner`、`dir_symlink`、`dir_mode`、`file_malformed`、`unreadable`…）。狀態不對時 `fingerprint` 一律是 `null`，不會回報看起來正常的指紋。
- atrium 要做的：每次呼叫引擎前先跑 `engine info`，用記憶體裡的 token 算指紋來比對。對不上、`null`（已經配對過的 office），或 `fingerprintProblem` 不是 `null` 時，停止這個 office 並警示使用者。
- 這是偵測，不是保證：agent 連 pi-atrium 的程式一起改，就能回報假的指紋；換掉雜湊檔之後、下一次比對之前也看不到。pi-atrium 的引擎模式現在在沙箱裡執行，agent 改不到雜湊檔和專案外的程式，比對留著當沙箱失效時的警報（見下一則）。
- 細節見 pi-atrium 的 `docs/engine-protocol.md`〈engine info〉〈指紋比對〉。

### S4b 第一批：先 land 寫入介面，R1 和推送的保證要等沙箱

- 核心的型別、export 和 `step` 的行為都沒有變，atrium 更新 vendor 時不用調整。
- **atrium 先不要執行 `pi-atrium engine pair`，也不要在真的 office 啟用 `answer`、`decide`、`dispatch`**：引擎模式下 token 雜湊檔和推送都**沒有保證**；以下只是已實測過的類型舉例，**不是完整清單**；保證要等沙箱計畫。同一個 OS 使用者的 agent 目前仍然可以用 bash 換掉 token 雜湊檔（例如相對路徑加萬用字元、`ENGINE-AUTH` 大小寫變體、反斜線或空引號拆開名稱、`cp -R`／`rsync`／`tar` 改完蓋回、`mv` 上層資料夾），也可以拆掉引擎模式推送的第二層（例如 `$g send-pack`；`env -i`；改 config 替遠端加 `pushurl`：`git remote set-url --push`、`~/.gitconfig`、`.git/config`，或改複本的 config 再用 `GIT_DIR` 指過去；用 `-c` 或 `--config-env` 帶入會改推送目標的設定，例如 `include.path` 指向含 `pushurl` 的檔案；換掉 git 的 ssh 傳輸：`GIT_SSH`、`GIT_SSH_COMMAND`、`core.sshCommand`）。這些只是舉例，不是完整清單。bash 的規則只擋字面寫法，`pi-atrium --protocol 1 answer`、`PI-ATRIUM answer` 這類叫法也放行。這兩項的保證要等沙箱計畫（`sandbox-exec`）完成。唯讀子指令（`engine info`、`status`、`board`、`req get`、`events`）可以照常用。
- 曾經加上的「照類別擋」的 bash 規則（S4b f1 的 `engine-data-reach`、`engine-data-link`，f2 的 `engine-env`、`engine-git-target`、`engine-git-config-file`、`engine-git-dir`）擋不住，又會多擋日常指令，這一批沒有收進來。工具（read、write、edit、grep、find、ls）跟著 symlink、不分大小寫比對的部分有收進來。
- `token.sha256` 或 `engine-auth/` 被換成 symlink、多一個 hardlink、權限不對、擁有者不對時，寫入子指令和 `engine pair` 一律回 `unauthorized`（7），ledger 的 `engine-auth` 多一個 `reason`。這只抓得到留下痕跡的替換，沒有保證：例如原地覆寫、`mv` 新檔蓋過、`chmod` 時序、hardlink 寫完再刪、`PI_ATRIUM_DATA` 換成 symlink 都抓不到（不是完整清單；保證要等沙箱計畫）。
- 細節見 pi-atrium 的 `docs/engine-protocol.md`〈R1（安全機制）〉〈沒有沙箱時擋不住的兩項〉。

### S4b b2–b7：引擎的寫入介面（`engine pair`、`answer`、`decide`、`dispatch`）

- 核心的型別、export 和 `step` 的行為都沒有變，atrium 更新 vendor 時不用調整。b1 之後 `packages/provenflow/src` 沒有改動。
- pi-atrium 的殼這樣用核心，atrium 讀 `flow/` 時會看到：
  - `pi-atrium answer`、`decide` 只送 `ask.answer`（`by: person`），不送 `ask.autoAnswer`。送之前先用 `step` 試算一次，不寫入；核心拒絕時，把核心的代碼原樣放在錯誤的 `reason`（`refused`）。
  - `decide kill` 沒有開著的 kill 確認時，用 `ask.open`（`host`）開一筆，`autoPolicies` 是空的，只有使用者能回答。
  - 等著的工具被中斷，或 pi 啟動時發現沒有人在等的確認，用 `ask.withdraw`（`host`）撤成 `cancelled`；內容不同的同一件事撤成 `superseded`。
  - 「使用者本人」的回答要有來源才放行：pi 自己的確認視窗（ledger 的 `ask-dialog`），或通過 token 驗證的引擎指令（ledger 的 `engine-decision`）。這是殼的規則，核心不檢查。
- `dispatch` 不經過核心：它只建立看板上的需求和啟動負責人，不開確認。
- 細節見 pi-atrium 的 `docs/engine-protocol.md`〈answer〉〈decide〉〈dispatch〉〈R1（安全機制）〉。

### S4b b1：`accept`、確認 id 只用一次、`detail` 選填、`askDigest`

- `CONFIRM_KINDS`、`ConfirmKind`：新增 `accept`（收下），放在核准類（`approve_gate_cmds` 之後）。原有的不變。
- 確認的 id 在同一個 state 裡只用一次：`FlowState` 新增**選填**欄位 `closedAsks?: string[]`，記下已回答或已撤回的確認 id。`ask.open` 拿到開著的、或列在這裡的 id 時回 `id_taken`。之前存下來的 state 沒有這個欄位，當成空的，不用補；`initialState()` 不變。
- `detail` 改成選填：`AskOpenPayload.detail?`、`Ask.detail?`、`confirm.asked` 的 `detail?`。沒帶時，確認和事件都不帶這個欄位；帶空字串的照舊記成 `""`，所以既有的 fixture 和事件不變。讀 `ask.detail` 的地方要處理 `undefined`。
- 新 export：`askCanonical`、`askDigest`、`DigestAsk`（見〈確認的雜湊〉）；共用測試向量 `test/fixtures/ask-digest.json`。

### S3：pi-atrium 的 7 處確認改走核心

- 型別、export 和行為都沒有變，atrium 不用調整。pi-atrium 只用了已有的 `ask.open`（`autoPolicies`）、`ask.answer`、`ask.autoAnswer`（見〈確認種類〉）。
- `src/flow/stages.ts` 開頭註解的 flow 範例，`"label": "計畫"` 改成 `"label": "Plan"`：`src/` 連註解也不留中文，`grep -rnP '[\x{4e00}-\x{9fff}]' src` 沒有輸出。

### S5a：land 結果記進核心、「已 land」改成另外的欄位、補齊確認種類

- `PLAN_STATUSES`、`PlanStatus`：**拿掉 `landed`**。「已 land」改成 `Plan.landed`，land 之後 status 仍是 `done`（跟 atrium 的 `Plan.status` 和 `Plan.landed` 一致）。
- 新增型別：
  - `Plan{ id, status, landed?, lastLand? }`：目前只有 land 會動到它，其他欄位等 S5；
  - `Landed{ at, by, effectId, commits }`；
  - `EffectResult{ effectId, kind, outcome, at, by, data?, reason?, plan?, subject? }`。
- `FlowState` 新增兩個必填欄位：`plans`（以 id 為 key）、`results`（最近的回報）。`initialState()` 給 `{}` 和 `[]`；`version` 仍是 1，之前存下來的 state 要補上這兩個欄位。
- 新 export：`RESULTS_LIMIT`（200）。
- `effect.report`：
  - `data` 不是物件時回 `bad_payload`（`problem: "data must be an object"`），之前會照收；
  - 每次被接受的回報都記進 `state.results`；
  - `git.land` 的結果記在計畫的 `lastLand`，`ok` 時設 `landed`。
- `FlowEvent` 新增 `plan.landed{ plan, effectId }`。
- `CONFIRM_KINDS`、`ConfirmKind`：新增 `open_pr`、`verify_env`、`approve_stage`、`approve_flow`、`run_hook`（見〈確認種類〉）。原有的不變。
- testkit：`testkit/atrium.ts` 新增 `projectAtrium(before, after)`。
- golden：新增 `golden/effect-data.json`。

### 去中文化（pi-atrium `58434d8`）：`src/flow/` 只回傳代碼

`src/flow/` 從套件入口以 `flow` 匯出，所以以下都是 `flow.` 底下的名稱：

- 拿掉：`STATUS_LABEL`（requirement.ts）、`renderFlow`（stages.ts，搬到 pi-atrium 的殼）、`daysUntil`（board.ts）。
- 新增（`messages.ts`）：`FlowMessage`、`FlowMessageCode`、`StageNameMessage`、`FlowErrorMessage`、`BlockedMessage`、`Say`、`FLOW_MESSAGE_CODES`；board.ts 新增 `DaysLeft`。
- 回傳值改成代碼：
  - `stageName(s)`：`string` → `StageNameMessage`；
  - `parseFlow(raw)` 的 `{ error }`：`string` → `FlowErrorMessage`；
  - `blockedBy(r, stages, target)`：`string | undefined` → `BlockedMessage | undefined`。
- 多了 `say` 參數，或時間改由宿主給：
  - `pointTo(r, stages, say)`；
  - `completeStage(r, stages, s, by, at, say, note?)`；
  - `toEngineRequirement(r, projectFlow, say)`；
  - `attention(reqs, daysLeft, say)`：原本是 `(reqs, now)`；
  - `overdueExperiment(r, daysLeft)`：原本是 `(r, now)`。

## 開發

```sh
node --test "packages/provenflow/test/*.test.ts"   # 已包含在 npm test
npm run typecheck                                   # 已涵蓋 src（不含 node 型別）和 testkit/test
```
