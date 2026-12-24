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
- A quiesce failure can occur after a verified backup is created. Check the
  maintenance event log for its path and available disk space before retrying;
  do not automatically delete a backup that may be needed for recovery.

## Evidence and limits

- `src/admin/agent/commands.ts`: server discovery and idle probe.
- `src/admin/lib/lifecycle-lock.ts`: scope of the process-local guard.
- `src/admin/lib/db-write-quiescence.ts`: sampled metadata and limitations.
- `src/admin/lib/db-maintenance.ts`: stop, WAL check and maintenance flow.

The reported orphan-session behavior has not been fixed in OpenCode itself.
The guards above cannot supply an authoritative in-flight prompt signal.
