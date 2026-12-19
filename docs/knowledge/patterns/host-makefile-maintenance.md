# Host Maintenance via Checked-In Makefile (Standard Compose Layout)

## Context

V2 production uses the standard Compose file names (`docker-compose.yml`,
`.env`), so a bare `docker compose up -d` in the install directory works.
The checked-in `Makefile.v2` (installed as `./Makefile`) is retained so the
host entry points stay identical to `upgrade-v2.sh`'s `dc()` — explicit
`--env-file .env -f docker-compose.yml` pins — and so overlay mode is
tracked automatically. (Before the standard-name rename, the Makefile
existed because the non-standard names made every bare command fail or
silently miss the env file; that rationale is retired.)

## Problem

- Humans need `ps`/`logs`/`restart`/`exec` without memorizing
  `-f`/`--env-file` flags; scripts already wrap them (`dc()`), humans don't.
- Overlay mode needs a different file list (staged base + overlay with
  `--project-directory`); without the Makefile each maintainer would have
  to reconstruct it (or silently run base-only).
- Minimal host images (Alpine) ship no `make`, so a Makefile entry point
  fails with `make: not found` until `apk add make`.

## Solution

- Check in `Makefile.v2` at repo root; `install-v2.sh fetch_assets`
  downloads it as `./Makefile` (never overwrites an existing one, warns
  instead of failing when the download fails).
- Every target expands through one variable (mirrors `dc()` in
  `upgrade-v2.sh`), plus `upgrade`/`rollback`/`backup-list`
  conveniences. `make` with no args prints the target table. With
  `AI_ENGKIT_COMPOSE_OVERLAY` set and a staged base present, targets
  transparently operate on base+overlay; without a staged base they fall
  back to base-only with a warning (validation stays in `upgrade-v2.sh`).
- `install-v2.sh` warns when `make` is absent:
  `apk add make` (Alpine) / `apt-get install -y make` (Debian/Ubuntu).

## Why It Works

- Discoverability via `ls`, not memory: the guardrail is visible in the
  directory the maintainer must `cd` into anyway (recipes use relative
  paths, so running from the wrong directory fails loudly).
- The Makefile is data, refreshed like `upgrade-v2.sh` (V1 parity:
  `install.sh` always refreshes `upgrade.sh`); hand edits to `./Makefile`
  survive reinstalls because fetch never clobbers.
- `make -n <target>` dry-run makes the expansion auditable in tests.

## Side Effects / Tradeoffs

- `status` target hardcodes the default ports (8002/8082); hosts with
  overridden ports need `curl` directly.
- Password changes still require `make up` (recreate re-reads `.env`);
  `make restart` alone does NOT pick up env edits.
- One more fetched asset means one more download that can fail offline —
  hence warn-and-continue, never fail, for the Makefile.

## Evidence

- Tests: `test/test-install-fetch-assets.sh` 7/7 (file:// upstream runs the
  real `fetch_assets`: first-install fetch, upgrade refresh +x, rerun
  preserves `.env`/Makefile, `make -n ps` expands to wrapped flags).
- Observed behavior: on `ai-engkit-v2-199` (Alpine, no make) `make` was
  `apk add`ed (GNU Make 4.4.1); live `make ps` listed both services and
  `make status` returned chamber OK + `{"status":"ok"}`.
- Docs / source references: `Makefile.v2`, `install-v2.sh fetch_assets`,
  `upgrade-v2.sh dc()`.

## Related Files

- `Makefile.v2`
- `install-v2.sh`
- `upgrade-v2.sh`
- `test/test-install-fetch-assets.sh`

## Tags

- host-maintenance
- compose-layout
- v2-ops
