# DB Maintenance Backups: Root-Owned Directories Break Retention Prune

## Context

Issue [#4](https://github.com/tryweb/ai-engkit-v2/issues/4): on a V2 install
with Admin running as `devuser` (uid 1000), `POST /api/admin/db-maintenance/run`
created `maintenance-*` directories and `opencode.db.gz` as `root:root` because
the backup helper container ran without `--user`. Three days later
`pruneExpiredBackups()` failed with `EACCES` while pruned from Admin and aborted
the maintenance run.

## Cause

`defaultCreateBackup()` passed the backup bind path to `docker run` and let
Docker auto-create the missing host directory, then wrote through the helper as
root. Admin deletes expired backup directories later using its own uid 1000.

## Fix

`src/admin/lib/db-maintenance.ts` now:

1. Creates the backup directory in Admin first (`mkdirSync(backupPath)`), so it
   has Admin's ownership on the shared backup mount.
2. Runs the helper with `--user <admin uid>:<admin gid>` using the Admin
   container's own image ID (which already contains `sqlite3` and `gzip`),
   instead of `alpine` + `apk add sqlite`. This also avoids requiring package
   installation during a maintenance window.

Existing root-owned backups are chowned by `entrypoint.d/00-fix-perms.sh`
(`fix_perms /opt/ai-engkit/backups`) when the Admin container starts/restarts.
If a host has stale root-owned backups and Admin cannot be restarted, fix them
manually:

```sh
chown -R 1000:1000 /opt/ai-engkit-v2/backups-v2
```

## Evidence

- Unit tests: `src/admin/lib/db-maintenance.backup-seams.test.ts` verifies the
  pre-created directory, `--user <uid>:<gid>`, host-path quoting, `sqlite3
  .backup`, and fail-closed image/directory errors.
- Isolated Docker check (admin image, WAL DB held open by another container):
  `docker run --user 1000:1000 ... sqlite3 /src/opencode.db ".backup ..."`
  succeeded and the output was owned by `devuser:devuser`.

## Limits

- If the Admin container's backup mount is not the same filesystem view as the
  host backup bind source, directory creation or the helper still fails closed.
- Directly running the helper outside this path can still create root-owned
  files; use Admin's maintenance flow or container-level cleanup.
