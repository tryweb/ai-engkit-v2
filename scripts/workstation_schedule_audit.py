#!/usr/bin/env python3
"""工作站層級排程稽核（AI-EngKit 容器內，唯讀）。

掃描本機 OpenChamber 全部專案的本地排程狀態
（`~/.config/openchamber/projects/path_*.json` 內的 `scheduledTasks`），
並與各專案 `docs/knowledge/maintenance/scheduled-actions.md` 登記冊比對，
輸出跨專案的工作站層級稽核：

  - 未登錄排程（專案有排程但沒有 register，或排程名稱不在 SCH 列）
  - scope/owner 不符（單機排程出現在非 owner 工作站；owner=本機卻缺少排程）
  - 每工作站排程未在時段表登錄本機標籤，或實際時間與登記時段不符
  - register 驗證失敗（scope/owner、時段錯開等，沿用 scheduled_register_check 規則）
  - 無 check gate 的排程（提示）
  - 同機跨專案每日排程時段過近（<30 分鐘）

工作站標籤讀取順序沿用 scheduled_register_check：
  `--workstation` → `WORKSTATION_LABEL` → `WORKSTATION_NAME`（舊版 `AGENT_ID`）
  → `~/.config/opencode/workstation.env` → `~/.config/ai-engkit/workstation.env`
  → 專案 `config/workstation.env`（相容）。

Usage:
  python3 scripts/workstation_schedule_audit.py [--projects-dir DIR] [--workspace-root DIR] [--workstation LABEL] [--json]

Exit code: 0 = 無 warning、1 = 有 warning、2 = 執行錯誤（含通知失敗）。
本腳本唯讀，不修改任何檔案或排程。
"""
from __future__ import annotations

import argparse
import base64
import json
import os
import re
import sys
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

try:
    import scheduled_register_check as reg
except ImportError:  # running from another cwd
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import scheduled_register_check as reg

DEFAULT_PROJECTS_DIR = Path.home() / ".config/openchamber/projects"
USER_AGENT = "AI-EngKit-WorkstationScheduleAudit/1.0"
MIN_GAP_MIN = reg.MIN_SLOT_GAP_MIN


def _decode_project_path(filename: str) -> str:
    token = filename
    if token.startswith("path_"):
        token = token[5:]
    if token.endswith(".json"):
        token = token[:-5]
    token = token.replace("-", "+").replace("_", "/")
    token += "=" * ((4 - len(token) % 4) % 4)
    try:
        return base64.b64decode(token).decode()
    except Exception:
        return "?"


def _norm_name(name: str) -> str:
    s = (name or "").replace("`", "").strip()
    s = re.sub(r"\d{1,2}:\d{2}", "HH:mm", s)
    return re.sub(r"\s+", "", s)


def name_matches(schedule_name: str, register_name: str) -> bool:
    a, b = _norm_name(schedule_name), _norm_name(register_name)
    if not a or not b:
        return False
    return a == b or a in b or b in a


def _as_list(value) -> list:
    return value if isinstance(value, list) else []


def _sched_summary(schedule: dict) -> str:
    kind = schedule.get("kind")
    if kind == "daily":
        return "daily " + ",".join(str(t) for t in _as_list(schedule.get("times")))
    if kind == "weekly":
        return (
            "weekly "
            + ",".join(str(w) for w in _as_list(schedule.get("weekdays")))
            + " "
            + ",".join(str(t) for t in _as_list(schedule.get("times")))
        )
    if kind == "cron":
        return "cron " + str(schedule.get("cron") or "")
    if kind == "once":
        return "once " + str(schedule.get("date") or "") + " " + str(schedule.get("time") or "")
    return str(kind)


def _daily_minutes(schedule: dict) -> list:
    if not isinstance(schedule, dict) or schedule.get("kind") != "daily":
        return []
    out = []
    for t in _as_list(schedule.get("times")):
        m = re.match(r"^(\d{1,2}):(\d{2})$", str(t))
        if m:
            hh, mm = int(m.group(1)), int(m.group(2))
            if 0 <= hh <= 23 and 0 <= mm <= 59:
                out.append(hh * 60 + mm)
    return out


def load_openchamber_projects(projects_dir: Path, workspace_root: Path | None = None) -> list:
    projects = []
    project_files = sorted(projects_dir.glob("path_*.json")) if projects_dir.is_dir() else []
    for pf in project_files:
        path = _decode_project_path(pf.name)
        exists = Path(path).is_dir()
        try:
            data = json.loads(pf.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            projects.append({"path": path, "exists": exists, "error": f"讀取/解析失敗: {exc}", "schedules": []})
            continue
        if not isinstance(data, dict):
            projects.append({
                "path": path, "exists": exists,
                "error": f"JSON 根值不是物件: {type(data).__name__}", "schedules": [],
            })
            continue
        raw_tasks = data.get("scheduledTasks", [])
        if raw_tasks is None:
            raw_tasks = []
        if not isinstance(raw_tasks, list):
            projects.append({
                "path": path, "exists": exists,
                "error": f"scheduledTasks 不是陣列: {type(raw_tasks).__name__}", "schedules": [],
            })
            continue
        schedules = []
        malformed = 0
        for t in raw_tasks:
            if not isinstance(t, dict):
                malformed += 1
                continue
            ex = t.get("execution") or {}
            if not isinstance(ex, dict):
                ex = {}
            st = t.get("state") or {}
            if not isinstance(st, dict):
                st = {}
            sched = t.get("schedule") or {}
            if not isinstance(sched, dict):
                sched = {}
            schedules.append(
                {
                    "name": t.get("name") or "",
                    "enabled": bool(t.get("enabled")),
                    "schedule": sched,
                    "kind": sched.get("kind") or "unknown",
                    "summary": _sched_summary(sched),
                    "has_check": bool(ex.get("check")),
                    "check_on_change": bool(ex.get("checkOnChange")),
                    "last_status": st.get("lastStatus"),
                    "next_run": st.get("nextRunAt"),
                }
            )
        entry = {"path": path, "exists": exists, "schedules": schedules}
        if malformed:
            entry["error"] = f"{malformed} 筆 scheduledTasks 不是物件，已略過"
        projects.append(entry)
    if workspace_root is not None and workspace_root.is_dir():
        known = {p["path"] for p in projects}
        for child in sorted(workspace_root.iterdir(), key=lambda item: item.name):
            if child.name.startswith(".") or not child.is_dir():
                continue
            path = str(child)
            if path in known:
                continue
            projects.append({"path": path, "exists": True, "schedules": []})
    return projects


def _fmt_next(ms) -> str:
    if isinstance(ms, bool) or not isinstance(ms, (int, float)) or not ms:
        return "-"
    try:
        return datetime.fromtimestamp(ms / 1000, timezone(timedelta(hours=8))).strftime("%Y-%m-%d %H:%M")
    except (OverflowError, OSError, ValueError):
        return "-"


def _register_summary(due_rows: list, sch_rows: list, meta: dict) -> dict:
    """Stable register projection for the Admin UI (no secrets, no raw cells)."""
    active_sch = [r for r in sch_rows if (r.get("status") or "").strip() in reg.ACTIVE_SCH_STATUS]
    active_due = [r for r in due_rows if (r.get("status") or "").strip() in reg.ACTIVE_DUE_STATUS]
    active_due.sort(key=lambda r: (r["date"], r["id"]))
    return {
        "primary": meta.get("primary"),
        "sch": len(sch_rows),
        "due": len(due_rows),
        "active_sch": len(active_sch),
        "active_due": len(active_due),
        "sch_items": [
            {
                "id": r["id"],
                "name": r.get("name") or "",
                "schedule": r.get("schedule") or "",
                "scope": r.get("scope") or "",
                "owner": r.get("owner") or "",
                "status": r.get("status") or "",
            }
            for r in sch_rows
        ],
        "due_items": [
            {
                "id": r["id"],
                "title": r.get("title") or "",
                "date": r["date"].isoformat(),
                "lead_days": r.get("lead_days"),
                "scope": r.get("scope") or "",
                "owner": r.get("owner") or "",
                "status": r.get("status") or "",
            }
            for r in active_due
        ],
    }


def audit(projects: list, label: str) -> dict:
    findings = []
    infos = []
    project_reports = []

    def add(kind, project, message, severity="warning", projects=None):
        entry = {
            "kind": kind,
            "project": project,
            "projects": list(projects) if projects is not None else [str(project)],
            "message": message,
        }
        (findings if severity == "warning" else infos).append(entry)

    daily_times = []  # (project, name, minutes)

    for p in projects:
        path = p["path"]
        scheds = p.get("schedules", [])
        if not scheds and not p.get("exists"):
            continue
        report = {
            "path": path,
            "schedule_count": len(scheds),
            "register": None,
            "schedules": [
                {
                    "name": s["name"],
                    "summary": s["summary"],
                    "kind": s.get("kind") or "unknown",
                    "enabled": s["enabled"],
                    "has_check": s["has_check"],
                    "next_run": _fmt_next(s["next_run"]),
                }
                for s in scheds
            ],
        }
        if p.get("error"):
            add("project_json_invalid", path, f"OpenChamber 專案檔異常: {p['error']}")
            report["error"] = p["error"]
        reg_path = Path(path) / "docs/knowledge/maintenance/scheduled-actions.md"
        due_rows, sch_rows, meta = [], [], {"primary": None, "slots": []}
        register_ok = False
        if scheds and not reg_path.exists():
            add("no_register", path, "專案有排程但沒有 docs/knowledge/maintenance/scheduled-actions.md")
        if reg_path.exists():
            try:
                due_rows, sch_rows, meta = reg.parse_register(reg_path.read_text(encoding="utf-8"))
                reg.validate_register(due_rows, sch_rows, meta)
                register_ok = True
                report["register"] = _register_summary(due_rows, sch_rows, meta)
            except (OSError, reg.RegisterError) as exc:
                # A project with no OpenChamber schedules that still ships the
                # empty register template (for example an upstream repo
                # dogfooding the scaffold) is unconfigured, not broken.
                if not scheds and isinstance(exc, reg.EmptyRegisterError):
                    add(
                        "register_unconfigured",
                        path,
                        "專案尚無排程，登記冊仍是空白模板（尚未填寫 Primary 或 SCH/DUE 列）",
                        severity="info",
                    )
                    report["register"] = {"unconfigured": True}
                else:
                    add("register_invalid", path, f"登記冊驗證失敗: {exc}")
                    report["register"] = {"error": str(exc)}

        def due_match(schedule_name: str):
            ns = _norm_name(schedule_name)
            if not ns:
                return None
            for d in due_rows:
                blob = _norm_name(" ".join(str(v) for v in d.values() if isinstance(v, str)))
                if ns in blob:
                    return d["id"]
            return None

        matched_ids = set()
        for s in scheds:
            if s["enabled"]:
                for m in _daily_minutes(s["schedule"]):
                    daily_times.append((path, s["name"], m, "git 同步" in s["name"] or "git" in s["name"].lower()))
            if not register_ok:
                continue
            row = next((r for r in sch_rows if name_matches(s["name"], r.get("name", ""))), None)
            if row is None:
                due_id = due_match(s["name"]) if s["enabled"] else None
                if due_id:
                    matched_ids.add(due_id)
                    continue
                if not s["enabled"]:
                    add("disabled_unregistered", path, f"停用排程未登錄（僅供參考）：「{s['name']}」({s['summary']})", severity="info")
                    continue
                add("unregistered", path, f"排程「{s['name']}」({s['summary']}) 未登錄於 register SCH 表")
                continue
            matched_ids.add(row["id"])
            if not s["enabled"]:
                if (row.get("status") or "").strip() in reg.ACTIVE_SCH_STATUS:
                    add("schedule_disabled", path, f"{row['id']} 在 register 為啟用，但本機排程為停用：{s['name']}")
                continue
            scope, owner = (row.get("scope") or "").strip(), (row.get("owner") or "").strip()
            if scope == reg.SCOPE_SINGLE:
                if owner != label:
                    add("owner_mismatch", path, f"{row['id']} 為單機排程 owner={owner}，但出現在工作站 {label}：{s['name']}")
            elif scope == reg.SCOPE_PER_WS:
                slots = [sl for sl in (meta.get("slots") or []) if name_matches(s["name"], sl.get("name", ""))]
                mine = [sl for sl in slots if sl.get("label") == label]
                if not mine:
                    add("per_workstation_not_registered", path, f"{row['id']} 是每工作站排程，但工作站 {label} 未在時段表登錄：{s['name']}")
                else:
                    expected = {reg._slot_minutes(sl["time"]) for sl in mine if reg._slot_minutes(sl["time"]) is not None}
                    actual = set(_daily_minutes(s["schedule"]))
                    if expected != actual:
                        expected_s = [reg._fmt_minutes(t) for t in sorted(expected)]
                        actual_s = [reg._fmt_minutes(t) for t in sorted(actual)]
                        add(
                            "slot_time_mismatch",
                            path,
                            f"{row['id']} 時段表={expected_s} vs 本機排程={actual_s}：{s['name']}",
                        )
            if not s["has_check"]:
                add("no_check_gate", path, f"排程無 check gate：{s['name']} ({s['summary']})", severity="info")

        if register_ok:
            active_sch = [r for r in sch_rows if (r.get("status") or "").strip() in reg.ACTIVE_SCH_STATUS]
            for row in active_sch:
                if row["id"] in matched_ids:
                    continue
                scope, owner = row.get("scope", "").strip(), row.get("owner", "").strip()
                if scope == reg.SCOPE_SINGLE and owner == label:
                    add("missing_local_schedule", path, f"{row['id']}（單機 owner={owner}）在此工作站缺少排程：{row.get('name')}")
                elif scope == reg.SCOPE_PER_WS:
                    slots = [sl for sl in (meta.get("slots") or []) if name_matches(row.get("name", ""), sl.get("name", ""))]
                    if any(sl.get("label") == label for sl in slots):
                        add("missing_local_schedule", path, f"{row['id']}（每工作站，工作站 {label} 已登錄時段）缺少排程：{row.get('name')}")
        project_reports.append(report)

    # 同機每日排程時段碰撞：git 同步（跨專案）視為 warning；其他僅 info
    daily_times.sort(key=lambda x: x[2])
    for i in range(len(daily_times)):
        for j in range(i + 1, len(daily_times)):
            p1, n1, m1, g1 = daily_times[i]
            p2, n2, m2, g2 = daily_times[j]
            if m2 - m1 >= MIN_GAP_MIN:
                break
            if p1 == p2 and n1 == n2:
                continue
            msg = (
                f"每日排程時段相距 <{MIN_GAP_MIN} 分鐘：{m1 // 60:02d}:{m1 % 60:02d} "
                f"{Path(p1).name}「{n1}」 vs {m2 // 60:02d}:{m2 % 60:02d} {Path(p2).name}「{n2}」"
            )
            if g1 and g2 and p1 != p2:
                add("git_sync_collision", f"{p1} / {p2}", msg, projects=[p1, p2])
            else:
                add("time_overlap_info", f"{p1} / {p2}", msg, severity="info", projects=[p1, p2])

    return {"workstation": label, "projects": project_reports, "warnings": findings, "infos": infos}


def build_embed(result: dict, timestamp: str | None = None) -> dict:
    if timestamp is None:
        timestamp = datetime.now(timezone(timedelta(hours=8))).strftime("%Y-%m-%d %H:%M:%S")
    warnings = result["warnings"]
    color = 0xE74C3C if warnings else 0x2ECC71
    lines = [f"⚠ {w['kind']} | {Path(w['project']).name if '/' in w['project'] else w['project']}: {w['message']}" for w in warnings] or ["（無 warning）"]
    embed = {
        "title": f"工作站排程稽核 | {result['workstation']} | " + (f"{len(warnings)} warnings" if warnings else "OK"),
        "description": f"📅 {timestamp} | {len(result['projects'])} projects",
        "color": color,
        "fields": [
            {"name": f"⚠️ Warnings ({len(warnings)})", "value": "\n".join(lines)[:1024], "inline": False},
        ],
        "footer": {"text": "唯讀稽核：OpenChamber 本地排程 vs 各專案 scheduled-actions.md"},
    }
    return embed


def _load_webhook(script_dir: Path) -> str:
    key = "REGISTER_DISCORD_WEBHOOK"
    roots = [Path.cwd(), script_dir.parent]
    for root in roots:
        path = root / "config/scheduled-register.env"
        if not path.exists():
            continue
        for line in path.read_text().splitlines():
            line = line.strip()
            if line.startswith(f"{key}="):
                v = line.partition("=")[2].strip()
                if v and "CHANGE_ME" not in v:
                    return v
    v = os.environ.get(key, "").strip()
    if v and "CHANGE_ME" not in v:
        return v
    return ""


def send_discord(webhook: str, embed: dict) -> "int | None":
    if not webhook:
        return None
    payload = json.dumps({"embeds": [embed]}, ensure_ascii=False).encode("utf-8")
    try:
        req = urllib.request.Request(webhook, data=payload, headers={"Content-Type": "application/json", "User-Agent": USER_AGENT}, method="POST")
        with urllib.request.urlopen(req, timeout=15) as resp:
            return resp.status
    except urllib.error.HTTPError as e:
        return e.code
    except (urllib.error.URLError, TimeoutError, OSError, ValueError) as exc:
        print(f"WARN discord notify failed: {exc}", file=sys.stderr)
        return None


def _register_brief(register) -> str:
    if not isinstance(register, dict):
        return str(register)
    if register.get("unconfigured"):
        return "unconfigured"
    if "error" in register:
        return f"invalid: {register['error']}"
    if "sch" in register:
        active_sch = register.get("active_sch", register.get("sch"))
        active_due = register.get("active_due", register.get("due"))
        return f"primary={register.get('primary')} sch={active_sch}/{register.get('sch')} due={active_due}/{register.get('due')}"
    return str(register)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="Workstation-level OpenChamber schedule audit (read-only)")
    ap.add_argument("--projects-dir", default=str(DEFAULT_PROJECTS_DIR))
    ap.add_argument("--workspace-root", help="also include workspace project directories that have no local OpenChamber state file")
    ap.add_argument("--workstation", help="override workstation label")
    ap.add_argument("--json", action="store_true")
    ap.add_argument("--notify-discord", action="store_true")
    ap.add_argument("--all-infos", action="store_true", help="also print info findings (no check gate etc.)")
    args = ap.parse_args(argv)

    label = reg._load_workstation_label(args.workstation)
    if not label:
        print(
            "ERROR workstation label not set (--workstation, WORKSTATION_LABEL/WORKSTATION_NAME/AGENT_ID env, "
            "~/.config/opencode/workstation.env, ~/.config/ai-engkit/workstation.env, or config/workstation.env)",
            file=sys.stderr,
        )
        return 2
    projects_dir = Path(args.projects_dir)
    workspace_root = Path(args.workspace_root) if args.workspace_root else None
    projects = load_openchamber_projects(projects_dir, workspace_root)
    result = audit(projects, label)

    if args.json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
    else:
        print(f"Workstation schedule audit — {label} ({datetime.now(timezone(timedelta(hours=8))).strftime('%Y-%m-%d %H:%M')} Asia/Taipei)")
        print(f"Projects scanned: {len(result['projects'])}")
        for p in result["projects"]:
            reg_info = p.get("register")
            reg_s = f"register={_register_brief(reg_info)}" if reg_info else "register=MISSING"
            print(f"  {p['path']}: schedules={p['schedule_count']} {reg_s}")
            for s in p["schedules"]:
                print(f"    - {s['name']} | {s['summary']} | enabled={s['enabled']} check={s['has_check']} next={s['next_run']}")
        print(f"WARNINGS ({len(result['warnings'])}):")
        for w in result["warnings"]:
            print(f"  [{w['kind']}] {w['project']}: {w['message']}")
        if not result["warnings"]:
            print("  (none)")
        if args.all_infos and result["infos"]:
            print(f"INFOS ({len(result['infos'])}):")
            for i in result["infos"]:
                print(f"  [{i['kind']}] {i['project']}: {i['message']}")

    if args.notify_discord:
        webhook = _load_webhook(Path(__file__).resolve().parent)
        if not webhook:
            print(
                "ERROR --notify-discord given but no webhook configured "
                "(config/scheduled-register.env or REGISTER_DISCORD_WEBHOOK env)",
                file=sys.stderr,
            )
            return 2
        status = send_discord(webhook, build_embed(result))
        print(f"discord_http_status: {status if status is not None else 'failed'}", file=sys.stderr)
        if status is None or not (200 <= status < 300):
            return 2
    return 1 if result["warnings"] else 0


if __name__ == "__main__":
    raise SystemExit(main())
