#!/usr/bin/env python3
"""Regression tests for enable-finalize-maintenance schedule tooling (offline)."""
import base64
import contextlib
import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
from datetime import date
from pathlib import Path
from unittest import mock

REPO_ROOT = Path(__file__).resolve().parents[1]
SKILL_DIR = REPO_ROOT / ".opencode/baked-skills/enable-finalize-maintenance"
sys.path.insert(0, str(SKILL_DIR))

import scheduled_register_check as reg  # noqa: E402
import workstation_schedule_audit as audit  # noqa: E402

SAMPLE = """
# Register

> **Primary 工作站：`emma`**

| ID | 名稱 / OpenChamber schedule | 目的 | 排程（Asia/Taipei） | 入口（script / 命令） | check gate / 通知 | 執行範圍 | 執行工作站 | 檢視 / 下線條件 | 狀態 | 來源 KB |
|----|------|------|------|------|------|------|------|------|------|------|
| SCH-001 | `job-a` | purpose | 每日 00:30 | `run.py` | check / Discord | 單機 | emma | retire when x | 啟用 | src |
| SCH-002 | `git sync（每日 04:00）` | sync | 每日 04:00 | prompt | check | 每工作站 | 各工作站 | — | 啟用 | src |

| ID | 事項 | 到期/執行日 | 提醒提前(天) | 窗口起始 / 驗收 gate | 執行入口（schedule + script） | 完成標準 / 證據 | 執行範圍 | 執行工作站 | 狀態 | 關聯 todo / 來源 |
|----|------|-------------|--------------|----------------------|-------------------------------|------------------|----------|------------|------|------------------|
| DUE-001 | 清理 snapshots | 2027-01-08 | 14 | gate | `cleanup.py --apply` | 剩 current | 單機 | emma | 排定 | ES-001 |
| DUE-002 | 每工作站提醒 | 2027-01-05 | 14 | — | prompt | done | 每工作站 | 各工作站 | 排定 | ES-002 |
| DUE-003 | 日期前後綴 | 約2027-01-06前 | 7 | — | manual | done | 單機 | emma | 排定 | ES-003 |

## 工作站時段登記表

| 工作站標籤 | 排程名稱 | 時段（Asia/Taipei） | 模式 | 登記日期 |
|---|---|---|---|---|
| emma | git sync | 04:00 | 完整自動同步 | 2026-12-26 |
| jade | git sync | 04:30 | 完整自動同步 | 2026-12-27 |
"""


def _write_register(tmp: str, text: str) -> str:
    path = Path(tmp) / "register.md"
    path.write_text(text, encoding="utf-8")
    return str(path)


def _b64path(path: str) -> str:
    token = base64.urlsafe_b64encode(path.encode()).decode().rstrip("=")
    return f"path_{token}.json"


def _register(primary: str, rows: list, slots: list, due_rows: list | None = None) -> str:
    sch_header = (
        "| ID | 名稱 / OpenChamber schedule | 目的 | 排程（Asia/Taipei） | 入口（script / 命令） "
        "| check gate / 通知 | 執行範圍 | 執行工作站 | 檢視 / 下線條件 | 狀態 | 來源 KB |\n"
        "|----|------|------|------|------|------|------|------|------|------|------|\n"
    )
    due_header = (
        "| ID | 事項 | 到期/執行日 | 提醒提前(天) | 窗口起始 / 驗收 gate | 執行入口（schedule + script） "
        "| 完成標準 / 證據 | 執行範圍 | 執行工作站 | 狀態 | 關聯 todo / 來源 |\n"
        "|----|------|-------------|--------------|----------------------|-------------------------------"
        "|------------------|----------|------------|------|------------------|\n"
    )
    slot_header = "| 工作站標籤 | 排程名稱 | 時段（Asia/Taipei） | 模式 | 登記日期 |\n|---|---|---|---|---|\n"
    return (
        f"> **Primary 工作站：`{primary}`**\n\n## SCH\n\n{sch_header}"
        + "\n".join(rows)
        + f"\n\n## DUE\n\n{due_header}"
        + "\n".join(due_rows or [])
        + f"\n## 工作站時段登記表\n\n{slot_header}"
        + "\n".join(slots)
        + "\n"
    )


def _sch_row(rid, name, scope, owner, status="啟用"):
    return f"| {rid} | `{name}` | p | daily | run | check | {scope} | {owner} | - | {status} | src |"


class TestRegisterParsingAndValidation(unittest.TestCase):
    def test_bad_date_and_adjacent_cjk_dates(self):
        with self.assertRaises(reg.RegisterError):
            reg.parse_register(SAMPLE.replace("| 2027-01-08 |", "| TBD |"))
        self.assertEqual(reg._parse_date("約2027-01-08"), date(2027, 1, 8))
        self.assertEqual(reg._parse_date("2027-01-08前"), date(2027, 1, 8))
        due, _, _ = reg.parse_register(SAMPLE)
        self.assertEqual(due[2]["date"], date(2027, 1, 6))

    def test_per_workstation_due_does_not_match_slot_rows(self):
        due, sch, meta = reg.parse_register(SAMPLE)
        reg.validate_register(due, sch, meta)
        # A per-workstation DUE still needs no slot-table row and must not raise
        # gap errors against unrelated schedules.
        no_slots = SAMPLE.split("## 工作站時段登記表")[0].replace("| `git sync（每日 04:00）` | sync | 每日 04:00 | prompt | check | 每工作站 | 各工作站 | — | 啟用 | src |\n", "")
        due, sch, meta = reg.parse_register(no_slots)
        reg.validate_register(due, sch, meta)

    def test_per_workstation_sch_still_requires_slot(self):
        bad = SAMPLE.replace("`git sync（每日 04:00）`", "`unknown job`")
        due, sch, meta = reg.parse_register(bad)
        with self.assertRaises(reg.RegisterError) as ctx:
            reg.validate_register(due, sch, meta)
        self.assertIn("工作站時段登記表", str(ctx.exception))

    def test_stagger_midnight_wrap_and_distinct_labels(self):
        due, sch, meta = reg.parse_register(SAMPLE.replace("| 04:30 |", "| 00:10 |"))
        # 04:00 vs 00:10 is far apart; replace 04:00 with 23:50 to test wrap.
        text = SAMPLE.replace("| 04:00 |", "| 23:50 |").replace("| 04:30 |", "| 00:10 |")
        due, sch, meta = reg.parse_register(text)
        with self.assertRaises(reg.RegisterError) as ctx:
            reg.validate_register(due, sch, meta)
        self.assertIn("未錯開", str(ctx.exception))

        dup = SAMPLE.replace(
            "| jade | git sync | 04:30 | 完整自動同步 | 2026-12-27 |",
            "| emma | git sync | 04:30 | 完整自動同步 | 2026-12-27 |",
        )
        due, sch, meta = reg.parse_register(dup)
        with self.assertRaises(reg.RegisterError) as ctx:
            reg.validate_register(due, sch, meta)
        self.assertIn("重複登記", str(ctx.exception))

    def test_lead_days_bounds_rejected(self):
        for value in ("45", "-5"):
            bad = SAMPLE.replace("| DUE-001 | 清理 snapshots | 2027-01-08 | 14 |", f"| DUE-001 | 清理 snapshots | 2027-01-08 | {value} |")
            due, sch, meta = reg.parse_register(bad)
            self.assertEqual(due[0]["lead_days"], int(value))
            with self.assertRaises(reg.RegisterError) as ctx:
                reg.validate_register(due, sch, meta)
            self.assertIn("提醒提前", str(ctx.exception))

    def test_collect_due_never_emits_none_bucket(self):
        today = date(2027, 1, 1)
        rows = [{
            "id": "DUE-001", "title": "far", "date": date(2027, 2, 10),
            "lead_days": 45, "status": "排定", "scope": "單機", "owner": "emma",
        }]
        self.assertEqual(reg.collect_due(rows, today), [])

    def test_escaped_pipe_and_malformed_row(self):
        escaped = SAMPLE.replace("清理 snapshots", "清理 a \\| b 重建")
        due, _, _ = reg.parse_register(escaped)
        self.assertEqual(due[0]["title"], "清理 a | b 重建")

        malformed = SAMPLE.replace(
            "| DUE-001 | 清理 snapshots | 2027-01-08 | 14 | gate | `cleanup.py --apply` | 剩 current | 單機 | emma | 排定 | ES-001 |",
            "| DUE-001 | 清理 snapshots | 2027-01-08 | 14 |",
        )
        with self.assertRaises(reg.RegisterError):
            reg.parse_register(malformed)

    def test_empty_register_uses_dedicated_error_type(self):
        with self.assertRaises(reg.EmptyRegisterError):
            reg.parse_register(_register("<PRIMARY>", [], []))


class TestRegisterMain(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = tmp.name
        self.path = _write_register(self.tmp, SAMPLE)

    def _run(self, argv, env=None):
        out, err = io.StringIO(), io.StringIO()
        with mock.patch.dict(os.environ, env or {}, clear=True), \
             contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = reg.main(argv)
        return code, out.getvalue(), err.getvalue()

    def test_json_with_notify_keeps_json_clean(self):
        with mock.patch.object(reg, "_load_webhook", return_value="https://example.invalid/hook"), \
             mock.patch.object(reg, "send_discord", return_value=204) as send:
            code, out, err = self._run([
                "--register", self.path, "--workstation", "emma", "--today", "2027-01-02",
                "--json", "--notify-discord",
            ])
        self.assertEqual(code, 0)
        parsed = json.loads(out)
        self.assertEqual([item["id"] for item in parsed["due"]], ["DUE-002", "DUE-003", "DUE-001"])
        self.assertIn("discord_http_status: 204", err)
        send.assert_called_once()

    def test_notify_failure_exits_nonzero(self):
        with mock.patch.object(reg, "_load_webhook", return_value="https://example.invalid/hook"), \
             mock.patch.object(reg, "send_discord", return_value=500):
            code, out, err = self._run([
                "--register", self.path, "--workstation", "emma", "--today", "2027-01-02",
                "--json", "--notify-discord",
            ])
        self.assertEqual(code, 2)
        json.loads(out)
        self.assertIn("500", err)

        with mock.patch.object(reg, "_load_webhook", return_value=""):
            code, _, err = self._run([
                "--register", self.path, "--workstation", "emma", "--today", "2027-01-02",
                "--notify-discord",
            ])
        self.assertEqual(code, 2)
        self.assertIn("no webhook configured", err)

    def test_brief_with_notify_sends_and_skips_without_due(self):
        with mock.patch.object(reg, "_load_webhook", return_value="https://example.invalid/hook"), \
             mock.patch.object(reg, "send_discord", return_value=204) as send:
            code, out, err = self._run([
                "--register", self.path, "--workstation", "emma", "--today", "2027-01-02",
                "--brief", "--notify-discord",
            ])
        self.assertEqual(code, 0)
        self.assertIn("DUE-003|T-7|2027-01-06|日期前後綴", out.splitlines())
        send.assert_called_once()

        with mock.patch.object(reg, "send_discord") as send:
            code, out, err = self._run([
                "--register", self.path, "--workstation", "emma", "--today", "2026-01-01",
                "--brief", "--notify-discord",
            ])
        self.assertEqual(code, 1)
        self.assertEqual(out, "")
        send.assert_not_called()

    def test_workstation_label_precedence(self):
        with mock.patch.dict(os.environ, {"WORKSTATION_LABEL": "lbl", "WORKSTATION_NAME": "name", "AGENT_ID": "agent"}, clear=True):
            self.assertEqual(reg._load_workstation_label(None), "lbl")
        with mock.patch.dict(os.environ, {"WORKSTATION_NAME": "name", "AGENT_ID": "agent"}, clear=True):
            self.assertEqual(reg._load_workstation_label(None), "name")
        with mock.patch.dict(os.environ, {"AGENT_ID": "agent"}, clear=True):
            self.assertEqual(reg._load_workstation_label(None), "agent")

        home = Path(self.tmp) / "home"
        (home / ".config/opencode").mkdir(parents=True)
        (home / ".config/opencode/workstation.env").write_text("WORKSTATION_LABEL=global\n", encoding="utf-8")
        with mock.patch.dict(os.environ, {"HOME": str(home)}, clear=True):
            self.assertEqual(reg._load_workstation_label(None), "global")

        home2 = Path(self.tmp) / "home2"
        (home2 / ".config/ai-engkit").mkdir(parents=True)
        (home2 / ".config/ai-engkit/workstation.env").write_text("WORKSTATION_LABEL=ai-engkit\n", encoding="utf-8")
        with mock.patch.dict(os.environ, {"HOME": str(home2)}, clear=True):
            self.assertEqual(reg._load_workstation_label(None), "ai-engkit")

        legacy_root = Path(self.tmp) / "legacy"
        (legacy_root / "config").mkdir(parents=True)
        (legacy_root / "config/workstation.env").write_text("WORKSTATION_LABEL=legacy\n", encoding="utf-8")
        empty_home = Path(self.tmp) / "emptyhome"
        empty_home.mkdir()
        old_cwd = Path.cwd()
        os.chdir(legacy_root)
        try:
            with mock.patch.dict(os.environ, {"HOME": str(empty_home)}, clear=True):
                self.assertEqual(reg._load_workstation_label(None), "legacy")
        finally:
            os.chdir(old_cwd)

    def test_webhook_is_generic_only(self):
        cfg = Path(self.tmp) / "proj"
        (cfg / "config").mkdir(parents=True)
        (cfg / "config/pvesr.env").write_text("PVESR_DISCORD_WEBHOOK=https://pve.invalid\n", encoding="utf-8")
        (cfg / "config/pbs.env").write_text("PBS_DISCORD_WEBHOOK=https://pbs.invalid\n", encoding="utf-8")
        with mock.patch.dict(os.environ, {"PVESR_DISCORD_WEBHOOK": "https://pve.invalid", "PBS_DISCORD_WEBHOOK": "https://pbs.invalid"}, clear=True), \
             mock.patch.object(reg, "_repo_roots", return_value=[cfg]):
            self.assertEqual(reg._load_webhook(), "")
        (cfg / "config/scheduled-register.env").write_text("REGISTER_DISCORD_WEBHOOK=https://reg.invalid\n", encoding="utf-8")
        with mock.patch.dict(os.environ, {}, clear=True), \
             mock.patch.object(reg, "_repo_roots", return_value=[cfg]):
            self.assertEqual(reg._load_webhook(), "https://reg.invalid")


class TestAuditTolerance(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.projects_dir = self.root / "projects"
        self.projects_dir.mkdir()

    def _project_file(self, name: str, payload, raw: bool = False):
        proj = self.root / name
        proj.mkdir(parents=True, exist_ok=True)
        pf = self.projects_dir / _b64path(str(proj))
        pf.write_text(payload if raw else json.dumps(payload), encoding="utf-8")
        return proj

    def _add_project(self, name, schedules, register_text=None):
        proj = self._project_file(name, {
            "scheduledTasks": [
                {"name": n, "enabled": enabled, "execution": {"check": c, "checkOnChange": False},
                 "schedule": s, "state": {}}
                for n, s, c, enabled in schedules
            ]
        })
        if register_text is not None:
            kb = proj / "docs/knowledge/maintenance"
            kb.mkdir(parents=True, exist_ok=True)
            (kb / "scheduled-actions.md").write_text(register_text, encoding="utf-8")
        return proj

    def _run(self, label="jade"):
        return audit.audit(audit.load_openchamber_projects(self.projects_dir), label)

    def _kinds(self, result):
        return [w["kind"] for w in result["warnings"]]

    def test_malformed_json_shapes_warn_without_crashing(self):
        self._project_file("list-root", [])
        self._project_file("scalar-root", '"nope"')
        self._project_file("bad-json", "{not json", raw=True)
        self._project_file("bad-tasks", {"scheduledTasks": "oops"})
        self._project_file("bad-entry", {
            "scheduledTasks": [{"name": "ok", "enabled": True, "schedule": {"kind": "daily", "times": ["06:00"]}}, "bad"]
        })
        result = self._run()
        self.assertIn("project_json_invalid", self._kinds(result))
        bad_entry = next(p for p in result["projects"] if p["path"].endswith("bad-entry"))
        self.assertEqual(bad_entry["schedule_count"], 1)
        self.assertIn("error", bad_entry)

    def test_slot_time_mismatch_detects_extra_and_non_daily(self):
        reg_text = _register(
            "jade",
            [_sch_row("SCH-001", "git 每日同步（每日 HH:mm）", "每工作站", "各工作站")],
            ["| jade | git 每日同步 | 06:00 | 完整自動同步 | 2026-12-30 |"],
        )
        self._add_project(
            "p1",
            [("git 每日同步（每日 06:00）", {"kind": "daily", "times": ["06:00", "07:00"]}, "true", True)],
            reg_text,
        )
        self.assertIn("slot_time_mismatch", self._kinds(self._run()))

        # A non-daily schedule cannot satisfy the daily slot-time expectation.
        self._project_file("p1", {
            "scheduledTasks": [{
                "name": "git 每日同步（每日 06:00）", "enabled": True,
                "execution": {"check": "true"}, "schedule": {"kind": "weekly", "weekdays": [1], "times": ["06:00"]},
            }]
        })
        self.assertIn("slot_time_mismatch", self._kinds(self._run()))

    def test_non_numeric_next_run_at_is_safe(self):
        self._project_file("p1", {
            "scheduledTasks": [{
                "name": "job-a", "enabled": True,
                "execution": {"check": "true"},
                "schedule": {"kind": "daily", "times": ["06:00"]},
                "state": {"nextRunAt": "tomorrow"},
            }]
        })
        result = self._run()
        self.assertEqual(result["projects"][0]["schedules"][0]["next_run"], "-")
        self.assertEqual(audit._fmt_next("tomorrow"), "-")
        self.assertEqual(audit._fmt_next(None), "-")
        self.assertEqual(audit._fmt_next(True), "-")
        self.assertEqual(audit._fmt_next(float("nan")), "-")
        self.assertEqual(audit._fmt_next(10**30), "-")
        self.assertNotEqual(audit._fmt_next(1735689600000), "-")

    def test_disabled_active_schedule_warns(self):
        reg_text = _register("jade", [_sch_row("SCH-001", "job-a", "單機", "jade")], [])
        self._add_project("p1", [("job-a", {"kind": "daily", "times": ["01:00"]}, "true", False)], reg_text)
        kinds = self._kinds(self._run())
        self.assertIn("schedule_disabled", kinds)
        self.assertNotIn("missing_local_schedule", kinds)

    def test_unconfigured_template_register_without_schedules_is_info(self):
        template = _register("<PRIMARY>", [], [])
        self._add_project("template-only", [], template)
        result = self._run()
        self.assertNotIn("register_invalid", self._kinds(result))
        self.assertIn("register_unconfigured", [i["kind"] for i in result["infos"]])
        proj = next(p for p in result["projects"] if p["path"].endswith("template-only"))
        self.assertEqual(proj["register"], {"unconfigured": True})

    def test_empty_register_still_warns_when_project_has_schedules(self):
        template = _register("<PRIMARY>", [], [])
        self._add_project(
            "has-schedule",
            [("job-a", {"kind": "daily", "times": ["01:00"]}, "true", True)],
            template,
        )
        self.assertIn("register_invalid", self._kinds(self._run()))

    def test_unconfigured_info_does_not_depend_on_error_message(self):
        template = _register("<PRIMARY>", [], [])
        self._add_project("template-msg", [], template)
        with mock.patch.object(reg, "parse_register", side_effect=reg.EmptyRegisterError("wording changed")):
            result = self._run()
        self.assertIn("register_unconfigured", [i["kind"] for i in result["infos"]])
        self.assertNotIn("register_invalid", self._kinds(result))

    def test_malformed_register_without_schedules_still_warns(self):
        bad = SAMPLE.replace("| 2027-01-08 |", "| TBD |")
        self._add_project("bad-reg", [], bad)
        self.assertIn("register_invalid", self._kinds(self._run()))

    def test_json_reports_register_summary_items_and_finding_projects(self):
        reg_text = _register(
            "jade",
            [
                _sch_row("SCH-001", "job-a", "單機", "jade", "啟用"),
                _sch_row("SCH-002", "job-b", "單機", "jade", "停用"),
            ],
            [],
            due_rows=[
                "| DUE-001 | 清理 snapshots | 2027-01-08 | 14 | gate | `cleanup.py` | done | 單機 | jade | 排定 | src |",
                "| DUE-002 | 已完成事項 | 2027-02-01 | 7 | - | manual | done | 單機 | jade | 已完成 | src |",
            ],
        )
        self._add_project(
            "p1",
            [
                ("job-a", {"kind": "daily", "times": ["00:30"]}, "true", True),
                ("remind", {"kind": "once", "date": "2027-01-08", "time": "09:00"}, "", True),
            ],
            reg_text,
        )
        result = self._run()
        proj = next(p for p in result["projects"] if p["path"].endswith("p1"))
        reg_info = proj["register"]
        self.assertEqual(reg_info["primary"], "jade")
        self.assertEqual(reg_info["sch"], 2)
        self.assertEqual(reg_info["due"], 2)
        self.assertEqual(reg_info["active_sch"], 1)
        self.assertEqual(reg_info["active_due"], 1)
        self.assertEqual([item["id"] for item in reg_info["sch_items"]], ["SCH-001", "SCH-002"])
        self.assertEqual(reg_info["sch_items"][0]["name"], "`job-a`")
        self.assertEqual([item["id"] for item in reg_info["due_items"]], ["DUE-001"])
        self.assertEqual(reg_info["due_items"][0]["date"], "2027-01-08")
        self.assertEqual(reg_info["due_items"][0]["lead_days"], 14)
        self.assertEqual({s["name"]: s["kind"] for s in proj["schedules"]}, {"job-a": "daily", "remind": "once"})
        finding = next(w for w in result["warnings"] if w["kind"] == "unregistered")
        self.assertEqual(finding["projects"], [proj["path"]])

    def test_workspace_root_includes_projects_without_openchamber_state(self):
        workspace = self.root / "workspace"
        only = workspace / "only-project"
        kb = only / "docs/knowledge/maintenance"
        kb.mkdir(parents=True)
        (kb / "scheduled-actions.md").write_text(_register("jade", [], []), encoding="utf-8")

        without = audit.load_openchamber_projects(self.projects_dir)
        self.assertNotIn(str(only), [p["path"] for p in without])
        with_ws = audit.load_openchamber_projects(self.projects_dir, workspace)
        self.assertIn(str(only), [p["path"] for p in with_ws])

        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = audit.main([
                "--projects-dir", str(self.projects_dir),
                "--workspace-root", str(workspace),
                "--workstation", "jade",
                "--json",
            ])
        self.assertEqual(code, 0)
        parsed = json.loads(out.getvalue())
        entry = next(p for p in parsed["projects"] if p["path"] == str(only))
        self.assertEqual(entry["register"], {"unconfigured": True})
        self.assertIn(
            "register_unconfigured",
            [info["kind"] for info in parsed["infos"] if str(only) in info.get("projects", [])],
        )

    def test_audit_notify_json_clean_and_failure_exit(self):
        out, err = io.StringIO(), io.StringIO()
        with mock.patch.dict(os.environ, {}, clear=True), \
             mock.patch.object(audit, "_load_webhook", return_value="https://example.invalid/hook"), \
             mock.patch.object(audit, "send_discord", return_value=204), \
             contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = audit.main(["--projects-dir", str(self.projects_dir), "--workstation", "jade", "--json", "--notify-discord"])
        self.assertEqual(code, 0)
        json.loads(out.getvalue())
        self.assertIn("discord_http_status: 204", err.getvalue())

        out, err = io.StringIO(), io.StringIO()
        with mock.patch.object(audit, "_load_webhook", return_value="https://example.invalid/hook"), \
             mock.patch.object(audit, "send_discord", return_value=None), \
             contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = audit.main(["--projects-dir", str(self.projects_dir), "--workstation", "jade", "--json", "--notify-discord"])
        self.assertEqual(code, 2)
        json.loads(out.getvalue())

        with mock.patch.object(audit, "_load_webhook", return_value=""):
            with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                code = audit.main(["--projects-dir", str(self.projects_dir), "--workstation", "jade", "--notify-discord"])
        self.assertEqual(code, 2)


class TestDogfoodingCopies(unittest.TestCase):
    def test_repo_installed_tools_match_baked_tools(self):
        for name in ("scheduled_register_check.py", "workstation_schedule_audit.py"):
            installed = REPO_ROOT / "scripts" / name
            self.assertTrue(installed.is_file(), installed)
            self.assertEqual(installed.read_bytes(), (SKILL_DIR / name).read_bytes())


class TestBootstrapAgentsRouting(unittest.TestCase):
    """The bootstrap writes/refreshes the AGENTS.md routing note that routes
    fresh sessions to scheduled-actions.md before creating schedules."""

    BEGIN = "<!-- scheduled-actions-routing -->"
    END = "<!-- /scheduled-actions-routing -->"

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.proj = self.root / "proj"
        (self.proj / "docs/knowledge").mkdir(parents=True)
        # Pre-create knowledge README so bootstrap skips auto-provisioning and
        # never reaches out to $HOME's enable-project-knowledge script.
        (self.proj / "docs/knowledge/README.md").write_text("# Knowledge\n", encoding="utf-8")
        self.home = self.root / "home"
        self.home.mkdir()
        self.bootstrap = SKILL_DIR / "bootstrap.sh"

    def _run(self, *flags):
        env = dict(os.environ)
        env["HOME"] = str(self.home)
        return subprocess.run(
            ["bash", str(self.bootstrap), *flags, str(self.proj)],
            env=env, capture_output=True, text=True, check=False,
        )

    def _markers(self):
        agents = self.proj / "AGENTS.md"
        return agents.read_text(encoding="utf-8").count(self.BEGIN), agents.read_text(encoding="utf-8").count(self.END)

    def test_fresh_install_writes_routing_note(self):
        result = self._run()
        self.assertEqual(result.returncode, 0, result.stderr)
        agents = self.proj / "AGENTS.md"
        self.assertTrue(agents.is_file())
        self.assertEqual(self._markers(), (1, 1))
        text = agents.read_text(encoding="utf-8")
        self.assertIn("docs/knowledge/maintenance/scheduled-actions.md", text)
        self.assertIn("Primary", text)
        self.assertIn("schedule.list", text)
        self.assertIn("scheduled_register_check.py", text)
        self.assertIn("workstation_schedule_audit.py", text)
        self.assertIn("至少一列", text)
        self.assertIn("exit 2", text)
        skill = (self.proj / ".opencode/skills/finalize-maintenance/SKILL.md").read_text(encoding="utf-8")
        self.assertIn("<!-- skill-version: 1.2.3 -->", skill)

    def test_rerun_is_idempotent(self):
        self.assertEqual(self._run().returncode, 0)
        second = self._run()
        self.assertEqual(second.returncode, 0)
        self.assertIn("already enabled", second.stdout)
        self.assertIn("routing note exists", second.stdout)
        self.assertEqual(self._markers(), (1, 1))

    def test_existing_agents_content_preserved_and_note_appended_once(self):
        agents = self.proj / "AGENTS.md"
        original = "# My project\n\n## Local rules\n\n- keep me\n"
        agents.write_text(original, encoding="utf-8")
        self.assertEqual(self._run().returncode, 0)
        text = agents.read_text(encoding="utf-8")
        self.assertTrue(text.startswith(original))
        self.assertEqual(self._markers(), (1, 1))
        self.assertEqual(self._run().returncode, 0)
        self.assertEqual(self._markers(), (1, 1))

    def test_force_refreshes_note_in_place_without_touching_user_content(self):
        agents = self.proj / "AGENTS.md"
        self.assertEqual(self._run().returncode, 0)
        text = agents.read_text(encoding="utf-8")
        text = text.replace("四件套", "STALE-RULE") + "\n## User notes\n\nalways keep\n"
        agents.write_text(text, encoding="utf-8")

        forced = self._run("--force")
        self.assertEqual(forced.returncode, 0, forced.stderr)
        self.assertIn("routing note refreshed", forced.stdout)
        refreshed = agents.read_text(encoding="utf-8")
        self.assertNotIn("STALE-RULE", refreshed)
        self.assertIn("四件套", refreshed)
        self.assertIn("至少一列", refreshed)
        self.assertIn("exit 2", refreshed)
        self.assertIn("## User notes\n\nalways keep", refreshed)
        self.assertEqual(self._markers(), (1, 1))

    def test_partial_or_out_of_order_markers_are_repaired_to_one_block(self):
        agents = self.proj / "AGENTS.md"
        agents.write_text(
            "# My project\n\n" + self.BEGIN + "\nSTALE-BODY\n# Tail note\n",
            encoding="utf-8",
        )
        result = self._run()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("routing note repaired", result.stdout)
        text = agents.read_text(encoding="utf-8")
        self.assertIn("# My project", text)
        self.assertIn("# Tail note", text)
        self.assertEqual(self._markers(), (1, 1))

    def test_duplicate_blocks_collapse_to_one(self):
        agents = self.proj / "AGENTS.md"
        block = self.BEGIN + "\nSTALE-BODY\n" + self.END + "\n"
        agents.write_text("# My project\n" + block + "\n## Between\n" + block, encoding="utf-8")
        result = self._run()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("routing note repaired", result.stdout)
        text = agents.read_text(encoding="utf-8")
        self.assertIn("# My project", text)
        self.assertIn("## Between", text)
        self.assertNotIn("STALE-BODY", text)
        self.assertEqual(self._markers(), (1, 1))


if __name__ == "__main__":
    unittest.main()
