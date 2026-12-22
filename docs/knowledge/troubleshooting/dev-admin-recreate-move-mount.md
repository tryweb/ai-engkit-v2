# Dev Admin Recreate Fails: Nested File Bind move_mount Invalid Argument

## Context

Recreating the v2dev stack (`docker compose --env-file .env.dev -f
docker-compose.dev.yml up -d --no-build`) to deploy the v2.2.2 candidate
image on 2026-12-19. `ai-dev` starts normally; `ai-admin` fails before its
entrypoint runs.

## Problem

```
failed to create task for container: OCI runtime create failed: runc create
failed: unable to start container process: error during container init:
error mounting "/home/devuser/workspace/ai-engkit-v2/admin-data-v2/upgrade-base.yml"
to rootfs at "/opt/ai-engkit/compose-upgrade-base.yml": move_mount
src=.../upgrade-base.yml, srcType=open_tree, srcFd=-1,
dst=... flags=MS_BIND|MS_REC: invalid argument
```

Diagnosis (measured, not assumed):

- The source is a regular empty file on the host path; a throwaway
  `docker run -v <file>:/tmp/x.yml --entrypoint /bin/true` succeeds.
  Single-file binds work in general.
- The failing mount is the *nested* file bind into the named-volume mount
  (`admin-data-v2dev:/opt/ai-engkit` + file bind onto
  `/opt/ai-engkit/compose-upgrade-base.yml`) under the host's current runc.
  Containers created before this runc behavior ran fine until recreated.
- This is unrelated to `v2dev-bring-up-pitfalls.md` pitfall 2 (daemon
  creating a directory at the absent host path) — the file exists and is
  regular here.

## Solution

The named volume already contains `compose-upgrade-base.yml` (empty, seeded
on first boot), so for the dev stack the nested bind can be dropped with a
temporary Compose override that restates the other mounts:

```yaml
# /tmp/opencode/admin-bind-override.yml (throwaway, not committed)
services:
  ai-admin:
    volumes: !override
      - admin-data-v2dev:/opt/ai-engkit
      - /home/devuser/workspace/ai-engkit-v2/extensions:/opt/ai-engkit/extensions:ro
      - /var/run/docker.sock:/var/run/docker.sock:ro
```

```bash
env -u ADMIN_PASSWORD docker compose --env-file .env.dev \
  -f docker-compose.dev.yml -f /tmp/opencode/admin-bind-override.yml \
  up -d --no-build ai-admin
```

Verify the volume actually contains the file before dropping the bind
(`docker run --rm -v v2dev_admin-data-v2dev:/opt/ai-engkit --entrypoint /bin/ls <image> -la /opt/ai-engkit`).
Do not apply this blindly to the prod `v2` project: its admin also rewrites
host files at boot (`dood-manual-force-recreate-breaks-prod-v2.md`); use the
supported Admin UI / host upgrade paths there.

## Evidence

2026-12-19, v2.2.2 release gate: with the override, `ai-admin` started,
admin `/healthz` answered 200 via the bridge gateway, `test-v2.sh` cells
1–3 passed, `test-v2-admin-integration.sh` passed 11/11, Admin typecheck
clean — all on the candidate image. Plain recreate without the override
failed reproducibly (3 attempts).

2026-12-22, core bump redeploy (commit `2059dfe`: OpenCode CLI 2.6.7,
OpenChamber 2.11.2, lean-ctx 3.12.26): plain `up -d --build` recreated
`ai-dev` fine but `ai-admin` failed with the identical `move_mount`
error; the same override restored it. `ai-dev` healthy on the new pins,
admin `/healthz` 200, `test/test-v2.sh all` exit 0 (cells 1–3 PASS).

## Related Files

- `docker-compose.dev.yml` (`ai-admin` volumes)
- `src/admin/lib/compose-overlay.ts` (`UPGRADE_BASE_FILE`)
- `docs/knowledge/troubleshooting/v2dev-bring-up-pitfalls.md`
- `docs/knowledge/troubleshooting/dood-manual-force-recreate-breaks-prod-v2.md`

## Tags

`docker` `runc` `bind-mount` `compose` `ai-admin` `troubleshooting`
