# Fresh Workspace Has No .opencode: Entrypoint Seeding Is an Implicit Contract

## Context

V2 release CI for v2.2.2 (run 50484585632, 2026-12-19), first CI run on
commit `d48336f` ("remove Admin LSP management"). Locally, `test/test-v2.sh
cell1` passes on the dev host.

## Problem

Cell1 failed in CI within seconds:

```
CELL cell1: no-OMO baseline
PASS: V2 containers running
Error response from daemon: Could not find the file /home/devuser/workspace/.opencode in container ai-engkit-v2dev
##[error]Process completed with exit code 1.
```

Cell1 seeds agents with:

```bash
docker exec ai-engkit-v2dev rm -rf /home/devuser/workspace/.opencode/agents
docker cp "${repo_root}/.opencode/agents" ai-engkit-v2dev:/home/devuser/workspace/.opencode/agents
```

`docker cp` requires the destination parent to exist. A fresh CI container's
workspace (`/home/devuser/workspace/`) is empty — nothing created
`.opencode/`:

- The entrypoint's project LSP seeding used to create it as a side effect
  (`PROJECT_OPENCODE_DIR="$WORKSPACE_DIR/.opencode"` in
  `entrypoint.d/02-init-config.sh`), removed by `d48336f`.
- The dev host masks this: the workspace is bind-mounted from the repo
  checkout, which contains `.opencode/` already.

## Solution

Create the parent in the test before seeding (commit `4530121`):

```bash
docker exec ai-engkit-v2dev mkdir -p /home/devuser/workspace/.opencode
docker cp "${repo_root}/.opencode/agents" ai-engkit-v2dev:/home/devuser/workspace/.opencode/agents
```

General rule: when removing entrypoint seeding, grep for downstream
consumers of every path it created — directory creation is an implicit
contract even when the seeded content is gone.

## Why It Works

- `mkdir -p` is idempotent, so the bind-mounted dev workspace is unaffected.
- The product intentionally does not seed the workspace at boot (entrypoint
  logs `workspace not visible yet, deferring to background retry`); the
  directory is the test harness's precondition, so the harness owns it.

## Side Effects / Tradeoffs

- Attribution matters: this surfaced during a core-dependency bump release
  (OpenCode 2.6.4 / OpenChamber 2.11.0 / lean-ctx 3.12.24) but was **not**
  caused by it. Measured before fixing: a fresh boot of the pre-bump backup
  image (`ai-engkit-v2dev-backup:pre-v2.2.2`, pins 2.6.3/2.10.2) shows the
  identical empty workspace. Check the backup/previous image before
  blaming an upgrade.

## Evidence

- CI run 50484585632 (tag v2.2.2 @ `68227e9`): Build success, V2 Integration
  Tests failure at the `docker cp` line above; scan/push/release skipped.
- `git show d48336f -- entrypoint.d/`: `-PROJECT_OPENCODE_DIR="$WORKSPACE_DIR/.opencode"`.
- Fresh-boot `ls /home/devuser/workspace/` on both pre-bump and final images:
  empty, no `.opencode` (2026-12-19).
- After `4530121`: local cell1 rc=0 (18 PASS); CI rerun 50485803083
  (tag v2.2.2 @ `4530121`) Integration Tests success, full run success.

## Related Files

- `test/test-v2.sh` (cell1 agent seeding)
- `entrypoint.d/02-init-config.sh` (workspace/agent seeding)
- Commits `d48336f` (cause), `4530121` (fix)
- `docs/knowledge/troubleshooting/v2dev-bring-up-pitfalls.md`

## Tags

`ci` `test-v2` `entrypoint` `docker-cp` `workspace` `troubleshooting`
