# 維護排程與到期事項登記冊（scheduled-actions.md）跨工作站標準

## Context

- AI-EngKit 每個專案可有本地 OpenChamber 排程（`~/.config/openchamber/projects/path_<base64>.json` 的 `scheduledTasks`），這些是**每工作站、每專案**的本地外部狀態，不進 git；同一 repo 可能同時存在多台工作站（例 marketing 四台、ep-design 兩台）。
- `enable-finalize-maintenance` 建立的 `docs/knowledge/maintenance/` 是專案維護技能目錄（git 版控）；本標準在此加入 `todo-tracking.md` 與 `scheduled-actions.md` 兩個活文件。

## Problem

- 排程散落各機本地狀態：無單一清冊會重複建立同一排程（重複通知/重複寫入）、owner 換機或容器重建後無人重建、到期一次性事項（例如驗收後清理、證書/評估版到期）會被漏掉。
- 不同專案各自在用不同的時段登記表位置與錯開規則（tooling 文件 vs maintenance 目錄），容易漂移。

## Solution

1. **每專案一份登記冊** `docs/knowledge/maintenance/scheduled-actions.md`：
   - 定期任務 `SCH-###`（含 `執行範圍`、`執行工作站`、check gate/通知、檢視/下線條件）。
   - 到期/一次性 `DUE-###`（到期日＋提醒提前天數＋執行入口＋完成標準）。
   - `工作站時段登記表`：`每工作站` 排程（git 每日同步）的跨機時段（同排程至少錯開 30 分鐘）。
   - `Primary 工作站` 與接班/退役流程；單機排程與 DUE 只能由 Primary 建立。
2. **工作站標籤**：直接採用 AI-EngKit 工作站識別 `WORKSTATION_NAME`（舊版 `AGENT_ID`；與 Center agent_id、SSH key 命名、schedule key 同一來源，容器 recreate 不變），慣例為該機 SSH 私鑰檔名（emma/jade/samma/shawn/sales/design）。未設定時才用 fallback：`~/.config/opencode/skills/enable-finalize-maintenance/set-workstation-label.sh <label>` 寫入 `~/.config/opencode/workstation.env`。讀取順序：`--workstation` → `WORKSTATION_LABEL` env → `WORKSTATION_NAME` → `AGENT_ID` → 全域檔 → 專案 `config/workstation.env`；非 Primary 由 `scheduled_register_check.py` 自動 skip。
3. **共用工具**由 baked skill 帶入專案 `scripts/`：
   - `scheduled_register_check.py`：驗證登記冊（scope/owner/Primary/時段錯開）＋ DUE 分桶（T-30/T-14/T-7/T-1/OVERDUE）；`--brief` 供 OpenChamber `check`+`checkOnChange`；`--notify-discord` 只發一次。
   - `workstation_schedule_audit.py`：工作站層級唯讀稽核，掃描本機全部 OpenChamber 專案排程對照各專案登記冊（未登錄、owner 不符、時段重疊、無 check gate）。
4. **`finalize-maintenance` Step 3.5**：每次維護完成後更新 todo-tracking 與 scheduled-actions，並跑 `scheduled_register_check.py --brief` 驗證。

## Why It Works

- 登記冊在 git（跨工作站共用意圖），排程與 taskId 在本地（不進 git、不記錄 id）——兩者分工避免互相覆寫與 churn。
- scope/owner + Primary + 工作站標籤讓「單機一次」與「每工作站各自跑」明確分開，CLI 可直接 fail-closed skip。
- 工作站稽核補足 per-project register 看不到的跨專案視角（同一台多專案時的時段碰撞與漏登錄）。

## Side Effects / Tradeoffs

- 需先設定全域工作站標籤；未設定時 register check 會 exit 2（fail-closed）而非誤跑。
- `scheduled-actions.md` 模板需填 Primary/列資料後才能通過 validation；新專案在第一次有時間性事項前是空表。
- 排程本身仍需各機以 `schedule.list` 確認；登記列存在不等於本機已啟用（audit 可用來補抓）。
- 自動升級只覆寫 `SKILL.md` 與共用工具（`scripts/scheduled_register_check.py`、`workstation_schedule_audit.py`）；`todo-tracking.md`/`scheduled-actions.md` 由專案維護、不覆寫。

## Evidence

- Everplast-IT：12 SCH + 9 DUE、Primary=emma、每週一 08:30 `scheduled-register-check-weekly`；稽核 0 warnings。
- 回填行銷（marketing）／ep-design／ep-design-ai-srv／3dp-everplast：實查 .61 jade / .62 sama / .63 shawn / .64 sales / .65 design 全部排程登錄並將時段表收斂到各自 `scheduled-actions.md`；工作站稽核 0 warnings。

## Related Files

- `.opencode/baked-skills/enable-finalize-maintenance/bootstrap.sh`
- `.opencode/baked-skills/enable-finalize-maintenance/scheduled_register_check.py`
- `.opencode/baked-skills/enable-finalize-maintenance/workstation_schedule_audit.py`
- `.opencode/baked-skills/enable-finalize-maintenance/set-workstation-label.sh`

## Tags

`maintenance`, `openchamber`, `schedule`, `multi-workstation`, `register`, `baked-skill`
