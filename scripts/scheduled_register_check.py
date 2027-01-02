#!/usr/bin/env python3
"""排程與到期事項登記冊巡查（docs/knowledge/maintenance/scheduled-actions.md）。

解析登記冊中狀態為 `排定` 的 DUE-### 列，依「提醒提前(天)」與
T-30 / T-14 / T-7 / T-1 / OVERDUE 分段輸出即將到期與逾期事項；
SCH-### 定期任務只做清冊統計（實際 next/last run 以 Primary 工作站 OpenChamber 為準）。

多工作站防呆：
  - 登記冊必須宣告 `Primary 工作站：<label>`，每列必填 `執行範圍`（單機/每工作站）與
    `執行工作站`；單機列 owner 必須等於 Primary；每工作站列 owner 必須是 `各工作站`。
    只有 `SCH-###` 定期列需要對應的「工作站時段登記表」列（同排程跨工作站時段至少
    錯開 30 分鐘）；`DUE-###` 每工作站列不適用時段表。
  - `DUE-###` 的提醒提前天數必須介於 0 與 30 天（T-30 上限）；超出會驗證失敗。
  - 本機工作站標籤讀取順序：`--workstation` → `WORKSTATION_LABEL` env →
    AI-EngKit 工作站識別 `WORKSTATION_NAME`／舊版 `AGENT_ID` env →
    全域 `~/.config/opencode/workstation.env` 或 `~/.config/ai-engkit/workstation.env`
    （fallback）→ 專案 `config/workstation.env`（相容舊版）。非 Primary 時直接 skip
    （不 patrol，避免重複執行/通知）。

模式：
  (預設)          完整報告（含入口與完成標準），可加 --notify-discord
  --brief         穩定摘要供 OpenChamber check gate 使用：
                  - 有 due/overdue：每列 `DUE-###|bucket|YYYY-MM-DD|事項` 並 exit 0
                  - 無 due/overdue：不輸出、exit 1（排程 skip，不啟動模型）
                  輸出不含剩餘天數，bucket 變化（T-30→T-14→T-7→T-1→OVERDUE）才不同。
  --json          輸出 JSON。
  --today YYYY-MM-DD  指定基準日（測試用）。

Exit code: 0 正常／--brief 有 due；1 --brief 無 due 或非 Primary skip；
2 登記冊驗證失敗、缺工作站標籤、通知失敗或執行錯誤。
本腳本只唯讀解析登記冊，不修改檔案、不執行任何到期動作。
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import urllib.error
import urllib.request
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

USER_AGENT = "AI-EngKit-ScheduledRegisterCheck/1.0"
DEFAULT_REGISTER = "docs/knowledge/maintenance/scheduled-actions.md"
DATE_RE = re.compile(r"(?<!\d)(\d{4})-(\d{2})-(\d{2})(?!\d)")
ID_RE = re.compile(r"^(SCH|DUE)-\d+$")
PRIMARY_RE = re.compile(r"Primary\s*工作站[：:]\s*\**\s*`?([A-Za-z0-9_.-]+)`?")
ASSET_HEADER = r"^\s*\|[\s:|-]+\|\s*$"
ACTIVE_DUE_STATUS = {"排定", "active", "scheduled"}
ACTIVE_SCH_STATUS = {"啟用", "active", "enabled"}
SCOPE_SINGLE = "單機"
SCOPE_PER_WS = "每工作站"
ALL_SCOPES = {SCOPE_SINGLE, SCOPE_PER_WS}
PER_WS_OWNER = "各工作站"
BUCKETS = (("T-1", 1), ("T-7", 7), ("T-14", 14), ("T-30", 30))
MAX_LEAD_DAYS = max(days for _, days in BUCKETS)
MIN_SLOT_GAP_MIN = 30


class RegisterError(Exception):
    pass


class EmptyRegisterError(RegisterError):
    """Raised when a register has no SCH/DUE data rows yet (empty scaffold)."""


def _split_table_row(line: str) -> list:
    """Split a GFM table row on unescaped pipes; unescape `\\|` inside cells."""
    row = line.strip()
    if row.startswith("|"):
        row = row[1:]
    if row.endswith("|") and not row.endswith("\\|"):
        row = row[:-1]
    cells, buf = [], []
    i = 0
    while i < len(row):
        ch = row[i]
        if ch == "\\" and i + 1 < len(row) and row[i + 1] == "|":
            buf.append("|")
            i += 2
            continue
        if ch == "|":
            cells.append("".join(buf).strip())
            buf = []
            i += 1
            continue
        buf.append(ch)
        i += 1
    cells.append("".join(buf).strip())
    return cells


def _tables(text: str) -> list:
    """Extract GFM tables as (headers, rows[dict]) pairs."""
    tables = []
    lines = text.splitlines()
    i = 0
    while i < len(lines):
        head = lines[i].strip()
        if head.startswith("|") and head.endswith("|") and i + 1 < len(lines) and re.match(ASSET_HEADER, lines[i + 1]):
            headers = _split_table_row(head)
            rows = []
            j = i + 2
            while j < len(lines):
                row = lines[j].strip()
                if not (row.startswith("|") and row.endswith("|")):
                    break
                cells = _split_table_row(row)
                if len(cells) != len(headers):
                    raise RegisterError(
                        f"登記冊表格第 {j + 1} 行欄位數不符: 預期 {len(headers)}，實際 {len(cells)}"
                    )
                rows.append(dict(zip(headers, cells)))
                j += 1
            tables.append((headers, rows))
            i = j
        else:
            i += 1
    return tables


def _pick(row: dict, *keywords: str) -> str:
    for key, value in row.items():
        if any(k in key for k in keywords):
            return (value or "").strip()
    return ""


def _parse_date(cell: str) -> date | None:
    m = DATE_RE.search(cell or "")
    if not m:
        return None
    try:
        return date(int(m.group(1)), int(m.group(2)), int(m.group(3)))
    except ValueError:
        return None


def parse_register(text: str) -> tuple:
    """Return (due_rows, sch_rows, meta). Raises RegisterError if no rows found."""
    due_rows, sch_rows, slots = [], [], []
    for _headers, rows in _tables(text):
        for row in rows:
            rid = _pick(row, "ID").strip()
            if ID_RE.match(rid):
                if rid.startswith("DUE-"):
                    date_cell = _pick(row, "到期")
                    due_date = _parse_date(date_cell)
                    if due_date is None:
                        raise RegisterError(f"{rid} 到期/執行日無法解析: {date_cell!r}")
                    lead_cell = _pick(row, "提醒")
                    m = re.search(r"-?\d+", lead_cell)
                    due_rows.append(
                        {
                            "id": rid,
                            "title": _pick(row, "事項"),
                            "date": due_date,
                            "date_cell": date_cell,
                            "lead_days": int(m.group()) if m else 14,
                            "gate": _pick(row, "窗口", "gate"),
                            "entry": _pick(row, "執行入口"),
                            "done": _pick(row, "完成標準"),
                            "scope": _pick(row, "執行範圍"),
                            "owner": _pick(row, "執行工作站"),
                            "status": _pick(row, "狀態"),
                            "source": _pick(row, "關聯"),
                        }
                    )
                else:
                    sch_rows.append(
                        {
                            "id": rid,
                            "name": _pick(row, "名稱"),
                            "purpose": _pick(row, "目的"),
                            "schedule": _pick(row, "排程"),
                            "entry": _pick(row, "入口"),
                            "check": _pick(row, "check"),
                            "scope": _pick(row, "執行範圍"),
                            "owner": _pick(row, "執行工作站"),
                            "retire": _pick(row, "檢視"),
                            "status": _pick(row, "狀態"),
                            "source": _pick(row, "來源"),
                        }
                    )
                continue
            # workstation slot table rows (no ID column)
            label = _pick(row, "工作站標籤", "工作站")
            name = _pick(row, "排程名稱")
            when = _pick(row, "時段", "時間")
            if label and name and when:
                slots.append(
                    {
                        "label": label,
                        "name": name,
                        "time": when,
                        "mode": _pick(row, "模式"),
                        "date": _pick(row, "登記日期", "日期"),
                    }
                )
    if not due_rows and not sch_rows:
        raise EmptyRegisterError("登記冊中找不到 SCH-### / DUE-### 資料列")
    m = PRIMARY_RE.search(text)
    meta = {"primary": m.group(1) if m else None, "slots": slots}
    return due_rows, sch_rows, meta


def _slot_minutes(time_cell: str) -> int | None:
    m = re.search(r"(\d{1,2}):(\d{2})", time_cell or "")
    if not m:
        return None
    hh, mm = int(m.group(1)), int(m.group(2))
    if not (0 <= hh <= 23 and 0 <= mm <= 59):
        return None
    return hh * 60 + mm


def _norm_schedule_name(name: str) -> str:
    s = (name or "").replace("`", "")
    s = re.sub(r"\d{1,2}:\d{2}", "HH:mm", s)
    return re.sub(r"\s+", "", s)


def _names_match(a: str, b: str) -> bool:
    na, nb = _norm_schedule_name(a), _norm_schedule_name(b)
    return bool(na and nb and (na == nb or na in nb or nb in na))


def _fmt_minutes(minutes: int) -> str:
    return f"{minutes // 60:02d}:{minutes % 60:02d}"


def validate_register(due_rows: list, sch_rows: list, meta: dict) -> None:
    """Validate scope/owner + workstation slot table invariants; raise RegisterError on problems."""
    errors = []
    primary = meta.get("primary")
    if not primary:
        raise RegisterError("登記冊缺少 `Primary 工作站：<label>` 宣告")
    slots = meta.get("slots") or []

    for slot in slots:
        if _slot_minutes(slot.get("time", "")) is None:
            errors.append(f"工作站時段登記表 {slot.get('label')}/{slot.get('name')} 時段無法解析: {slot.get('time')!r}")

    seen = set()
    for slot in slots:
        key = (slot["label"], slot["name"])
        if key in seen:
            errors.append(f"工作站時段登記表重複列: {slot['label']}/{slot['name']}")
        seen.add(key)

    for row in sch_rows:
        rid = row["id"]
        scope = (row.get("scope") or "").strip()
        owner = (row.get("owner") or "").strip()
        if scope not in ALL_SCOPES:
            errors.append(f"{rid} 執行範圍缺少或無效: {scope!r}（須為 {SCOPE_SINGLE}/{SCOPE_PER_WS}）")
            continue
        if not owner:
            errors.append(f"{rid} 缺少 執行工作站")
            continue
        if scope == SCOPE_SINGLE:
            if owner != primary:
                errors.append(f"{rid} 單機排程 owner={owner} 必須等於 Primary 工作站 {primary}")
            continue
        if owner != PER_WS_OWNER:
            errors.append(f"{rid} 每工作站排程 owner={owner} 必須為 {PER_WS_OWNER}")
        matched = [s for s in slots if _names_match(s.get("name", ""), row.get("name", ""))]
        if not matched:
            errors.append(f"{rid} 每工作站排程缺少工作站時段登記表列: {row.get('name')!r}")
            continue
        by_label = {}
        for slot in matched:
            by_label.setdefault(slot["label"], []).append(slot)
        for label, entries in by_label.items():
            if len(entries) > 1:
                names = [entry.get("name") for entry in entries]
                errors.append(f"{rid} 工作站 {label} 重複登記此時段表排程: {names}")
        slot_times = []
        for label, entries in by_label.items():
            for slot in entries:
                minutes = _slot_minutes(slot.get("time", ""))
                if minutes is not None:
                    slot_times.append((label, minutes))
        for i in range(len(slot_times)):
            label_a, a = slot_times[i]
            for j in range(i + 1, len(slot_times)):
                label_b, b = slot_times[j]
                if label_a == label_b:
                    continue
                diff = abs(a - b)
                diff = min(diff, 24 * 60 - diff)
                if diff < MIN_SLOT_GAP_MIN:
                    errors.append(
                        f"{rid} 工作站時段 {_fmt_minutes(a)} ({label_a}) 與 {_fmt_minutes(b)} ({label_b}) 未錯開 {MIN_SLOT_GAP_MIN} 分鐘"
                    )

    for row in due_rows:
        rid = row["id"]
        scope = (row.get("scope") or "").strip()
        owner = (row.get("owner") or "").strip()
        lead = row.get("lead_days")
        if not isinstance(lead, int) or not (0 <= lead <= MAX_LEAD_DAYS):
            errors.append(f"{rid} 提醒提前(天) 必須介於 0 與 {MAX_LEAD_DAYS}: {lead!r}")
        if scope not in ALL_SCOPES:
            errors.append(f"{rid} 執行範圍缺少或無效: {scope!r}（須為 {SCOPE_SINGLE}/{SCOPE_PER_WS}）")
        elif not owner:
            errors.append(f"{rid} 缺少 執行工作站")
        elif scope == SCOPE_SINGLE:
            if owner != primary:
                errors.append(f"{rid} 單機列 owner={owner} 必須等於 Primary 工作站 {primary}")
        elif owner != PER_WS_OWNER:
            errors.append(f"{rid} 每工作站列 owner={owner} 必須為 {PER_WS_OWNER}")

    if errors:
        raise RegisterError("; ".join(errors))


def bucket_for(days_until: int) -> str | None:
    if days_until < 0:
        return "OVERDUE"
    for name, upto in BUCKETS:
        if days_until <= upto:
            return name
    return None


def collect_due(due_rows: list, today: date) -> list:
    """Active DUE rows that are overdue or within their reminder lead window."""
    items = []
    for row in due_rows:
        if (row.get("status") or "").strip() not in ACTIVE_DUE_STATUS:
            continue
        days = (row["date"] - today).days
        bucket = bucket_for(days)
        if days < 0 or (days <= row["lead_days"] and bucket is not None):
            items.append({**row, "days": days, "bucket": bucket})
    items.sort(key=lambda x: (x["date"], x["id"]))
    return items


def upcoming_beyond(due_rows: list, items: list, limit: int = 3) -> list:
    seen = {i["id"] for i in items}
    rows = [r for r in due_rows if (r.get("status") or "").strip() in ACTIVE_DUE_STATUS and r["id"] not in seen]
    rows.sort(key=lambda r: (r["date"], r["id"]))
    return rows[:limit]


def build_brief(items: list) -> str:
    return "\n".join(f"{i['id']}|{i['bucket']}|{i['date'].isoformat()}|{i['title']}" for i in items)


def build_report(due_rows: list, sch_rows: list, items: list, today: date, workstation: str = "", primary: str = "") -> str:
    active_sch = [s for s in sch_rows if (s.get("status") or "").strip() in ACTIVE_SCH_STATUS]
    active_due = [d for d in due_rows if (d.get("status") or "").strip() in ACTIVE_DUE_STATUS]
    lines = [
        f"Scheduled/Dated register — {today.isoformat()} Asia/Taipei",
        f"Workstation: {workstation or '?'} (primary={primary or '?'})",
        f"Active: SCH={len(active_sch)} DUE={len(active_due)}",
    ]
    if items:
        lines.append(f"Due within reminder window ({len(items)}):")
        for it in items:
            lines.append(
                f"  {it['id']} [{it['bucket']}] {it['date'].isoformat()} (days={it['days']}) — {it['title']}"
            )
            if it.get("entry"):
                lines.append(f"    入口: {it['entry']}")
            if it.get("done"):
                lines.append(f"    完成標準: {it['done']}")
    else:
        lines.append("Due within reminder window: none")
    nxt = upcoming_beyond(due_rows, items)
    if nxt:
        lines.append("Next outside window: " + "; ".join(f"{r['id']} {r['date'].isoformat()} {r['title']}" for r in nxt))
    return "\n".join(lines)


# Discord embed limits (Discord API: field value 1024, total embed 6000).
MAX_VISIBLE_CHARS = 1800
MAX_FIELD_CHARS = 1024
MAX_LINE_CHARS = 300


def _clip(text: str, limit: int) -> str:
    text = str(text or "")
    return text if len(text) <= limit else text[: max(0, limit - 1)] + "…"


def build_embed(items: list, today: date, timestamp: str | None = None) -> dict:
    if timestamp is None:
        timestamp = datetime.now(timezone(timedelta(hours=8))).strftime("%Y-%m-%d %H:%M:%S")
    overdue = [i for i in items if i["bucket"] in ("OVERDUE", "T-1")]
    if overdue:
        title = f"排程/到期巡查 | ATTENTION（{len(overdue)} 項逾期或 T-1）"
        color = 0xE74C3C
    elif items:
        title = f"排程/到期巡查 | 待處理事項（{len(items)} 項）"
        color = 0xE67E22
    else:
        title = "排程/到期巡查 | 無到期事項"
        color = 0x2ECC71
    lines = [
        _clip(f"{i['id']} [{i['bucket']}] {i['date'].isoformat()} — {i['title']}", MAX_LINE_CHARS)
        for i in items
    ] or ["（無）"]
    fields = [
        {"name": f"📅 Due ({len(items)})", "value": _clip("\n".join(lines), MAX_FIELD_CHARS), "inline": False},
    ]
    first = items[0] if items else None
    if first and (first.get("entry") or first.get("done")):
        detail = []
        if first.get("entry"):
            detail.append(f"入口: {first['entry']}")
        if first.get("done"):
            detail.append(f"完成標準: {first['done']}")
        fields.append({"name": f"➡️ {first['id']} 下一步", "value": _clip("\n".join(detail), MAX_FIELD_CHARS), "inline": False})
    embed = {
        "title": title,
        "description": f"📅 {today.isoformat()} | docs/knowledge/maintenance/scheduled-actions.md",
        "color": color,
        "fields": fields,
        "footer": {"text": "只提醒，不自動執行；完成後更新登記冊與 todo-tracking。"},
    }

    def visible_total() -> int:
        return (
            len(embed["title"]) + len(embed["description"]) + len(embed["footer"]["text"])
            + sum(len(f["name"]) + len(f["value"]) for f in embed["fields"])
        )

    while visible_total() > MAX_VISIBLE_CHARS:
        longest = max(fields, key=lambda f: len(f["value"]))
        if len(longest["value"]) <= 40:
            break
        excess = visible_total() - MAX_VISIBLE_CHARS
        longest["value"] = _clip(longest["value"], max(40, len(longest["value"]) - excess - 1))
    return embed


def _load_webhook() -> str:
    key = "REGISTER_DISCORD_WEBHOOK"
    for root in _repo_roots():
        path = root / "config/scheduled-register.env"
        if not path.exists():
            continue
        for line in path.read_text().splitlines():
            line = line.strip()
            if line.startswith(f"{key}="):
                value = line.partition("=")[2].strip()
                if value and "CHANGE_ME" not in value:
                    return value
    value = os.environ.get(key, "").strip()
    if value and "CHANGE_ME" not in value:
        return value
    return ""


def send_discord(webhook: str, embed: dict) -> "int | None":
    if not webhook:
        return None
    payload = json.dumps({"embeds": [embed]}, ensure_ascii=False).encode("utf-8")
    try:
        req = urllib.request.Request(
            webhook, data=payload, headers={"Content-Type": "application/json", "User-Agent": USER_AGENT}, method="POST"
        )
        with urllib.request.urlopen(req, timeout=15) as resp:
            return resp.status
    except urllib.error.HTTPError as error:
        return error.code
    except (urllib.error.URLError, TimeoutError, OSError, ValueError) as exc:
        print(f"WARN discord notify failed: {exc}", file=sys.stderr)
        return None


def _repo_roots() -> list:
    roots = [Path.cwd()]
    try:
        roots.append(Path(__file__).resolve().parent.parent)
    except OSError:
        pass
    return roots


def _default_register_path() -> Path:
    return Path(__file__).resolve().parent.parent / DEFAULT_REGISTER


def _read_label_file(path: Path) -> str:
    if not path.exists():
        return ""
    for line in path.read_text().splitlines():
        line = line.strip()
        if line.startswith("WORKSTATION_LABEL="):
            return line.partition("=")[2].strip().strip('"').strip("'")
    return ""


def _load_workstation_label(cli_value: str | None) -> str:
    if cli_value:
        return cli_value.strip()
    # Explicit override, then AI-EngKit workstation identity (WORKSTATION_NAME,
    # legacy AGENT_ID — same source as Center agent_id / SSH key naming / schedule key).
    for env_key in ("WORKSTATION_LABEL", "WORKSTATION_NAME", "AGENT_ID"):
        value = os.environ.get(env_key, "").strip()
        if value:
            return value
    # Fallback: global file (AI-EngKit persistent volume, one per workstation)
    home = Path.home()
    for global_path in (
        home / ".config/opencode/workstation.env",
        home / ".config/ai-engkit/workstation.env",
    ):
        value = _read_label_file(global_path)
        if value:
            return value
    # Legacy fallback: project-local config/workstation.env
    for root in _repo_roots():
        value = _read_label_file(root / "config/workstation.env")
        if value:
            return value
    return ""


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="Check docs/knowledge/maintenance/scheduled-actions.md due items")
    ap.add_argument("--register", default=str(_default_register_path()))
    ap.add_argument("--today", help="base date YYYY-MM-DD (tests)")
    ap.add_argument(
        "--workstation",
        help="local workstation label (default: WORKSTATION_LABEL/WORKSTATION_NAME/AGENT_ID env, "
        "~/.config/opencode/workstation.env, ~/.config/ai-engkit/workstation.env, or config/workstation.env)",
    )
    mode = ap.add_mutually_exclusive_group()
    mode.add_argument("--brief", action="store_true", help="stable due summary for OpenChamber check gate (exit 1 when nothing due / non-primary)")
    mode.add_argument("--json", action="store_true", help="emit JSON")
    ap.add_argument("--notify-discord", action="store_true")
    ap.add_argument("--force-notify", action="store_true")
    args = ap.parse_args(argv)

    try:
        today = date.fromisoformat(args.today) if args.today else date.today()
    except ValueError:
        print(f"ERROR invalid --today: {args.today}", file=sys.stderr)
        return 2
    try:
        text = Path(args.register).read_text(encoding="utf-8")
        due_rows, sch_rows, meta = parse_register(text)
        validate_register(due_rows, sch_rows, meta)
    except (OSError, RegisterError) as exc:
        print(f"ERROR register: {exc}", file=sys.stderr)
        return 2

    workstation = _load_workstation_label(args.workstation)
    if not workstation:
        print(
            "ERROR workstation label not set (use --workstation, WORKSTATION_LABEL/WORKSTATION_NAME/AGENT_ID env, "
            "~/.config/opencode/workstation.env, ~/.config/ai-engkit/workstation.env, or config/workstation.env)",
            file=sys.stderr,
        )
        return 2

    primary = meta.get("primary")
    if workstation != primary:
        if args.brief:
            return 1
        print(f"skip: workstation={workstation} != primary={primary}; register patrol runs only on primary")
        return 1

    items = collect_due(due_rows, today)

    if args.brief:
        if items:
            print(build_brief(items))
    elif args.json:
        print(json.dumps(
            {
                "today": today.isoformat(),
                "workstation": workstation,
                "primary": primary,
                "due": [
                    {
                        "id": i["id"], "title": i["title"], "date": i["date"].isoformat(),
                        "days": i["days"], "bucket": i["bucket"], "status": i["status"],
                        "scope": i.get("scope"), "owner": i.get("owner"),
                        "entry": i.get("entry"), "done": i.get("done"),
                    }
                    for i in items
                ],
                "active_sch": sum(1 for s in sch_rows if (s.get("status") or "").strip() in ACTIVE_SCH_STATUS),
                "active_due": sum(1 for d in due_rows if (d.get("status") or "").strip() in ACTIVE_DUE_STATUS),
            },
            ensure_ascii=False,
            indent=2,
        ))
    else:
        print(build_report(due_rows, sch_rows, items, today, workstation, primary or ""))

    if args.notify_discord:
        if not items and not args.force_notify:
            print("discord: skipped (no due items)", file=sys.stderr)
        else:
            webhook = _load_webhook()
            if not webhook:
                print(
                    "ERROR --notify-discord given but no webhook configured "
                    "(config/scheduled-register.env or REGISTER_DISCORD_WEBHOOK env)",
                    file=sys.stderr,
                )
                return 2
            status = send_discord(webhook, build_embed(items, today))
            print(f"discord_http_status: {status if status is not None else 'failed'}", file=sys.stderr)
            if status is None or not (200 <= status < 300):
                return 2

    if args.brief and not items:
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
