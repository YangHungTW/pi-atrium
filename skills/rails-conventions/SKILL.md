---
name: rails-conventions
description: 在 Ruby on Rails 專案寫或 review 程式時使用：Active Record 查詢與 N+1、migration 安全、交易與 callback、strong params 與授權、背景工作、測試（rspec / minitest）與 rubocop 的慣例。
---

# Rails 慣例

先照專案自己的寫法（看相鄰的 model、controller、spec 和 `.rubocop.yml`），這份只補專案沒寫的部分。

## 查詢

- 迴圈裡碰關聯就要 `includes` / `preload`；用 `bullet` 或看 log 的 SQL 確認沒有 N+1。
- 只需要欄位時用 `pluck` / `select`；大量資料用 `find_each` / `in_batches`，不要 `.all.each`。
- 存在判斷用 `exists?`，計數用 `count`（已載入時用 `size`）。
- 條件一律用參數化：`where(email: email)`、`where("created_at > ?", t)`，絕不字串內插。
- 新的查詢條件要有索引；看 `EXPLAIN`。

## 資料一致性

- 會一起成功或失敗的寫入包在 `transaction` 裡；交易裡不要呼叫外部 API 或寄信（用 `after_commit`）。
- 併發更新用 `with_lock` / `lock!`、樂觀鎖（`lock_version`）或資料庫唯一索引，不要只靠 `validates :uniqueness`。
- callback 保持簡單；有副作用（寄信、打 API）的放到 service 或 job。
- 金額用 `decimal` 或整數分，不用 float。時間用 `Time.zone.now`，不用 `Time.now`。

## Migration

- 可以回滾（`change` 能自動反推，否則寫 `up` / `down`）。
- 大表加欄位不要給會重寫整張表的預設值；加索引用 `algorithm: :concurrently`（PostgreSQL，搭配 `disable_ddl_transaction!`）。
- 刪欄位分兩次部署：先 `ignored_columns`，下次再刪。
- schema 改動和資料搬移分開；資料搬移寫成可以重跑的 task。
- 改完更新 `db/schema.rb`（或 `structure.sql`）並一起 commit。

## Controller 與安全

- strong params（`params.require(...).permit(...)`），不要 `permit!`。
- 每個動作檢查授權（Pundit / CanCanCan 或專案既有方式），查資料從目前使用者的範圍開始：`current_user.orders.find(id)`。
- 輸出到 view 不要 `html_safe` / `raw` 使用者輸入。
- 不要把機密寫進程式碼，用 credentials 或環境變數。

## 背景工作

- job 要冪等（重跑不會重複扣款、重複寄信），參數傳 id 不傳物件。
- 設定重試次數和失敗處理。

## 測試與檢查

- 用專案既有的 rspec 或 minitest、factory 或 fixture。request / system spec 測行為，model spec 測規則。
- 跑：`bin/rails test`（或 `bundle exec rspec`）、`bundle exec rubocop`，有的話加 `brakeman`。
- 測試資料庫的指令（`db:reset`、`db:schema:load`）只在 `RAILS_ENV=test` 下跑。
