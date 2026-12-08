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

已實作：確認（ask）的開、答、撤回；effect 結果的回報；等你處理的事（attention）；等待數量（awaiting）。需求（Flow）和計畫（Plan，DAG）的規則之後再搬進來，型別已經先定好。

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

形狀是 `{ type, at, by, cmdId, payload }`。`by` 有三種：`{ kind: "person" }`、`{ kind: "agent", role, name }`、`{ kind: "host", name }`。

| type | 誰能送 | 說明 |
|---|---|---|
| `ask.open` | host | 開一個確認。`kind` 可以是 approve_plan、approve_gate_cmds、merge、kill、choice、free_text；另外帶 `title`、`detail`、`choices[{id, label, risk?, default?}]`、`allowNote?`、`subject?`、`deadlineMs?` |
| `ask.answer` | **只有 person** | 帶 `{ id, choice }`。free_text 改帶 `{ id, note }`，`allowNote` 的確認也可以附 `note` |
| `ask.withdraw` | host | `reason` 只能是 `superseded`、`expired`、`cancelled` |
| `effect.report` | host | 帶 `{ effectId, outcome: ok \| failed \| cancelled \| guard_denied, data?, reason? }` |
| `attention.dismiss` | person | 清掉一筆通知（例如 guard_denied）。確認本身不能清，只能回答 |

規則：
- **被拒的 command 什麼都不改**：不認得的 type、寄件者不對、格式錯、違反規則，都回 `{ ok: false, code, detail? }`，沒有事件也沒有 effect。`code` 只是代碼，給人看的文字由各宿主自己決定。
- **同一個 `cmdId` 再送一次是 noop**：回 `{ ok: true, noop: true }`。核心記得最近 500 個 cmdId；被拒的 command 不會占用它的 cmdId。
- **人的決定只接受 `by.kind` 為 person**。agent 或 host 代答都會被拒（`not_allowed`）。宿主要負責證明一個 command 真的來自使用者本人。
- **沒有 UI 時，確認一直等**：核心不會讓確認自己過期或自動拒絕；等待中的確認會算進 awaiting。宿主可以依照 effect 的 `deadlineMs` 自己決定撤回，這時理由是 `expired`。
- **`guard_denied` 會變成一筆 attention**：宿主的守門（權限閘或使用者）拒絕執行某個 effect 時，核心不會自動重試，而是新增一筆 `guard_denied` 等使用者處理。

## Event

pi-atrium 協定 1 既有的事件（`docs/engine-protocol.md`），名稱和欄位都不變：

`req.created`、`req.status`、`req.stage`、`pr.opened`、`pr.verified`、`awaiting.changed`。

已和 atrium 定案、尚未在 pi-atrium 實作的事件（`docs/engine-protocol.md` 還沒有，實作時才加進去）：

`attention`、`confirm.asked`、`confirm.withdrawn`、`pr.prepared`、`merge.requested`、`close.requested`、`usage`。

新增的事件（屬於相容的新增）：
- `confirm.answered{ id, choice, by, note? }`
- `dispatch.requested{ effectId, item, role, project, brief, readOnly }`：不帶路徑
- `land.requested`
- `plan.status`
- `item.status`
- `finding{ severity: info | warning | error, what, … }`

各事件的細節：
- `confirm.asked`：帶 `id`、`effectId`、`kind`、`title`、`detail`、`choices`、`allowNote`、`subject?`。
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

情境放在 `golden/*.json`，runner 在 `testkit/golden.ts` 的 `runGolden(scenario, { step, initialState, makeStore, project? })`。

```jsonc
{
  "format": 1, "name": "…", "description": "…",
  "given": { "config": { "maxAwaiting": null }, "state": { /* 蓋在 initialState 上的欄位 */ } },
  "steps": [
    { "at": "2026-12-08T09:00:00.000Z",
      "cmd": { "type": "ask.open", "cmdId": "c1", "by": { "kind": "host", "name": "x" }, "payload": { } },
      "reply":   { "ok": true },  // 部分比對；沒寫就是 { "ok": true }
      "events":  [ ],             // 完全相同、順序相同，帶 seq、不寫 ts（ts 一律要等於 at）；沒寫就是 []
      "effects": [ ],             // 完全相同、順序相同；沒寫就是 []
      "changes": [ ] }            // 選用：由宿主的 projector 從前後 state 算出的變化，不分順序
  ],
  "final": { "state": { }, "lastSeq": 6 }  // state 部分比對
}
```

- id 由 runner 產生：`<prefix>-<n>`，每個 prefix 各自從 1 開始數，所以每次跑的結果都一樣。
- 測試會逐一改動每個預期的事件、effect、reply 和 final，確認 runner 一定會失敗。
- 目前有 3 個情境：`confirm-answered`、`confirm-withdrawn`、`guard-denied`。

**對照 atrium 的 fixture**（atrium `docs/flow-golden.md`、`test/fixtures/flow-golden/`）：
- atrium 每個 `do` 對應一個 step 的 `cmd`。
- 兩個 `do` 之間的 `on` 列放進那一步的 `changes`，由 atrium 提供的 `project(before, after)` 產生同樣的欄位，不分順序比對。這和 atrium 文件說的「以兩個 do 之間的變化集合比對」一致。
- verify 和 gate 的 exit code、合併衝突、GitHub 的回覆這些原本由宿主執行的結果，寫成 `effect.report` 的 step 餵回核心。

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
