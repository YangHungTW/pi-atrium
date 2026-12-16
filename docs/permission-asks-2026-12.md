# 權限確認統計：2026 年 12 月

需求 20261215-ask-stats。資料：`~/.pi/ledger/2026-12.jsonl`，最後一筆被問的確認在 2026-12-15T23:54Z。用 `node scripts/ask-stats.mjs <ledger>` 可以重跑（只讀 ledger，指令只當字串交給規則重判，不執行）。這份只有彙總和去掉個人資訊的型態；含原文的明細另外放在 `.pi-task/ASK-DETAILS.md`，不 commit。

## 結論

- 這個月被問 **72 次**，全部是同意，沒有拒絕。規則分布：`rm-recursive` 30、`protected-config` 27、`secrets` 9、讀機密檔（`secrets-read`）3、`hc-remote` 2、`git-push` 1。依角色：驗收員 30、worker 26、reviewer 13、總管 3。
- **使用者的決定**：只放行 B4、B5，由需求 20261215-ask-relax 做；B1、B2 因為這個月實際少問 0 次，不做。這份報告和腳本本身不改任何權限規則。
- 用腳本精算，原本提案的四項放行**一共只會少問 3 次**：B4 2 次、B5 1 次、B1 0 次、B2 0 次。比負責人抽樣估的 13–16 次少很多，原因有兩個：
  1. B2 的典型寫法（讀設定、`tee` 到 `.pi-task/`）在 12-15 的 `310e949`（`2>/dev/null`、`2>&1` 不算寫入）之後已經不命中規則，算在「現在已不問」。
  2. B1 的實例（驗收員在 `.pi-task/tmp/*/.pi/` 做假 HOME）每一筆都用了變數（`$W`、`$H`、`$PWD`）、`$(…)`、`bash` / `.` 執行測試腳本，或者有 `cd`。照合約，這些「看不準」的寫法一律照舊問，所以 B1 一筆都沒有放行。
- 卡最久的不是被問幾次，而是**沒人回答**：估計的等待時間中位數 1.6 分鐘，但有 13 筆超過 10 分鐘，最長約 7.6 小時。看門狗回報的 3 次「需求停住」裡，有 2 次在停住期間有確認沒人回答（各等了約 7.5 小時），見最後一節。

## 方法和限制

- 被問的定義：`gate` 紀錄的 decision 是 `allowed`、`denied` 或 `blocked-no-ui`。自動放行（`auto-allowed`）43 筆，全部是 `rm-recursive` 的 worktree 日常動作；`blocked` 15 筆，全部是主 checkout 保護（不是確認）。
- 重判用當下的 `extensions/lib/rules.ts`、`routine.ts`，有 `relax.ts` 時也用它（沒有也能跑）。B1–B5 的次數是用四項放行的試做版本算的。ledger 沒有記 cwd，所以 worker、reviewer、驗收員的指令當成在需求的 worktree 裡執行，總管和負責人當成不在 worktree 裡。worktree 用假路徑，symlink 無法重現。
- ledger 每個指令只留前 300 字。被截斷、而且前 300 字已經不會問的有 23 筆，算成「不確定」，不算進少問的次數。（前 300 字就還會問的，算「還會問」。）
- `env`、`printenv` 是否放行要看 bash 工具是不是 shell-env 的那個，這是設定，不是規則；重判時當成會放行（3 筆）。
- 等待時間：ledger 只在決定之後寫 `gate`，視窗出現的時間沒有記，`ask-dialog` 也對不到 `gate`。所以用「同一個終端上一筆紀錄（多半是發出指令那一輪模型的 usage）到決定」來估，是上限。
- 需求：gate 紀錄沒有需求欄位。腳本從同一個終端的其他紀錄（`gate-run` 的 worktree 資料夾、`gate-reuse` 的 req、worker 的 id）推回去；有 16 筆推不出來，主要是 reviewer 和總管。

## 每種型態怎麼處理

| 分類 | 型態（規則：寫法） | 次數 | 理由 |
| --- | --- | --- | --- |
| (b) 放行 B4（ask-relax 做） | `hc-remote`：檔名裡有 ssh（`test/no-real-remote-ssh`）、commit 訊息裡的 ssh | 2 | ssh 不是程式，只是字的一部分或訊息文字 |
| (b) 放行 B5（ask-relax 做） | `secrets`：`ls -la` 列出機密檔和設定檔在不在 | 1 | 只看檔案在不在，不讀內容 |
| 不做 B1 | `protected-config`、`secrets`：寫 `.pi-task/` 底下的假 HOME | 0 | 實例都用了變數、`$(…)`、`bash` 腳本或 `cd`，放行也會照舊問 |
| 不做 B2 | `protected-config`：讀設定、寫到 worktree | 0 | 這類寫法已經被 `310e949` 解決（見下一列） |
| 現在已不問 | `protected-config`：讀設定加 `2>/dev/null`、`2>&1`、`| tee .pi-task/…` | 6 | `310e949` 之後，導向 `/dev/null`、檔案描述元不算寫入 |
| 現在已不問 | `rm-recursive`：worktree 裡或 `/tmp` 底下的 `rm -r` | 4 | `routine.ts` 的 `rm-in-worktree`、`rm-in-tmp`（當時還沒有，或寫法還不支援） |
| 現在已不問 | `secrets`：`env \| grep …` | 3 | shell-env 白名單有開時放行（設定，不是規則） |
| (a) 進行中需求 | `rm-recursive`：heredoc 或 `grep` 裡的 `rm` 文字、`.pi-task/tmp` 加 `cd`、變數 | 26 | rm-real-only 在改 `rm` 的判讀；其中 7 筆被截斷，看不到後段 |
| (a) 之後另開（B3） | `protected-config`：`grep "pi install" …` | 1 | 需要 rm-real-only 的「搜尋文字」判讀，等它 merge 後推廣 |
| (c) 照舊問 | `protected-config`、`secrets`：`python3` heredoc 或 `-e` 改檔 | 8 | 程式碼可能真的寫到設定，字串看不出來 |
| (c) 照舊問 | `protected-config`：用變數、`$(…)`、`bash` / `.` 執行測試腳本、`node`、有 `cd`，或用 heredoc 寫檔（內容提到設定路徑） | 13 | 路徑由變數決定、目錄可能已經換了、heredoc 的結束位置不一定，看不準 |
| (c) 照舊問 | `protected-config`、`secrets`：快照寫到 `/tmp` | 2 | 寫到 worktree 以外 |
| (c) 照舊問 | `secrets`：`find … -newer` 加變數 | 2 | `find` 可以執行指令，加上變數就看不準 |
| (c) 照舊問 | `git-push`：測試裡的 `git push`（在 `.pi-task/tmp` 的假 repo） | 1 | push 一律問 |
| (c) 照舊問 | `secrets-read`：總管讀 `atrium.env` | 3 | 讀機密檔內容 |

合計：(b) 3（B4、B5）、現在已不問 13、(a) 27、(c) 29（其中讀機密檔的 3 筆是 read 工具，不是 bash 指令），共 72。

## 看門狗「需求停住」跟等確認的關係

| 停住的需求 | 停住期間開著的確認 | 最久等待 |
| --- | --- | --- |
| allow-write-defaults | 2 | 約 455 分鐘 |
| rm-real-only | 1 | 約 453 分鐘 |
| owner-handover | 0 | — |

三次停住裡有兩次，停住期間有驗收員或 worker 的確認一直開著，晚上才有人回答（同一個晚上一起答掉）。也就是說，看門狗看到的「停住」有一部分其實是「在等你按確認」。另一次（owner-handover）沒有確認，是別的原因。建議：看門狗回報停住時，順便列出那個需求的終端有沒有開著的確認（flow store 裡有），就不用再去猜。

## 建議

- 使用者已決定：B4、B5 由 20261215-ask-relax 放行（本月 3 次）；B1、B2 本月實際少問 0 次，不做。之後可以用同一支腳本看新的月份，如果這兩種寫法變多再考慮。
- 想再少問，效果最大的是 rm-real-only（26 次）和「不要用變數、`bash` 腳本、heredoc 測安裝」的寫法規範（可以寫進驗收員的提示），不是放寬規則。
- `gate` 紀錄加上確認開始的時間和 askId，等待時間就不用再估。
