---
name: node-conventions
description: 在 Node.js / TypeScript 專案寫或 review 程式時使用：套件管理器與 lockfile、async 錯誤處理、型別、輸入驗證與注入、設定與機密、測試（jest / vitest / node:test）與 lint 的慣例。
---

# Node / TypeScript 慣例

先照專案自己的寫法（`package.json`、`tsconfig.json`、eslint / biome / prettier 設定、相鄰檔案），這份只補專案沒寫的部分。

## 套件與執行

- 用 lockfile 對應的套件管理器（`package-lock.json` → npm、`pnpm-lock.yaml` → pnpm、`yarn.lock` → yarn、`bun.lockb` → bun），不要混用。
- 不要隨便加依賴；要加時說明理由，選維護中、下載量大的套件，並更新 lockfile。
- 照 `engines` 的 Node 版本；ESM 或 CommonJS 跟著專案（`"type": "module"`）。

## 非同步與錯誤

- 每個 Promise 都要被 `await` 或處理；不要留下沒人接的 Promise（`no-floating-promises`）。
- `try/catch` 只包會失敗的那段，catch 裡要嘛處理、要嘛帶上下文重新丟出（`new Error("...", { cause: e })`），不要空的 catch。
- 獨立的工作用 `Promise.all`，迴圈裡依序 `await` 要有理由。
- 外部呼叫設 timeout（`AbortSignal.timeout(ms)`），重試要有上限和退避。

## 型別

- 不用 `any`；不確定的外部資料用 `unknown`，在邊界用 zod 或專案既有的工具驗證後再收窄。
- 開著 `strict`；不要用 `as` 硬轉來壓掉錯誤，`!` 非空斷言要有理由。
- 公開函式寫清楚參數和回傳型別。

## 安全

- SQL 用參數化查詢或 ORM，不要字串拼接。
- 執行外部指令用 `execFile` / `spawn` 加參數陣列，不要 `exec` 拼字串；不要 `eval`、`new Function`。
- 路徑來自使用者時，`path.resolve` 後確認還在允許的目錄裡。
- HTTP 輸入要驗證型別和大小；回傳給前端的錯誤不要帶 stack trace 或機密。
- 機密從環境變數讀，不要 commit `.env`。

## 測試與檢查

- 用專案既有的 jest、vitest 或 `node:test`；外部 HTTP 用 msw / nock 或專案既有的替身。
- 時間和亂數要固定（fake timers、固定 seed）。
- 跑：`npm test`（或專案的指令）、型別檢查（`tsc --noEmit`）、lint。
