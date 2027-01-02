---
name: enable-finalize-maintenance
description: Bootstrap docs/knowledge/maintenance/ scaffold with report template, index, and project-local finalize-maintenance skill. Idempotent — delegates to a deterministic shell script.
---

# Enable Finalize Maintenance

Bootstraps `docs/knowledge/maintenance/` directory structure with report
template, index README, and `.opencode/skills/finalize-maintenance/SKILL.md`
into a target project.

Delegates all file creation to a deterministic script — no inline copy-paste.

## Triggers

- "Enable maintenance reports"
- "Enable finalize maintenance"
- "Bootstrap maintenance workflow"
- "Initialize maintenance reports"
- "為這個專案啟用維護報告"
- "啟用維護完成標準作業"

---

## Goal

The finished project will contain:

```
<project-root>/
├── .opencode/
│   └── skills/
│       └── finalize-maintenance/
│           └── SKILL.md
├── scripts/
│   ├── scheduled_register_check.py   # register validation + due patrol
│   └── workstation_schedule_audit.py # workstation-level schedule audit
├── AGENTS.md                         # routing note appended (or created)
└── docs/
    └── knowledge/
        └── maintenance/
            ├── README.md
            ├── _template.md
            ├── todo-tracking.md          # active todo list
            └── scheduled-actions.md      # schedules + dated actions register
```

All files are created **only if they don't exist**. Existing content is never overwritten;
the sole exception is the marker-managed `AGENTS.md` routing note, which `--force` refreshes in place.

The bootstrap script lives at:

```
~/.config/opencode/skills/enable-finalize-maintenance/bootstrap.sh
```

---

## Prerequisites

Before bootstrapping, the target project should already have the
`enable-project-knowledge` baked-skill enabled (so `docs/knowledge/`
and `.opencode/skills/knowledge-capture/SKILL.md` exist).

If not, run `enable-project-knowledge` first:

```bash
bash ~/.config/opencode/skills/enable-project-knowledge/bootstrap.sh <project-root>
```


### Maintenance schedule register & workstation identity

Projects with time-bound work use two additional files under `docs/knowledge/maintenance/`:

- `todo-tracking.md` — active follow-up list (from report "防止再發建議").
- `scheduled-actions.md` — single source of truth for recurring schedules (`SCH-###`) and dated/one-time items (`DUE-###`), including **執行範圍** (`單機` / `每工作站`), **執行工作站** (owner), the per-workstation slot table (required for `每工作站` `SCH` rows, at least 30 minutes apart for the same schedule; `每工作站` `DUE` rows use owner `各工作站` and need no slot-table row), and the Primary workstation handover flow.

Workstation identity for multi-workstation projects (AI-EngKit runs per-workstation OpenChamber state): use the existing AI-EngKit workstation identity `WORKSTATION_NAME` (legacy `AGENT_ID`, same source as Center agent_id / SSH key naming / schedule key; usually the SSH private key filename such as `emma`, `jade`, `samma`, `shawn`, `sales`, `design`). If unset, set the fallback global label file once per workstation:

```bash
~/.config/opencode/skills/enable-finalize-maintenance/set-workstation-label.sh <label>
# writes ~/.config/opencode/workstation.env: WORKSTATION_LABEL=<label>
```

`scripts/scheduled_register_check.py` reads `--workstation` → `WORKSTATION_LABEL` env → AI-EngKit `WORKSTATION_NAME`/`AGENT_ID` env → `~/.config/opencode/workstation.env` (fallback) → `config/workstation.env` (legacy); non-Primary workstations skip automatically. `scripts/workstation_schedule_audit.py` is the read-only workstation-level audit across all OpenChamber projects on the host; a project with no OpenChamber schedules whose register is still the empty template is reported as informational `register_unconfigured`, not `register_invalid` (projects with schedules still require a valid register).

### AGENTS.md routing note

`finalize-maintenance` triggers only on maintenance wrap-up, so the bootstrap script also writes a routing note into the **project-local** `AGENTS.md` (never the shared template):

- Wrapped in `<!-- scheduled-actions-routing -->` … `<!-- /scheduled-actions-routing -->` markers; created when `AGENTS.md` is missing or empty, appended when the file has other content, and refreshed in place on `--force` without touching other content. Partial, duplicated, or out-of-order marker blocks are repaired to a single block.
- Tells every fresh session to read `docs/knowledge/maintenance/scheduled-actions.md` and follow the four-piece standard before creating, changing, or disabling any OpenChamber schedule or host-cron time-bound job (primary-only `單機`/`DUE`, per-workstation slot table, `schedule.list` task IDs, no secrets in prompts, post-change validation). It also notes that a fresh scaffold must fill `Primary 工作站` and register at least one `SCH`/`DUE` row before validating, because an empty register exits 2.
- Because auto-upgrade runs `bootstrap.sh --force`, a version bump refreshes the routing note in existing projects together with the skill and tools.
- Admin project Maintenance disable removes the generated project skill, shared schedule tools, and routing block while preserving `docs/knowledge/maintenance/` user content; re-running this bootstrap regenerates the removed artifacts.
- **Multi-workstation repos**: auto-upgrade dirties the same tracked generated files in every clone after a skill version bump. Converge from one authoritative clone (commit/push the generated files there, then `git fetch && git reset --hard origin/<default-branch>` on the other clones after confirming only generated files are dirty) before the other hosts' daily git-sync schedules run; see the `scheduled-actions-register` pattern doc for the full runbook.

---

## Step 1 — Determine Project Root

If inside a git repository:

```bash
git rev-parse --show-toplevel
```

If not inside a git repo, ask the user to confirm the intended project
directory. Do not guess.

---

## Step 2 — Check if Already Enabled

If `<project-root>/.opencode/skills/finalize-maintenance/SKILL.md` **and**
`<project-root>/docs/knowledge/maintenance/README.md` both exist, report:

> Maintenance workflow already enabled for this project. Nothing changed.

and stop.

If only one of the two markers exists (partial setup), proceed — the script
handles it safely.

---

## Step 3 — Run Bootstrap Script

```bash
bash ~/.config/opencode/skills/enable-finalize-maintenance/bootstrap.sh <project-root>
```

The script is idempotent, writes files only when they don't exist, and outputs
a structured summary.

---

## Step 4 — Report Results

Relay the bootstrap script's output to the user. The script will report each
path as `created` or `skipped (exists)`.

If all items were `skipped (exists)`, also say:
"Maintenance workflow already enabled. Nothing changed."

**Note:** The `finalize-maintenance` project-local skill is now available
in the target project at `.opencode/skills/finalize-maintenance/SKILL.md`.
The global `finalize-maintenance` skill is also available system-wide:

```bash
ls ~/.config/opencode/skills/finalize-maintenance/SKILL.md
```

---

## Rules

- Never overwrite an existing file.
- Never create files outside the detected project root.
- If git root detection fails and the user doesn't confirm a directory, stop.
- Do not create `.gitkeep` files in empty directories; let them be truly empty.
- Do not modify or inline the script's file contents into SKILL.md — only the script is authoritative.
