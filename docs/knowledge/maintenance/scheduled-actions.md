# 排程與到期事項登記冊（Scheduled & Dated Actions Register）

> 定位：本專案**有時間性**事項的單一權威清冊 —— 定期排程（`SCH-###`）與到期一次性／提醒事項（`DUE-###`）。
> 使用前先填寫下方 `Primary 工作站`（工作站標籤＝該機 SSH 私鑰檔名；本機標籤記於全域 `~/.config/opencode/workstation.env` 的 `WORKSTATION_LABEL`，可用 `~/.config/opencode/skills/enable-finalize-maintenance/set-workstation-label.sh <label>` 設定）。
> **Primary 工作站：`<PRIMARY>`**

## 使用方式

- **新增/更新時機**：每次 `finalize-maintenance`（Step 3.5）、建立／修改／停用 OpenChamber 排程時。
- **ID 規則**：`SCH-###`（定期）、`DUE-###`（到期/一次性），依序續編；完成或取消後保留紀錄不刪。
- **狀態**：DUE = `排定` → `已完成` / `已取消`；SCH = `啟用` / `停用` / `已移除`。
- **執行範圍（必填）**：`單機`（`執行工作站`＝Primary；其他工作站不得建立）；`每工作站`（`執行工作站`＝`各工作站`；`SCH` 須有下方「工作站時段登記表」列，同排程跨機至少錯開 30 分鐘；`DUE` 不須時段表列）。
- **到期巡查**：Primary 的每週一 08:30 `scheduled-register-check-weekly`（`python3 scripts/scheduled_register_check.py --notify-discord`）掃描 DUE 並在 T-30/T-14/T-7/T-1/overdue 通知（無 due 或非 Primary 自動 skip；webhook 來源為 `config/scheduled-register.env` 的 `REGISTER_DISCORD_WEBHOOK` 或同名環境變數，未設定時通知以 exit 2 fail-closed）。
- **工作站稽核**：`python3 scripts/workstation_schedule_audit.py` 唯讀比對本機 OpenChamber 全部專案排程與各專案登記冊。
- **安全與紀律**：不把 secrets／webhook URL 放進登記冊或 prompt；不可逆動作必須由 deterministic gate 腳本把關；定期任務要寫下檢視／下線條件。

## 定期任務（SCH）

| ID | 名稱 / OpenChamber schedule | 目的 | 排程（Asia/Taipei） | 入口（script / 命令） | check gate / 通知 | 執行範圍 | 執行工作站 | 檢視 / 下線條件 | 狀態 | 來源 KB |
|----|------------------------------|------|----------------------|----------------------|--------------------|----------|------------|------------------|------|---------|

## 到期一次性與日期事項（DUE）

> 到期/執行日欄的第一個 `YYYY-MM-DD` 會被 `scripts/scheduled_register_check.py` 解析。

| ID | 事項 | 到期/執行日 | 提醒提前(天) | 窗口起始 / 驗收 gate | 執行入口（schedule + script） | 完成標準 / 證據 | 執行範圍 | 執行工作站 | 狀態 | 關聯 todo / 來源 |
|----|------|-------------|--------------|----------------------|-------------------------------|------------------|----------|------------|------|------------------|

## 工作站時段登記表（每工作站排程）

> 僅供 `執行範圍=每工作站` 的 `SCH` 排程使用（`DUE` 不使用時段表）。工作站標籤＝該機 SSH 私鑰檔名（不含路徑與 `.pub`）；同排程跨工作站時段至少錯開 30 分鐘；排程 id 不記錄。

| 工作站標籤 | 排程名稱 | 時段（Asia/Taipei） | 模式 | 登記日期 |
|---|---|---|---|---|

## Primary 工作站與接班／退役流程

- `單機` 排程與 `單機` DUE 只由 Primary 建立與執行；`每工作站` DUE 填 owner=`各工作站`（不須時段表）；DUE 巡查與 `scheduled_register_check.py` 均只在 Primary 執行，非 Primary 自動 skip。
- **接班**：新機準備 config/SSH key 與全域工作站標籤 → 更新本表 Primary 與所有單機列 owner → 新機依本表重建全部單機排程與單機 DUE 排程（每工作站 DUE 於各機確認）→ 舊機停用對應排程 → 驗證。
- **退役**：先把相關單機列改 `停用/已移除`，處理未完成 DUE，再停用舊機排程。

## 變更紀錄

| 日期 | 動作 |
|------|------|
