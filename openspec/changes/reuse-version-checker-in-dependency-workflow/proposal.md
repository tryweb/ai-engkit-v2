# Proposal

## Why

The dependency-update workflow re-implements the version checker inline (~400 lines of bash in Job 1) instead of calling the shared `.opencode/scripts/check-versions.sh`, so pin registration, source mapping, the OpenCode/OpenChamber locked-pair guard, and the derived-Bun rule live in two places and have already diverged: `GIT_GRAPH_VERSION` is registered in the Dockerfile and the script but not the workflow, snapshot schemas differ, and the script's local `--latest` path is dead code while the workflow carries its own copy. Consolidating on the shared checker makes one place authoritative, lets the existing offline regression tests cover the CI path, and removes a recurring source of drift whenever a pin is added.

## What Changes

- `dependency-update.yml` Job 1 (`check-versions`) stops embedding its own bash checker and invokes `.opencode/scripts/check-versions.sh` in V2 mode (`CHECK_V2_LINE=1`), transforming its machine-readable output into the existing job outputs (`updates-needed`, `dockerfile-changes-needed`, `pinned-updates`, `blocked-updates`, `latest-updates`, `apt-updates`, `check-failed`).
- `.opencode/scripts/check-versions.sh` gains the machine-readable data the workflow needs, so the workflow keeps only CI policy (snapshot delta/APT summary, Grype, PR/auto-release/issue decisions):
  - `json --ci` extended JSON payload (pin rows, outdated/blocked/check-failed lists, APT upgradable map, snapshot object with the unified schema).
  - A Dockerfile-ready update value per row (e.g. `v`-prefixed for `GIT_GRAPH_VERSION`) so `sed` updates and build args preserve the tag format.
  - Opt-in candidate-based Bun derivation (`CHECK_BUN_FROM_CANDIDATE=1`) so CI still resolves the Bun target from the candidate OpenChamber version when OpenChamber updates in the same run; local default stays pinned-derived.
  - Unified `version-snapshot.json` schema (`pinned`, `latest`, `apt_upgradable`) shared by the script and the workflow artifact.
- `GIT_GRAPH_VERSION` becomes tracked by the workflow automatically (it is in the shared checker) and is displayed in CHANGELOG/PR summaries.
- Workflow PR path uses the checker's update value for `sed` and build args; downstream decision tree, scan, release, and issue behavior are unchanged.
- Tests: `test/test-check-versions.sh` replaces the "workflow expects 14 pins" contract with a contract that the workflow invokes the shared checker, every versioned Dockerfile `ARG` appears in the checker's JSON output, and the new machine-readable fields/behaviors are covered offline.

## Capabilities

### New Capabilities

- `dependency-version-management`: single authoritative pinned-dependency checker shared by local interactive updates and the scheduled dependency-update workflow, including pin registration, machine-readable CI output, derived/update-ready values, locked-pair blocking, snapshot schema, and the workflow's PR/auto-release/issue policy.

### Modified Capabilities

- (none)

## Impact

- **CI workflow**: `.github/workflows/dependency-update.yml` Job 1 shrinks from an inline checker to a script invocation + output mapping; jobs, permissions, triggers, and decision logic otherwise unchanged.
- **Shared checker**: `.opencode/scripts/check-versions.sh` gains `json --ci` fields, update-value output, candidate Bun mode, and snapshot/APT JSON helpers; existing `check`/`outdated`/`json` outputs remain compatible.
- **Tests**: `test/test-check-versions.sh` contract updated; fixtures extended for `json --ci`, `GIT_GRAPH_VERSION` update value, and candidate Bun derivation.
- **Skill/docs**: `check-updates` skill and `docs/knowledge/patterns/version-management-pipeline.md` updated to reference the shared checker as the workflow's source of truth (removing the "duplicate pin list in workflow" registration rule).
- **No new runtime dependencies**: workflow uses the repo's existing `gh`, `jq`, `python3`, and Docker on the GitHub runner.
