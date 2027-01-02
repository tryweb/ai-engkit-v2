---
name: finalize-maintenance
description: 維護完成後標準作業：撰寫維護報告、提煉經驗至知識庫、提交變更。
---
<!-- skill-version: 1.2.0 -->

# Finalize Maintenance

維護工作完成後自動化產出維護報告、提煉可重用經驗、更新索引並提交變更。

## 參考來源

本技能遵循專案自身的維護作業流程（SOP）與報告範本，產出目錄與格式沿用 `docs/knowledge/maintenance/` 既有慣例。

---

## Triggers

- "完成維護"
- "產出維護報告"
- "finalize maintenance"
- "維護完成"
- "整理報告與知識庫"
- "maintenance wrap-up"

---

## Inputs

Caller 必須提供以下所有欄位（可為結構化參數或純文字段落）：

| 欄位 | 必填 | 格式 | 說明 |
|------|------|------|------|
| `host_ips` | ✅ | `["ip1", "ip2", ...]` | 受影響主機 IP |
| `service_type` | ✅ | string | e.g. Proxmox VE, PostgreSQL, Docker Swarm, Alpine Linux |
| `maintenance_date` | ✅ | `YYYY-MM-DD` | 維護日期 |
| `problem_found_time` | ❌ | `YYYY-MM-DD HH:mm` | 問題發現時間 |
| `problem_fixed_time` | ❌ | `YYYY-MM-DD HH:mm` | 問題修復時間 |
| `operator` | ❌ | string | 維護人員名稱 |
| `problem_summary` | ✅ | string（1-3 句） | 問題現象與影響範圍 |
| `root_cause` | ✅ | string | 根本原因分析 |
| `fix_steps` | ✅ | array of strings | 可重現的修復步驟 |
| `validation_evidence` | ✅ | string | 驗證指令與輸出 |
| `lessons` | ✅ | string | 經驗教訓（將寫入知識庫） |
| `prevention_todos` | ❌ | array of strings | 防止再發建議（寫入 todo-tracking） |
| `scheduled_actions` | ❌ | array of objects | 有時間性事項（`SCH` 定期 / `DUE` 到期；登錄 `scheduled-actions.md`，欄位見 Step 3.5） |
| `reusable` | ❌ | boolean | 是否同時建立 patterns 知識條目 |
| `reusable_title` | ❌* | string | patterns 條目標題（reusable=true 時必填） |
| `reusable_extract` | ❌* | string | pattern 內容（reusable=true 時必填） |
| `appendix` | ❌ | string | 附錄（指令輸出、相關連結等） |

---

## Workflow

### Step 1 — 檢查環境與範本

```bash
# 確認 docs/knowledge/maintenance/ 目錄存在
ls docs/knowledge/maintenance/_template.md 2>/dev/null
```

若 `_template.md` 不存在，使用下方預設範本（見 Appendix）。

讀取參考檔案：
- `docs/knowledge/maintenance/README.md` — 報告索引（將更新）與 SOP
- `docs/knowledge/maintenance/_template.md` — 報告範本
- `docs/knowledge/maintenance/todo-tracking.md` — 待辦追蹤（將更新）
- `docs/knowledge/maintenance/scheduled-actions.md` — 排程/到期登記冊（有時間性事項必登錄）
- `docs/knowledge/patterns/_template.md` — pattern 範本（若 reusable=true）
- `docs/knowledge/patterns/README.md` — pattern 索引（若 reusable=true）

### Step 2 — 撰寫維護報告

1. 複製 `_template.md` 內容
2. 填入所有 Inputs 欄位
3. 檔案命名規則：`YYYY-MM-DD-{host-ip}-{service}-{short-desc}.md`
   - 範例：`2026-07-01-192-168-11-50-postgresql-connection-pool-exhaustion.md`
   - 多台主機：`YYYY-MM-DD-cluster-{cluster-name}-{service}.md`
4. 存放路徑：`docs/knowledge/maintenance/`

### Step 3 — 提煉經驗至知識庫

將「經驗教訓」與「防止再發建議」同步寫入對應知識庫：

| 主題 | 存放位置 |
|------|---------|
| 架構相關決策 | `docs/knowledge/architecture/` |
| 故障排除技巧 | `docs/knowledge/troubleshooting/` |
| 可重用的模式 | `docs/knowledge/patterns/` |
| 工具使用心得 | `docs/knowledge/tooling/` |

若 lessons 提及對應主題且尚無相關檔案，建立新的 kebab-case markdown 檔案。

### Step 3.5 — 登錄待辦、排程與到期事項

1. **一般待辦**：把 `prevention_todos` 新增到 `docs/knowledge/maintenance/todo-tracking.md`（對應分類 ID 續編；更新統計表與變更紀錄；完成後保留不刪）。
2. **有時間性事項**：凡有到期日、執行日或固定週期者，一律登錄 `docs/knowledge/maintenance/scheduled-actions.md`：
   - 定期任務 → `SCH-###`（狀態 `啟用`）：名稱 / OpenChamber schedule、目的、排程（Asia/Taipei）、入口（script / 命令）、check gate / 通知、**執行範圍 / 執行工作站**、檢視 / 下線條件、來源 KB。
   - 到期一次性或日期提醒 → `DUE-###`（狀態 `排定`）：事項、到期/執行日（第一個 `YYYY-MM-DD` 會被 `scripts/scheduled_register_check.py` 解析）、提醒提前(天)（預設 14，依 T-30/T-14/T-7/T-1/overdue 通知）、窗口起始 / 驗收 gate、執行入口（schedule + script）、完成標準 / 證據、**執行範圍 / 執行工作站**、關聯 todo / 來源。
   - **執行範圍／工作站規則（多工作站）**：`單機`（預設；owner 必須等於登記冊宣告的 `Primary 工作站`，其他工作站不得建立）或 `每工作站`（owner=`各工作站`；`SCH` 須在「工作站時段登記表」新增/確認時段，同排程跨機至少錯開 30 分鐘；`DUE` 不須時段表）；本機標籤優先採用 AI-EngKit `WORKSTATION_NAME`（舊版 `AGENT_ID`），未設定時以 `~/.config/opencode/skills/enable-finalize-maintenance/set-workstation-label.sh <label>` 寫入全域 `~/.config/opencode/workstation.env` 的 `WORKSTATION_LABEL`（專案 `config/workstation.env` 僅相容舊版）。
   - 同步在 `todo-tracking.md` 的「到期/排程」欄填 `DUE-### / YYYY-MM-DD`（或 `SCH-### / 週期`）。
3. **四件套與命名**：repo 腳本（含測試）＋ OpenChamber 排程（定期 `<domain>-<subject>-<cadence>`；一次性 `<subject>-<host>-<YYYYMMDD>`，Asia/Taipei；優先 `check`/`checkOnChange`）＋ 登記冊列 ＋ KB 來源與下線/完成條件；不可逆動作必須有 deterministic gate 腳本（`--apply` 只在 gate 全過時執行）；secrets/webhook URL 不進 prompt 或登記冊。
4. **驗證**：確認工作站標籤（`--workstation`／`WORKSTATION_LABEL`，或 AI-EngKit `WORKSTATION_NAME`／`AGENT_ID`；fallback 為 `~/.config/opencode/workstation.env` 或 `~/.config/ai-engkit/workstation.env`），再跑 `python3 scripts/scheduled_register_check.py --brief`（或 `--json`）驗證登記冊：scope/owner、Primary 一致、每工作站時段表與 30 分鐘錯開；有 due/overdue 時 exit 0 並印出 `DUE-###|bucket|YYYY-MM-DD|事項`，無 due 或非 Primary 為 exit 1，驗證失敗/缺標籤/通知失敗為 exit 2。工作站層級可用 `python3 scripts/workstation_schedule_audit.py` 稽核 OpenChamber 本地排程與各專案登記冊（唯讀）。
5. 若在既有分類以外新增分類（如 `ES`），同步更新 todo-tracking 的 ID 規則與統計表。

### Step 4 — 更新索引

在 `docs/knowledge/maintenance/README.md` 的報告索引表格中**插入一行至正確位置**，維持**日期降冪排序（最新在前）**：

```markdown
| [`{filename}`](./{filename}) | `{host_ips}` | {service_type} | {YYYY-MM-DD} | {problem_summary 截短 40 字} |
```

插入規則：
- 依表格的「日期」欄位降冪插入（日期新 → 舊），非直接附加至末尾。
- 同日期條目依現有相對順序排列，或附加於同日期群組末尾。

若檔案尚無表格，依照下方格式建立：

```markdown
## 報告索引

| 檔案 | 主機 | 服務 | 日期 | 問題 |
|------|------|------|------|------|
```

若 `docs/knowledge/patterns/README.md` 存在且 reusable=true，一併更新。

### Step 5 — 提交變更

```bash
git add docs/knowledge/
git commit -m "docs: 維護報告 - {host_ips} {service_type} - {short_desc}"
git push
```

輸出 commit hash。

---

## 預設報告範本

若 `docs/knowledge/maintenance/_template.md` 不存在，使用以下範本：

```markdown
# 維護報告：{{TITLE}}

> 維護日期：{{YYYY-MM-DD}}

## 基本資訊

| 欄位 | 值 |
|------|----|
| **主機** | {{host_ips}} |
| **服務類型** | {{service_type}} |
| **問題發現時間** | {{problem_found_time}} |
| **問題修復時間** | {{problem_fixed_time}} |
| **維護人員** | {{operator}} |

## 問題描述

```
{{problem_summary}}
```

## 根因分析

```
{{root_cause}}
```

## 修復步驟

{{fix_steps}}

## 修復驗證

```
{{validation_evidence}}
```

## 經驗教訓（保留至知識庫）

```
{{lessons}}
```

## 防止再發建議

{{prevention_todos}}

## 附錄

{{appendix}}
```

---

## Must Do

- 產生報告前 ALWAYS 讀取範本檔案 — 範本定義當前格式
- 檔案命名 ALWAYS 使用 `YYYY-MM-DD-{host}-{service}-{short-desc}.md`
- 若 lessons 提及特定主題，ALWAYS 同步寫入對應知識庫目錄
- 有到期/執行日或固定週期者 ALWAYS 登錄 `docs/knowledge/maintenance/scheduled-actions.md` 並在 `todo-tracking.md`「到期/排程」欄交叉引用
- 登記冊每列 ALWAYS 填 `執行範圍`/`執行工作站`（單機=Primary 工作站；每工作站=各工作站，`SCH` 須有工作站時段登記表且時段至少錯開 30 分鐘，`DUE` 不須時段表）
- 新增/變更 OpenChamber 排程 ALWAYS 依 `scheduled-actions.md` 的命名、check gate 與通知標準並更新登記冊；非 Primary 工作站 NEVER 建立單機排程
- ALWAYS 執行 `python3 scripts/scheduled_register_check.py --brief` 驗證登記冊可解析（工作站標籤優先讀 AI-EngKit `WORKSTATION_NAME`／`AGENT_ID`，fallback 為 `~/.config/opencode/workstation.env`）
- 工作站層級跨專案稽核 ALWAYS 用 `python3 scripts/workstation_schedule_audit.py`（check 未登錄/owner 不符/時段重疊）
- ALWAYS 更新 `docs/knowledge/maintenance/README.md` 索引表格
- ALWAYS 依日期降冪（最新在前）插入新行至正確位置，非附加至末尾
- ALWAYS `git push`（此為團隊協作流程）
- 若 reusable=true，patterns 條目須經過驗證（Context/Problem/Solution/Why It Works/Evidence/Tags）

## Must Not Do

- NEVER 修改 `docs/knowledge/` 以外的檔案
- NEVER 覆蓋既有報告 — 同名檔案時附加計數器（`-2`, `-3`）
- NEVER 在 lessons 僅為 task-local 時建立知識庫條目
- NEVER 包含原始對話紀錄於報告中
- NEVER 跳過讀取範本檔案
- NEVER 直接將新行附加至表格末尾 — 須插入正確位置維持降冪排序

---

## Appendix: 搜尋技巧

```bash
# 搜尋特定主機
grep -r "192.168.11." docs/knowledge/maintenance/

# 搜尋特定服務
grep -r "postgresql\|alpine\|docker" docs/knowledge/maintenance/

# 搜尋特定關鍵字
grep -r "OOM\|kernel panic\|磁碟滿" docs/knowledge/maintenance/
```
