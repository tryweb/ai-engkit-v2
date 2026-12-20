# Shared `/tmp` naming discipline: collisions come from fixed names, not from `/tmp` itself

## Context

One `ai-dev` container serves every project/session inside it, so all of them
share a single `/tmp`. Across stacks (V2 prod `ai-engkit-v2`, V2 dev
`ai-engkit-v2dev`, V1) `/tmp` is *not* shared: each stack is its own container,
neither compose file bind-mounts a host `/tmp` or sets `TMPDIR`, and every
volume is `-v2`/`-v2dev` suffixed (`docker-compose.yml`,
`docker-compose.dev.yml`). The repo gitignores a per-project `.tmp/`
(`.gitignore`, and `src/admin/lib/projects.ts` injects it into new projects'
`.gitignore`), but nothing creates it or routes temp files there.

## Problem

Fixed temp names collide when sessions run in parallel inside one container:
the second session overwrites the first session's file before it is consumed.
Found instances (commit `9e32d1d`):

- Agent script template taught a fixed name: `/tmp/run.sh`
  (`.opencode/AGENTS.md.default`, `docs/knowledge/tooling/lean-ctx-bash-c-permanent-block.md`).
  Observed in a live container: `/tmp/opencode/` accumulates agent-created
  fixed-name probe scripts (`verify-prod.sh`, `inner-probe.sh`, …).
- `src/admin/lib/gh-auth.ts`: device-flow log at fixed `/tmp/gh-device.log` —
  two concurrent GitHub device flows overwrite each other's one-time code log.
- Skills: `.opencode/skills/release/SKILL.md` (`/tmp/release-changed-deps`,
  `/tmp/release-git-log-commits`), `.opencode/skills/vuln-scan/SKILL.md`
  (`/tmp/alerts.json`).

## Solution

Rule: ephemeral files in `/tmp` are fine; **fixed names are not**. Every
consumer must use a random suffix and clean up after itself:

- Single shell invocation: `mktemp /tmp/<purpose>.XXXXXX` (already the house
  style — `src/admin/lib/agent-model-history.ts`, `agent-models.ts`
  snapshots, `opencode-v2.ts` payload files with `umask 077` + trap).
- Path must survive across separate `docker exec` calls: generate it in the
  calling process (`/tmp/gh-device.${process.pid}.${randomUUID()}.log` in
  `startDeviceFlow`, `node:crypto`), because a shell `mktemp` result cannot be
  carried into later execs. Same reason `leanctx-project-status.ts` embeds
  `$$` (PID) in its temp names within one generated shell script.
- Multi-step skills spanning separate shell blocks: `mktemp`, **print the
  path** (`echo "CHANGED_DEPS_FILE=$CHANGED_DEPS_FILE"`), and pass it to the
  next step explicitly (release skill passes paths as Python `argv[4]`/`argv[5]`
  and unlinks them after reading) — shell variables do not persist across
  `ctx_shell` calls.
- Fixed-name *exceptions left intentionally* (do not re-flag): atomic claim
  dirs `/tmp/b1-claim-<sessionID>-<key>` (`spend-ledger.ts` — sharing is the
  mechanism, keyed per session); append-only plugin logs
  `/tmp/b1-routing.log`, `/tmp/m3-enforcer.log` (worst case line interleave);
  `/tmp/opencode.db.backup.${Date.now()}` (`upgrade.ts`, single-threaded admin).

## Why It Works

`mktemp`/`mkdtemp` create with `O_EXCL` and a random suffix, so concurrent
creators can never receive the same path regardless of sharing. Cross-stack
isolation already comes from container boundaries; per-project isolation
inside one container comes from the name, not from the directory.

## Side Effects / Tradeoffs

- Do **not** force everything into a project `.tmp/`: many tools hardcode
  `/tmp` or honor only `TMPDIR`, and a single global `TMPDIR` is still one
  shared directory (no per-project isolation without session-layer plumbing).
  `.tmp/` also lives on the workspace volume — scratch there can be scanned
  by the project's own watch/build/backup and needs retention cleanup, while
  `/tmp` (sticky bit `1777`) is wiped on container recreate. `.tmp/` is the
  right place only for evidence/artifacts meant to survive and be inspected
  later (the repo gitignores it), not as an isolation mechanism.
- `gh-auth.ts` cleanup deletes the device log once the code is read, while
  the background `gh auth login` is still waiting for authorization; its
  stdout then points at an unlinked inode, which is harmless (completion is
  verified via `gh auth status`, not the log).
- `AGENTS.md.default` changes reach sessions only after the next image
  rebuild + container start (entrypoint hash-compare sync); running sessions
  keep the old template text.

## Evidence

- Commit `9e32d1d` — "fix(tmp): give shared-/tmp consumers unique names
  instead of fixed paths" (6 files: `gh-auth.ts` + test, `AGENTS.md.default`,
  release/vuln-scan skills, bash-c knowledge doc).
- `bun test src/admin/lib/gh-auth.test.ts` — 15 pass, including a new test
  asserting two flows use different log paths and no fixed `/tmp/gh-device.log`.
- Release skill Python snippet: extracted from the skill, compiled, and run
  end-to-end with path arguments (changelog updated, temp files unlinked,
  empty-string args tolerated).
- Full-repo grep for the old fixed names after the fix: only the negative
  assertion in `gh-auth.test.ts` remains.
- `test/authority-guidance.test.sh` — passed (template still valid).

## Related Files

- `src/admin/lib/gh-auth.ts` (`startDeviceFlow`), `src/admin/lib/gh-auth.test.ts`
- `.opencode/AGENTS.md.default` (`### Executing Shell Commands &` script template)
- `.opencode/skills/release/SKILL.md`, `.opencode/skills/vuln-scan/SKILL.md`
- `docs/knowledge/tooling/lean-ctx-shell-cwd-call-scoped.md` (adjacent: shell
  state is call-scoped — the reason variables must not be assumed persistent)
- `docs/knowledge/tooling/lean-ctx-bash-c-permanent-block.md` (companion: the
  file-based script pattern this entry's naming rule attaches to)

## Tags

- tmp
- mktemp
- concurrency
- session-isolation
- gh-auth
- agent-guidance
