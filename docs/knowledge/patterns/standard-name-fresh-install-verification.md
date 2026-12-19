# Fresh-Install Verification for the Standard-Name Layout (Publish-Order Coupling)

## Context

Production uses the standard Compose names (`docker-compose.yml`, `.env`
from `.env.example`); the dev stack uses `docker-compose.dev.yml` with its
own `.env.dev` source (see `architecture/v2-env-file-routing.md`). A fresh
install fetches its compose/env/installer assets from `main`
(`https://raw.githubusercontent.com/tryweb/ai-engkit-v2/main/...` in
`install-v2.sh` / `upgrade-v2.sh`) but runs the image from the promoted
`:latest` channel — two independent publication channels that must land in
the right order. Scope is fresh installs only; older layouts are not
converted by this path.

## Problem

- **Channel skew:** landing the standard-name install config on `main`
  before a compatible `:latest` is promoted makes fresh installs pair the
  new compose with the old image. The old Admin `upgrade.ts` still fetches
  `docker-compose.v2.yml` upstream and would 404, and running the new
  `upgrade-v2.sh` inside an old-layout install directory fails its guard
  (`docker-compose.yml` missing) — expected under the fresh-only scope, but
  it must be a deliberate, understood window, not a surprise.
- **Pre-publish verification:** the layout must be proven on a real host
  before publishing, when `main` still serves the old filenames.
- **Installer password handling:** `install-v2.sh` resolves passwords as
  shell environment > existing `.env` > `/dev/tty` prompt, but
  shell-provided values are *not* persisted into `.env`. Exporting
  passwords for a non-interactive install therefore starts the services
  with the example defaults — the file must be pre-seeded instead.

## Solution

Publish order: build/tag the release from the new code and promote
`:latest` first (or accept the analyzed compat window below), then land the
install-side config on `main`.

Verify a fresh install (pre- or post-publish) with this sequence:

1. Host prerequisites (Alpine): `apk add --no-cache bash jq make`
   (`install-v2.sh` needs a bash interpreter; `jq`/`make` enable the
   overlay/Makefile paths).
2. Pre-publish only: mirror the working-tree assets and run the real
   installer against a `file://` upstream — copy `docker-compose.yml`,
   `.env.example`, `upgrade-v2.sh`, `Makefile.v2` (dotfiles need explicit
   handling with `scp`, a `*` glob misses `.env.example`) plus an
   `install-v2.sh` whose `REPO_URL` points at the mirror. This is the same
   offline technique as `test/test-install-fetch-assets.sh`.
3. Pre-seed `.env` from `.env.example` with generated values for
   `OPENCODE_SERVER_PASSWORD`, `OPENCHAMBER_UI_PASSWORD`, `ADMIN_PASSWORD`
   (mode `600`); the installer then skips prompts and preserves the file.
4. Run `bash ./install-v2.sh` in the install directory; confirm bare
   `docker compose config` resolves the standard names and both services
   report running.
5. Live checks: Admin `GET /healthz`, `POST /api/login` with the `.env`
   password, `GET /api/versions`; OpenChamber UI returns 200; model/tool
   smoke via `docker exec ai-engkit-v2 opencode run --model
   opencode/big-pickle "..."` (free-tier `opencode/*` models need no
   provider key); `make ps` / `make status` for the daily path.
6. Clean up test mirrors/scripts on the host; keep the install directory.

## Why It Works

- The installer fetches compose, env example, `upgrade-v2.sh`, and the
  Makefile through one `download()` helper, so a `file://` mirror exercises
  the real fetch/preserve logic offline.
- The pre-publish compat window is analyzable: the old image's
  `resolveEnvPath()` preferred `/opt/ai-engkit/.env.v2` and fell back to
  `/opt/ai-engkit/.env`, and the new compose mounts `./.env` at exactly
  that fallback path — so new compose + old image still boots and logs in.
  What breaks in the window is only the old Admin UI upgrade fetch
  (upstream `docker-compose.v2.yml` 404s after the rename).
- Tracked empty placeholder files (`admin-data-v2/upgrade-base.yml`, shared
  by prod and dev binds after the `admin-data/` consolidation) keep Docker
  from auto-creating a directory at the file bind source, which otherwise
  crash-loops ai-admin (`cannot create .../compose-upgrade-base.yml: Is a
  directory`). The install dir's copy is created by `install-v2.sh`
  `prepare_volumes()`; the repo copy serves checkout runs (manual prod and
  the dev stack).

## Side Effects / Tradeoffs

- Fresh-only scope is explicit: old-layout installs are not converted by
  the rename itself. (Superseded in part: `upgrade-v2.sh` later gained a
  backup-first legacy conversion for old-repository installs — see
  `cross-repo-v2-migration-evidence.md`, verified on `.199`.) The publish
  order remains a real operational constraint until `main` serves the
  standard names.
- A mirror-based pre-publish test runs the currently promoted `:latest`
  image, so it validates layout/install/boot/login/version-detection, not
  the new Admin code live — new Admin code is covered by the unit suite and
  a local boot smoke until promotion, after which `make upgrade` on the
  same host re-verifies the daily path.
- Sharing one tracked `admin-data-v2/upgrade-base.yml` between the prod and
  dev binds is safe because the dev stack's Admin upgrade is guard-blocked
  (`VERSION=dev`), so dev never writes the staged base; all other dev
  Admin state lives in the `admin-data-v2dev` volume.

## Evidence

- 2026-12-19 on `192.168.11.195` (Alpine 3.25.1, Docker 29.10.2, Compose
  v5.8.1, 2 cores / 3.9 GB RAM): fresh install via `file://` mirror of the
  working tree completed; both containers running, Admin healthy,
  OpenChamber 200, bare `docker compose config` resolved
  `docker-compose.yml` + `.env`.
- Admin login with the pre-seeded `.env` password returned 200; versions
  payload reported OpenCode v2.6.3 / OpenChamber 2.10.2.
- `opencode run --model opencode/big-pickle` replied as expected, and a
  second run invoked the `lean-ctx_ctx_shell` tool and returned its output.
- `make ps` / `make status` OK from the install directory; offline coverage
  in `test/test-install-fetch-assets.sh` (file:// upstream) and the
  prod/dev isolation sentinel in `test/test-compose-isolation.sh`.

## Related Files

- `install-v2.sh` — `REPO_URL`, `fetch_assets()`, `prompt_passwords()`
  precedence, `verify_bind_sources()`
- `upgrade-v2.sh` — `guard_line()`, `dc()` explicit pins, backup/rollback
  over `docker-compose.yml` + `.env`
- `docs/knowledge/architecture/v2-env-file-routing.md` — env source split
  (`.env` prod vs `.env.dev` dev) and the `--env-file` requirement
- `test/test-install-fetch-assets.sh` — offline file:// fetch-asset harness
- `test/test-compose-isolation.sh` — prod/dev render isolation guard with
  the production-sentinel leak assertion

## Tags

`fresh-install` `compose` `publish-order` `verification` `dood` `alpine`
