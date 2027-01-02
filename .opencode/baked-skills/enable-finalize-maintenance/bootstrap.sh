#!/usr/bin/env bash
# bootstrap.sh — Deterministic enable-finalize-maintenance bootstrap
#
# Creates docs/knowledge/maintenance/ directory, README index, _template,
# and .opencode/skills/finalize-maintenance/SKILL.md in the given project root.
#
# Usage: bootstrap.sh [--force] <project-root>
#
# Idempotent — never overwrites an existing file (unless --force).
# Outputs a summary table matching the SKILL.md report format.
set -euo pipefail

FORCE=0
if [ "${1:-}" = "--force" ]; then
  FORCE=1
  shift
fi

if [ $# -lt 1 ]; then
  echo "Usage: bootstrap.sh [--force] <project-root>" >&2
  exit 1
fi

ROOT="$1"
if [ ! -d "$ROOT" ]; then
  echo "Error: not a directory: $ROOT" >&2
  exit 1
fi

ROOT="${ROOT%/}"

# Auto-provision project knowledge base if missing
if [ ! -f "$ROOT/docs/knowledge/README.md" ]; then
  ENABLE_SCRIPT="$HOME/.config/opencode/skills/enable-project-knowledge/bootstrap.sh"
  if [ -x "$ENABLE_SCRIPT" ]; then
    echo "Project knowledge base not found. Auto-invoking enable-project-knowledge..."
    "$ENABLE_SCRIPT" "$ROOT"
  else
    echo "Warning: enable-project-knowledge not installed at $ENABLE_SCRIPT"
    echo "The docs/knowledge/ scaffold will be incomplete."
  fi
fi

CREATED=()
SKIPPED=()

mk() {
  local dir="$1"
  if [ -d "$dir" ]; then
    SKIPPED+=("$dir/")
  else
    mkdir -p "$dir"
    CREATED+=("$dir/")
  fi
}

put() {
  local dest="$1"
  local forceable="${2:-0}"
  if [ -f "$dest" ]; then
    if [ "$FORCE" != "1" ] || [ "$forceable" != "1" ]; then
      SKIPPED+=("$dest")
      return
    fi
  fi
  mkdir -p "$(dirname "$dest")"
  cat > "$dest"
  CREATED+=("$dest")
}

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# copy_tool — install a shared maintenance tool from this baked skill into the project.
# Overwritten on --force (skill version upgrade), like the skill itself.
copy_tool() {
  local src="$1"
  local dest="$2"
  if [[ ! -f "$src" ]]; then
    SKIPPED+=("$dest")
    return
  fi
  if [[ -f "$dest" && "$FORCE" != "1" ]]; then
    SKIPPED+=("$dest")
    return
  fi
  mkdir -p "$(dirname "$dest")"
  cp "$src" "$dest"
  chmod +x "$dest"
  CREATED+=("$dest")
}

mk "$ROOT/docs/knowledge/maintenance"
mk "$ROOT/.opencode/skills"

put "$ROOT/docs/knowledge/maintenance/README.md" <<'README'
# 維護報告索引

| 檔案 | 主機 | 服務 | 日期 | 問題 |
|------|------|------|------|------|
README

put "$ROOT/docs/knowledge/maintenance/_template.md" <<'TEMPLATE'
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
TEMPLATE

put "$ROOT/docs/knowledge/maintenance/todo-tracking.md" <<'TODO'
# 維護追蹤待辦清單（Todo Tracking）

> 彙整各維護報告「防止再發建議」與 runbook 待辦事項的活文件。
> 原則：僅納入明確未完成且有追蹤價值的項目；一次性操作步驟不收入。
> 有固定週期或到期/執行日者一律登錄 [`scheduled-actions.md`](./scheduled-actions.md)，本表「到期/排程」欄填 `DUE-### / YYYY-MM-DD` 或 `SCH-### / 週期` 交叉引用。

## 使用方式

- **新增**：每次 `finalize-maintenance` 後，將新報告的防止再發建議加入，ID 續編。
- **更新**：完成或進度變更時更新「狀態」「更新日期」「備註」；完成後保留不刪。
- **狀態**：`待辦` → `進行中` → `已完成` / `已取消`
- **ID 規則**：`{分類碼}-{序號}`（依專案需要定義分類）

## 待辦清單

| ID | 事項 | 優先 | 狀態 | 負責人 | 來源 | 建立日期 | 到期/排程 | 更新日期 | 備註 |
|----|------|------|------|--------|------|----------|-----------|----------|------|
TODO

put "$ROOT/docs/knowledge/maintenance/scheduled-actions.md" <<'REGISTER'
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
REGISTER

copy_tool "$SCRIPT_DIR/scheduled_register_check.py" "$ROOT/scripts/scheduled_register_check.py"
copy_tool "$SCRIPT_DIR/workstation_schedule_audit.py" "$ROOT/scripts/workstation_schedule_audit.py"

put "$ROOT/.opencode/skills/finalize-maintenance/SKILL.md" 1 <<'SKILL'
---
name: finalize-maintenance
description: 維護完成後標準作業：撰寫維護報告、提煉經驗至知識庫、提交變更。
---
<!-- skill-version: 1.2.3 -->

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
SKILL

# --- AGENTS.md routing note (project-local only; never the shared template) ---
# Fresh sessions must know to read scheduled-actions.md before creating or
# changing OpenChamber schedules; the marker block is refreshed on --force so
# wording upgrades reach projects without touching any other AGENTS.md content.
AGENTS_FILE="$ROOT/AGENTS.md"
ROUTING_BEGIN="<!-- scheduled-actions-routing -->"
ROUTING_END="<!-- /scheduled-actions-routing -->"
read -r -d '' ROUTING_BODY <<'ROUTING' || true
<!-- scheduled-actions-routing -->
## 排程與到期事項（OpenChamber schedule／主機 cron）

本專案有時間性事項的單一權威清冊是 `docs/knowledge/maintenance/scheduled-actions.md`（`SCH-###` 定期／`DUE-###` 到期）。

- 建立、修改、停用任何 OpenChamber 排程或主機 cron 有時間性工作前，先讀該登記冊（Primary 工作站、執行範圍／執行工作站、命名、標準作法四件套、工作站時段登記表）與相關 tooling 文件。
- 先登記 `SCH-###`／`DUE-###`（含更新變更紀錄）再建立／變更排程；操作排程先以 OpenChamber `schedule.list` 取回 taskId（名稱不唯一），不要直接改專案 JSON。
- `單機` 排程與所有 `DUE` 只由 Primary 工作站建立；其他工作站不得建立或複製。`每工作站` 排程須先在「工作站時段登記表」登錄時段（同一排程跨機至少錯開 30 分鐘），再於各機建立。
- 四件套：repo 腳本（含測試／不可逆操作要有 deterministic gate）＋ OpenChamber 排程（命名、`check`／`checkOnChange`、通知走既有 webhook chain）＋登記冊列＋來源 KB 與下線／完成條件。
- 變更後驗證：`python3 scripts/scheduled_register_check.py --brief`、`python3 scripts/workstation_schedule_audit.py`（新專案先填 `Primary 工作站` 並登錄至少一列 `SCH`/`DUE` 再驗證；空登記冊會 exit 2）。
- 登記冊與 prompt 不得含 secrets／webhook URL；定期任務必須寫下檢視／下線條件。
<!-- /scheduled-actions-routing -->
ROUTING

if [[ ! -f "$AGENTS_FILE" ]]; then
  printf '%s\n' "$ROUTING_BODY" > "$AGENTS_FILE"
  CREATED+=("$AGENTS_FILE")
else
  # Only a single exact-marker block counts as a healthy block. Exact line
  # matching avoids treating an inline mention of a marker as the block.
  begin_count="$(grep -cxF "$ROUTING_BEGIN" "$AGENTS_FILE" || true)"
  end_count="$(grep -cxF "$ROUTING_END" "$AGENTS_FILE" || true)"
  begin_line="$(grep -nxF "$ROUTING_BEGIN" "$AGENTS_FILE" | head -n1 | cut -d: -f1 || true)"
  end_line="$(grep -nxF "$ROUTING_END" "$AGENTS_FILE" | head -n1 | cut -d: -f1 || true)"
  valid_block=0
  if [[ "$begin_count" == "1" && "$end_count" == "1" && -n "$begin_line" && -n "$end_line" && "$begin_line" -lt "$end_line" ]]; then
    valid_block=1
  fi

  if [[ "$valid_block" == "1" && "$FORCE" != "1" ]]; then
    SKIPPED+=("$AGENTS_FILE (routing note exists)")
  elif [[ "$valid_block" == "1" ]]; then
    # Refresh the note segment in place when --force.
    tmp="$(mktemp)"
    awk -v begin="$ROUTING_BEGIN" -v end="$ROUTING_END" -v body="$ROUTING_BODY" '
      $0 == begin { print body; in_note = 1; next }
      in_note && $0 == end { in_note = 0; next }
      in_note { next }
      { print }
    ' "$AGENTS_FILE" > "$tmp"
    mv "$tmp" "$AGENTS_FILE"
    CREATED+=("$AGENTS_FILE (routing note refreshed)")
  else
    # Missing, partial, duplicated, or out-of-order markers: drop complete
    # marker blocks and stray marker lines only (other content is preserved),
    # then append exactly one current block.
    tmp="$(mktemp)"
    awk -v begin="$ROUTING_BEGIN" -v end="$ROUTING_END" '
      { line[NR] = $0; if ($0 == begin) begins[++nb] = NR; if ($0 == end) ends[++ne] = NR }
      END {
        for (i = 1; i <= nb; i++) {
          b = begins[i]; e = 0
          for (j = 1; j <= ne; j++) {
            if (ends[j] > b) { e = ends[j]; ends[j] = 0; break }
          }
          if (e == 0) { skip[b] = 1; continue }
          for (k = b; k <= e; k++) skip[k] = 1
        }
        for (j = 1; j <= ne; j++) if (ends[j] > 0) skip[ends[j]] = 1
        for (i = 1; i <= NR; i++) if (!(i in skip)) print line[i]
      }
    ' "$AGENTS_FILE" > "$tmp"
    if grep -q '[^[:space:]]' "$tmp"; then
      printf '\n' >> "$tmp"
    fi
    printf '%s\n' "$ROUTING_BODY" >> "$tmp"
    mv "$tmp" "$AGENTS_FILE"
    if [[ "$begin_count" -gt 0 || "$end_count" -gt 0 ]]; then
      CREATED+=("$AGENTS_FILE (routing note repaired)")
    else
      CREATED+=("$AGENTS_FILE (routing note appended)")
    fi
  fi
fi

echo ""
echo "| Path | Action |"
echo "|------|--------|"
for p in "${CREATED[@]}"; do
  echo "| \`$p\` | **created** |"
done
for p in "${SKIPPED[@]}"; do
  echo "| \`$p\` | skipped (exists) |"
done
echo ""

if [[ ${#CREATED[@]} -eq 0 ]]; then
  echo "Maintenance workflow already enabled. Nothing changed."
fi
