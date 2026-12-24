# DB Maintenance: Lifecycle Conflicts and Idle-Detection Limits

## Context

Issue [#3](https://github.com/tryweb/ai-engkit-v2/issues/3) reports a model
apply verification overlapping database maintenance, and an OpenCode 2.6.7
session continuing to write while `/api/session/active` returned an empty map.

## Operation

- The admin process rejects overlapping maintenance, model apply, upgrade, and
  ai-dev restart operations. A conflict identifies the current operation; wait
  for it to finish before retrying. Admin acquires a kernel `flock` on the
  shared lifecycle file (`/opt/ai-engkit/admin-data/lifecycle/lifecycle.lock`,
  mounted at `/opt/ai-engkit/lifecycle/lifecycle.lock` in ai-dev), which also
  coordinates with host `upgrade-v2.sh`, `Makefile.v2` `up`/`down`/`restart`,
  and ai-dev startup reconciliation (`scripts/reconcile-agent-models.sh`) when
  a model change is applied. Direct `docker` commands and `install-v2.sh`
  remain cooperative: do not run them concurrently with maintenance. If the
  shared mount is missing, lifecycle operations fail closed; set
  `LIFECYCLE_LOCK_PATH` only for non-standard layouts.
- Maintenance refuses to stop ai-dev if no OpenCode server can be reached or
  the idle signal is malformed. A reachable server with an empty active map
  reports only what that server knows, so the probe also checks the durable
  OpenCode V2 execution claim in `session_v2` (`time_suspended` /
  `resume_attempts`). This catches resumed/orphaned turns that survive a
  process restart; a missing/unreadable claim schema fails closed. Older V1
  databases without `session_v2` keep the API-only check.
- Before stopping, maintenance additionally samples DB and WAL metadata for
  changes and rechecks the session signal. This reduces risk but is not a
  writer barrier: intermittent writes or a new prompt after the check may be
  missed. Schedule a quiet window and independently confirm no work is in
  progress. Do not rely on `time_updated` recency alone as a busy indicator.
- When the idle wait times out, the quiesce failure event lists blocking
  session IDs from the server's active map and durable `session_v2` claims
  (up to 10 IDs, with a count for the rest). Use them to identify the session
  to interrupt before retrying.
- If a run fails after backup verification and retention cleanup but before
  destructive SQL starts (for example quiesce timeout/unavailable, write
  quiescence failure, or WAL check failure), Admin removes the just-created
  backup automatically so repeated retries do not accumulate full-size
  backups. Backup verification/retention-cleanup failures preserve the current
  backup, and failures after the delete step starts retain it as a recovery
  artifact.

## Evidence and limits

- `src/admin/agent/commands.ts`: server discovery and idle probe.
- `src/admin/lib/lifecycle-lock.ts`: scope of the process-local guard.
- `src/admin/lib/db-write-quiescence.ts`: sampled metadata and limitations.
- `src/admin/lib/db-maintenance.ts`: stop, WAL check and maintenance flow.
- `src/admin/agent/commands-idle-probe.test.ts` and
  `src/admin/lib/db-maintenance.test.ts`: probe/blocker extraction, timeout
  diagnostics, and backup cleanup/retention behavior.

The reported orphan-session behavior has not been fixed in OpenCode itself.
The guards above cannot supply an authoritative in-flight prompt signal.
Deployment check on a host running OpenCode 2.6.7 against a copy of the live
`opencode.db` confirmed: empty claims -> probe exit 0; `time_suspended` or
`resume_attempts` claim with an empty active map -> exit 1; missing claim
column -> exit 2 (fail closed); v1-only schema -> exit 0; no server candidate
-> exit 2. The blockers script returned the seeded session IDs in both claim
cases.
