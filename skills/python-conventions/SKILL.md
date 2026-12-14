---
name: python-conventions
description: 在 Python 專案寫或 review 程式時使用：虛擬環境與依賴管理、型別提示、例外處理、資料與 SQL 安全、async、測試（pytest）與 ruff / mypy 的慣例。
---

# Python 慣例

先照專案自己的寫法（`pyproject.toml`、`requirements*.txt`、`setup.cfg`、ruff / black / mypy 設定、相鄰模組），這份只補專案沒寫的部分。

## 環境與依賴

- 用專案既有的工具（uv、poetry、pip-tools、pipenv）和它的虛擬環境，不要裝到系統 Python。
- 加依賴要更新對應的設定檔和 lockfile；不要在程式裡 `pip install`。
- 照專案的 Python 版本（`requires-python`）。

## 寫法

- 型別提示寫在公開函式上；外部資料在邊界用 pydantic / dataclass 驗證。
- 例外：只抓預期的類型，不要裸 `except:` 或 `except Exception: pass`；重新丟出時用 `raise ... from e`。
- 檔案、連線、鎖用 `with`。
- 不用可變物件當預設參數（`def f(x=[])`）。
- 時間用有時區的 `datetime`（`datetime.now(tz=...)`），金額用 `Decimal`。
- log 用 `logging`，不要用 `print`；不要把機密或個資寫進 log。

## 安全

- SQL 用參數化（`cursor.execute(sql, params)`、ORM），不要 f-string 拼 SQL。
- 外部指令用 `subprocess.run([...], check=True)` 加參數清單，不要 `shell=True` 拼字串。
- 不要對不可信的資料用 `pickle`、`yaml.load`（用 `yaml.safe_load`）、`eval`。
- 路徑來自使用者時，`resolve()` 後確認還在允許的目錄裡。

## async

- 不要在 async 函式裡呼叫會阻塞的 I/O（`requests`、`time.sleep`）；用 async 版本或丟到 thread。
- 建立的 task 要保留參照並處理例外。

## 資料處理（pandas / Airflow 類）

- 讀大檔用分塊或指定欄位；明確指定 dtype 和時區。
- 任務要冪等，重跑同一天的資料結果相同。

## 測試與檢查

- 用專案既有的 pytest 設定、fixture 和 conftest；外部服務用 fixture 或 `responses` / `respx` 替身。
- 參數化測試（`@pytest.mark.parametrize`）涵蓋邊界。
- 跑：`pytest`（或專案的指令）、`ruff check`、`ruff format --check` 或 black、有設定的話 `mypy`。
