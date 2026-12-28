# Design

## Context

See proposal.md — Why. Current state that shapes the design:

- `.opencode/scripts/check-versions.sh` (623 lines) is the canonical checker for local use (`check`, `outdated`, `json`) and supports `CHECK_V2_LINE=1` plus `--apt`, `--snapshot`, `--snapshot-save`. It resolves pins from the Dockerfile (V2 effective values), derives `BUN_VERSION` from the pinned `OPENCHAMBER_VERSION`, applies the OpenCode/OpenChamber locked-pair guard, and can read `ubuntu:24.04` APT upgrades.
- `.github/workflows/dependency-update.yml` Job 1 embeds its own bash copy (`get_github_tag`, `version_gt`, `pairing_blocked`, `get_openchamber_bun_version`, APT loop, snapshot writer) and its own 14-entry pin registry. It runs on `ubuntu-latest` with `contents: read` and has `gh`, `jq`, `python3`, `docker`, and `GH_TOKEN` available. Downstream jobs consume job outputs (`pinned-updates`, `blocked-updates`, `latest-updates`, `apt-updates`, `dockerfile-changes-needed`, `updates-needed`, `check-failed`); `pinned-updates` records `{name,current,latest,source,status}` and `latest` is fed to Docker build args and `sed`.
- `test/test-check-versions.sh` exercises the real script offline with a `curl` shim and fixture Dockerfiles, and currently pins the workflow to its inline 14-pin registry.
- `test/test-workflow-permissions.sh` pins exact job names, permissions, and storage rules for `dependency-update.yml`; this change must not alter jobs or permissions.
- The workflow's inline checker is already missing `GIT_GRAPH_VERSION` (Dockerfile + script have it); the script's `check_latest_packages` helper is referenced but undefined (both `--latest` and snapshot diff are inert), and the workflow never populates `latest-updates` either.

## Goals / Non-Goals

**Goals:**
- One implementation of pin registry, source lookup, comparison, locked-pair blocking, derived Bun, update-ready value, and snapshot schema: `.opencode/scripts/check-versions.sh`.
- Workflow Job 1 becomes a thin runner + CI-policy mapper with identical observable outputs and decision behavior.
- `GIT_GRAPH_VERSION` becomes tracked end-to-end, including a `v`-prefixed update value.
- Offline regression coverage for the new script interface and the workflow consumption contract.

**Non-Goals:**
- Unifying the workflow's integration test command (`test/run-tests.sh`) with `ci.yml`'s V2 test commands.
- Deduplicating the CHANGELOG-generation Python between the workflow and the `release` skill.
- Fixing the undefined `check_latest_packages` helper or changing `latest-updates` semantics (kept as today: empty list, `latest_changes_detected=false`).
- Changing job names, permissions, triggers, Grype scan, PR/auto-release/issue policy, or the release-gate logic.
- Removing the `check-updates` skill; it remains the interactive entry point.

## Decisions

### D1. Workflow calls the script; CI policy stays in the workflow

Job 1 runs `CHECK_V2_LINE=1 CHECK_BUN_FROM_CANDIDATE=1 bash .opencode/scripts/check-versions.sh json --ci > /tmp/check-versions-ci.json` and a small Python mapping step builds the job outputs and `version-snapshot.json`. APT delta vs the previous snapshot, the `updates-needed` / `check-failed` policy, and the PR/auto-release/issue decisions remain in the workflow.

- *Alternative*: keep scenario logic in the script and emit ready-made job outputs. Rejected: snapshot-delta policy and GitHub outputs are CI concerns, and would make the script harder to use interactively.
- *Alternative*: extract the inline workflow bash into a second script. Rejected: still two registries and two implementations.

### D2. `json --ci` is an additive machine-readable payload

`json` without flags stays byte-compatible (map keyed by ARG name with `pinned`, `latest`, `source`, `status`). `json --ci` adds `--ci`-gated fields:

```json
{
  "pins": { "NAME": { "pinned": "...", "latest": "...", "update": "...", "source": "...", "status": "current|outdated|blocked|check_failed" } },
  "apt_upgradable": { "pkg": "available-version" },
  "apt_summary": "up-to-date|N packages have updates: ...",
  "snapshot": {
    "timestamp": "YYYY-MM-DDTHH:MM:SSZ",
    "pinned": { "ARG": "value" },
    "latest": { "CODEGRAPH_VERSION": "..." },
    "apt_upgradable": { "snapshot_time": "...", "packages": { "pkg": "ver" } }
  }
}
```

Each row also carries `update` (see D3). The workflow maps rows with `status == outdated` to its `pinned-updates` records using `update` in the existing `latest` field, so downstream steps (build args, `sed`, PR body, CHANGELOG) need no structural change. `blocked` rows map to `blocked-updates` unchanged. `check-failed` is true when every reported pin row has status `check_failed` (preserving "all version checks failed" semantics); partial failures emit notice/warning annotations as before.

### D3. Update-ready value (`update`) keeps pin-specific literal formats

The checker emits `update` = the exact value to write into the Dockerfile / pass as a build arg. For every pin this equals comparison `latest`, except `GIT_GRAPH_VERSION`, where the upstream lookup splits off the `v` prefix for comparison while the Dockerfile and `git clone --branch` require the `v`-prefixed tag. `update` restores the leading `v` when the pinned value carried one. This also fixes the skill's latent hazard of writing an unprefixed tag. `GIT_GRAPH_VERSION` is added to the CHANGELOG display-name map as `openchamber-git-graph`.

### D4. Candidate Bun derivation is opt-in via env

`CHECK_BUN_FROM_CANDIDATE=1` makes `BUN_VERSION`'s target derive from the candidate OpenChamber version (latest when newer than pinned, otherwise pinned), preserving today's workflow behavior when OpenChamber and Bun move in the same run. Default (unset) keeps pinned-derived behavior documented for the local skill and selective updates. The workflow step sets the env var. Implemented by passing the OpenChamber reference into the Bun lookup used by the row collector.

### D5. One snapshot schema shared by both paths

The script's snapshot builder emits `{timestamp, pinned, latest, apt_upgradable:{snapshot_time, packages}}`. `json --ci.snapshot`, `--snapshot-save`, and the workflow's uploaded artifact all use it. The workflow keeps its own APT delta comparison against the previous artifact (the script does not diff APT in `--snapshot`; that would require reading a prior artifact and is CI-policy specific). `version-snapshot.json` keeps being the artifact filename and local gitignored file.

### D6. APT JSON uses the existing base-image probe

The checker exposes the APT probe as a reusable function producing `pkg -> version` for `json --ci` (and `apt_summary` text for annotations); the text `--apt` table keeps its current shape. When Docker is unavailable, the APT section is empty and the summary says up to date/skipped without failing the run, matching today's graceful degradation.

### D7. Contract tests target the shared interface, not the workflow's internals

`test/test-check-versions.sh` replaces the "workflow expects 14 pins" assertion with:
1. workflow invokes `.opencode/scripts/check-versions.sh` with `CHECK_V2_LINE=1` and `json --ci`;
2. workflow no longer contains an inline pin case registry (`source='` arms) or `_expected_count`;
3. every Dockerfile `ARG *_VERSION=` name appears in the checker's JSON output (run against a fixture Dockerfile containing all current pins; unmocked lookups reported as `check_failed` still count as rows);
4. `GIT_GRAPH_VERSION` outdated fixture yields an `update` with `v` prefix while `latest` is bare;
5. candidate-Bun fixture: pinned OpenChamber older + candidate declares newer Bun → `BUN_VERSION` outdated in candidate mode and current/other in default mode as designed.

Fixtures gain a `gh` shim (auth/release/tags) and a `docker` shim (APT probe) under `test/fixtures/check-versions/bin` so the suite stays offline.

## Risks / Trade-offs

- **Behavior delta from tracking `GIT_GRAPH_VERSION`** → the next check run may surface a Git Graph update that the old workflow ignored; CI build/test validates it and the `update` value preserves the `v` tag.
- **Lookup differences (npm registry curl vs `npm view`, `gh` auth requirements)** → script already used by local skill; workflow sets `GH_TOKEN`; failed lookups surface as `check_failed` instead of aborting.
- **Script runtime/exit handling in a `set -euo pipefail` step** → run the checker into a file, check exit status, and only fail the job on non-zero exit; `check_failed` rows are data, not an error.
- **Snapshot schema change for local users** → schema is superset of old local snapshot (`apt_upgradable` added); consumers in the script tolerate missing sections.
- **Workflow step shell/Python grows slightly** (output mapping + APT delta) → acceptable: it is CI policy only, ~80 lines vs ~400 removed, and is exercised by workflow contract tests.
- **Job outputs quoting** → continue writing outputs via `GITHUB_OUTPUT` heredoc delimiters (same mechanism as today); Python JSON handles escaping.

## Migration Plan

No deployed state migrates. After merge, the next scheduled or manual run executes the new Job 1; a fresh snapshot artifact is written in the unified schema. Rollback is a single revert of the workflow/script commit. Local `check-versions.sh check|outdated|json` behavior stays compatible.
