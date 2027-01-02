# Cross-Workstation Standard for the Scheduled & Dated Actions Register (`scheduled-actions.md`)

## Context

- Each AI-EngKit project may have local OpenChamber schedules (`scheduledTasks` in `~/.config/openchamber/projects/path_<base64>.json`). These are **per-workstation, per-project** local state and are not committed to git; the same repository can be used from multiple workstations at once (for example four marketing hosts or two ep-design hosts).
- The `docs/knowledge/maintenance/` directory created by `enable-finalize-maintenance` is the project maintenance skill area (git-versioned). This standard adds two living documents there: `todo-tracking.md` and `scheduled-actions.md`.

## Problem

- Schedules are scattered across per-host local state. Without a single register, the same schedule gets created twice (duplicate notifications and writes), nobody recreates an owner's schedule after a host swap or container rebuild, and one-time dated items (for example post-validation cleanup, certificate or evaluation-license expiry) are forgotten.
- Different projects kept their per-workstation slot tables and stagger rules in different places (tooling docs vs maintenance directory), which drifts over time.

## Solution

1. **One register per project**, `docs/knowledge/maintenance/scheduled-actions.md`:
   - Recurring tasks `SCH-###` (with `執行範圍`, `執行工作站`, check gate/notification, and review/retire conditions).
   - Dated/one-time items `DUE-###` (due date, reminder lead days, execution entry point, completion criteria).
   - `工作站時段登記表` (workstation slot table): cross-host slots for `每工作站` `SCH` schedules (for example daily git sync), at least 30 minutes apart for the same schedule; `DUE` rows do not use the slot table.
   - `Primary 工作站` (primary workstation) with handover/retirement flow; `單機` schedules and `單機` DUE rows are created only on the primary workstation, while `每工作站` DUE rows use owner `各工作站` (due patrol and register checks still run only on the primary workstation).
2. **Workstation label**: use AI-EngKit's existing workstation identity `WORKSTATION_NAME` (legacy `AGENT_ID`; the same source as Center `agent_id`, SSH key naming, and schedule keys, stable across container recreation). By convention it is the host's SSH private key filename (`emma`, `jade`, `samma`, `shawn`, `sales`, `design`). Only when unset, use the fallback `~/.config/opencode/skills/enable-finalize-maintenance/set-workstation-label.sh <label>`, which writes `~/.config/opencode/workstation.env`. Resolution precedence: `--workstation` → `WORKSTATION_LABEL` env → `WORKSTATION_NAME` → `AGENT_ID` → global `~/.config/opencode/workstation.env` or `~/.config/ai-engkit/workstation.env` → project `config/workstation.env` (legacy). Non-primary workstations skip automatically in `scheduled_register_check.py`.
3. **Shared tools** shipped from the baked skill into project `scripts/`:
   - `scheduled_register_check.py`: validates the register (scope/owner/primary/slot stagger) and buckets DUE items (T-30/T-14/T-7/T-1/OVERDUE); `--brief` is for OpenChamber `check` + `checkOnChange`; `--notify-discord` sends once via `config/scheduled-register.env` or `REGISTER_DISCORD_WEBHOOK`.
   - `workstation_schedule_audit.py`: read-only workstation-level audit that scans all local OpenChamber project schedules and compares them with each project's register (unregistered schedules, owner mismatches, slot-time mismatches, missing check gates, cross-project time collisions). Its `--json` projection also backs the Admin Projects read-only schedule summary (active/total SCH and DUE, register items, local enabled/next-run counts, warnings); `--workspace-root` adds workspace projects that have no local OpenChamber state file.
4. **`finalize-maintenance` Step 3.5**: after each maintenance session, update `todo-tracking.md` and `scheduled-actions.md` and run `scheduled_register_check.py --brief` to validate.
5. **`AGENTS.md` routing note**: `finalize-maintenance` only triggers on maintenance wrap-up, so the bootstrap script writes a marker-managed routing note (`<!-- scheduled-actions-routing -->` … `<!-- /scheduled-actions-routing -->`) into the project-local `AGENTS.md`. Fresh sessions see it before touching schedules; existing AGENTS.md content is preserved, re-runs never duplicate it, and `--force` refreshes the block in place when the baked skill version bumps.

## Why It Works

- The register lives in git (intended to be shared across workstations), while schedules and task IDs stay local (not committed, no IDs recorded). The separation avoids overwrites and churn.
- Scope/owner plus primary workstation and label precedence keep "run once on one host" and "run on every workstation" clearly separated, and the CLI can fail closed or skip directly.
- The workstation audit adds the cross-project view that a per-project register cannot see (time collisions and unregistered schedules across projects on one host).

## Side Effects / Tradeoffs

- A workstation label must exist; without one, register checks exit 2 (fail-closed) instead of running on the wrong host.
- The `scheduled-actions.md` template must have primary/column data filled in before validation passes; new projects have an empty table until the first time-bound item appears.
- Schedules still need to be confirmed locally with `schedule.list`; a register row does not mean the local task is enabled (the audit catches that).
- A project with no OpenChamber schedules whose register is still the empty template is reported as an informational `register_unconfigured` finding instead of a `register_invalid` audit warning (this keeps repos dogfooding the scaffold from showing a false warning); a project with schedules still requires a valid register.
- Auto-upgrade overwrites only `SKILL.md` and the shared tools (`scripts/scheduled_register_check.py`, `scripts/workstation_schedule_audit.py`), and appends/refreshes the marker-managed routing block in `AGENTS.md` (other AGENTS.md content untouched); `todo-tracking.md` and `scheduled-actions.md` are maintained by the project and never overwritten. Admin project Maintenance disable removes the generated skill, shared tools, and routing block (deleting `AGENTS.md` when emptied) while preserving `docs/knowledge/maintenance/`; re-enable regenerates them.
- The Admin Projects page shows a read-only per-project schedule summary from the workstation audit (counts, register state, pending DUE, local enabled/next run, warnings) plus a schedule filter; it never exposes schedule prompts or schedule mutation controls.

## Operational runbook — post-upgrade convergence on multi-workstation repos

When the baked `finalize-maintenance` skill version bumps, every workstation's container start runs `bootstrap.sh --force` for each project that has the generated skill. That rewrites tracked generated files in each clone (`.opencode/skills/finalize-maintenance/SKILL.md`, `scripts/scheduled_register_check.py`, `scripts/workstation_schedule_audit.py`, and the `AGENTS.md` routing block), leaving each clone dirty with the same changes. On a repo used from several workstations (for example marketing on four hosts or ep-design on two), letting each host's daily git-sync commit and push that dirty state creates different commits for identical content and leaves branches diverged; the git-sync task stops on divergence.

Converge the generated changes from one authoritative clone before the other hosts' git-sync schedules run:

1. **Pick one authoritative clone** (normally the Primary workstation's clone), verify the generated files match the baked skill version (`bootstrap.sh --force <project>` if needed), inspect `git status --short`, and commit only the generated files:
   ```bash
   git add .opencode/skills/finalize-maintenance/SKILL.md \
     scripts/scheduled_register_check.py scripts/workstation_schedule_audit.py \
     AGENTS.md
   git commit -m "chore(maintenance): 對齊 AI-EngKit <version> finalize-maintenance <skill-version> 與 routing note"
   git push origin <default-branch>
   ```
   Never include unrelated local WIP in this commit.
2. **Align every other clone of the same repo** after confirming its dirty files are only the same auto-upgrade-generated files:
   ```bash
   git fetch origin
   git reset --hard origin/<default-branch>
   ```
   Do not let each workstation create its own commit for the same generated change. If a clone also has unrelated local work, preserve it first (backup branch and/or tar snapshot, or `git stash -u`), then align only after confirming no non-generated change would be lost.
3. **Verify**: generated files are clean on all clones, project skill/tool versions match, and on the Primary run `python3 scripts/workstation_schedule_audit.py` (expect 0 warnings; `register_unconfigured` on schedule-less template projects is info only).
4. **If daily git-sync already diverged**: stop automatic syncing on the affected hosts, keep a backup branch at each local commit, recreate the generated commit on the authoritative clone on top of the reconciled `origin/<branch>` (or reset there and re-apply the generated files), push, then reset the other clones to the pushed commit.

## Evidence

- Everplast-IT: 12 SCH + 9 DUE, primary=`emma`, weekly Monday 08:30 `scheduled-register-check-weekly`; audit reported 0 warnings.
- Backfill across marketing / ep-design / ep-design-ai-srv / 3dp-everplast: checked hosts `jade` / `samma` / `shawn` / `sales` / `design`; all schedules registered and slot tables consolidated into each project's `scheduled-actions.md`; workstation audit reported 0 warnings.
- `test/test-maintenance-schedule-tools.py` covers register parsing/validation, due buckets, malformed OpenChamber state, slot-time comparison, disabled schedules, and notification error handling.

## Related Files

- `.opencode/baked-skills/enable-finalize-maintenance/bootstrap.sh`
- `.opencode/baked-skills/enable-finalize-maintenance/scheduled_register_check.py`
- `.opencode/baked-skills/enable-finalize-maintenance/workstation_schedule_audit.py`
- `.opencode/baked-skills/enable-finalize-maintenance/set-workstation-label.sh`
- `test/test-maintenance-schedule-tools.py`
- `src/admin/lib/schedule-status.ts` — Admin read-only schedule probe and projection
- `src/admin/static/projects-page.js` — Projects schedule badge, drawer section, and filter

## Tags

`maintenance`, `openchamber`, `schedule`, `multi-workstation`, `register`, `baked-skill`
