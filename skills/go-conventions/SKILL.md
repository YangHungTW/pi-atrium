---
name: go-conventions
description: 在 Go 專案寫或 review 程式時使用：錯誤處理與包裝、context 與取消、goroutine 與併發安全、介面設計、資料庫與注入、table-driven 測試、gofmt / go vet / golangci-lint 的慣例。
---

# Go 慣例

先照專案自己的寫法（`go.mod`、目錄結構、`.golangci.yml`、相鄰套件），這份只補專案沒寫的部分。

## 錯誤

- 每個 error 都要處理；不要用 `_` 丟掉，除非寫註解說明為什麼可以。
- 往上丟時加上下文：`fmt.Errorf("load order %d: %w", id, err)`；判斷用 `errors.Is` / `errors.As`，不要比對字串。
- 只在真的無法繼續時 `panic`；函式庫不要 `log.Fatal`。

## context

- 會做 I/O 或可能很久的函式，第一個參數是 `ctx context.Context`，並往下傳。
- 不要把 context 存在 struct 裡；外部呼叫設 timeout（`context.WithTimeout`），記得 `defer cancel()`。

## 併發

- 每個 goroutine 都要知道它什麼時候結束（context 取消、channel 關閉、`errgroup`）；不要留下洩漏的 goroutine。
- 共用狀態用 `sync.Mutex` 或 channel 保護；跑測試加 `-race`。
- channel 由寫的一方關閉；`select` 裡處理 `ctx.Done()`。

## 設計

- 介面定義在使用的一方，越小越好；回傳具體型別，接受介面。
- 零值要能用；建構函式只在需要時才寫。
- 套件名短、小寫、不加底線；不要 `util`、`common` 這種什麼都放的套件。
- `defer` 關閉資源（`rows.Close()`、`resp.Body.Close()`），並檢查 `rows.Err()`。

## 安全

- SQL 用 placeholder（`db.QueryContext(ctx, "... WHERE id = $1", id)`），不要 `fmt.Sprintf` 拼 SQL。
- `exec.Command` 用參數清單，不要 `sh -c` 拼字串。
- HTTP server 設 `ReadHeaderTimeout` 等 timeout；限制 request body 大小（`http.MaxBytesReader`）。

## 測試與檢查

- table-driven 測試，`t.Run` 每個情境一個名稱；需要時 `t.Parallel()`。
- 用 `httptest`、介面替身；不要在單元測試打真的網路。
- 跑：`gofmt -l .`（應該沒有輸出）、`go vet ./...`、`go test -race ./...`，有設定的話 `golangci-lint run`。
