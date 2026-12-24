# DB Maintenance: Lifecycle Conflicts and Idle-Detection Limits

## Context

Issue [#3](https://github.com/tryweb/ai-engkit-v2/issues/3) reports a model
apply verification overlapping database maintenance, and an OpenCode 2.6.7
session continuing to write while `/api/session/active` returned an empty map.

## Operation

- The admin process rejects overlapping maintenance, model apply, upgrade, and
  ai-dev restart operations. A conflict identifies the current operation; wait
  for it to finish before retrying. This lock is process-local: another admin
  process, startup reconciliation, host commands and direct Docker access do
  not participate. Do not run these concurrently with maintenance.
- Maintenance refuses to stop ai-dev if no OpenCode server can be reached or
  the idle signal is malformed. A reachable server with an empty active map
  reports only what that server knows; it does **not** prove that an orphaned
  or resumed session is idle.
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
