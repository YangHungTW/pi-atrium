---
name: commit-pr
description: 要 commit 或寫 PR 標題、內文時使用：把改動拆成小而完整的 commit，寫英文祈使句的 commit 訊息，PR 內文寫清楚改了什麼、為什麼、怎麼驗證、風險。在 pi-atrium 裡 push 和開 PR 一律由負責人的 open_pr 處理。
---

# Commit 與 PR

## 拆小

- 一個 commit 做一件事，而且每個 commit 本身都能編譯、測試能過。
- 重構和行為改變分開 commit；格式化（formatter 改了一堆檔）單獨一個 commit。
- PR 預估超過專案的大小上限（pi-atrium 預設 400 行 / 20 個檔案）時，先拆成幾個能各自上線的需求，不要硬塞。

## Commit 訊息

照專案既有的慣例（先看 `git log --oneline -20`）。沒有慣例時：

```
Add expiry check to coupon redemption

Expired coupons were accepted because redeem only compared the start
date. Check ends_at too and return a 422 with the reason.

Refs: 20261204-coupon-expiry
```

- 第一行：英文、祈使句（Add、Fix、Remove、Rename），50 字元左右，結尾不加句號。
- 空一行後寫「為什麼」，不是逐行重述 diff。
- commit 前看一次 `git diff --staged`：沒有除錯用的 print、註解掉的程式、機密、不相關的檔案。
- 不要 `git commit --no-verify`，不要改寫已經 push 的歷史。

## PR 內文

照專案的 PR 範本（`.github/pull_request_template.md` 等）。沒有範本時：

```markdown
## 改了什麼
一兩句，從使用者或呼叫者看得到的差別講起。

## 為什麼
需求或 bug 的背景，連到 issue。

## 怎麼驗證
- 跑了哪些測試、結果
- 手動驗證的步驟和結果（UI 改動附截圖）

## 風險與回滾
資料遷移、相容性、要注意的設定；出事時怎麼退回。
```

- 標題跟第一個 commit 一樣寫成祈使句，說出結果。
- 內文不要放機密、內部網址、客戶資料。

## 在 pi-atrium 裡

- worker 只 commit 到需求的 `req/<id>` 分支，不 push、不 merge、不 rebase 別的分支。
- push 和開 PR 只能由負責人用 `open_pr`；它會檢查大小、重跑閘門、附上完成定義和驗收證據。
