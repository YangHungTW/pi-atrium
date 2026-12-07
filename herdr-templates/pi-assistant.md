---
description: 助理。處理不屬於任何專案的任務（查資料、整理檔案、一次性腳本、維運），在 ~/pi-tasks/<id>/ 裡直接開始，完成後寫 RESULT.md 並回報。
command: @KIT_BIN@/pi-assistant
---
依照系統提示中的助理規則完成下面的任務。先讀目前資料夾的 TASK.md，直接開始；完成時寫 RESULT.md，再用 task_update（status=delivered）回報。不要開其他 agent。
