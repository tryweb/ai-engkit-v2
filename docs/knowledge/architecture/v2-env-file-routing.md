# V2 Env File Routing (Standard `.env`)

## Context

The V2 line ships a single template, `.env.example`, with standard Compose
names: production uses `.env`, and the dev stack uses its own independent
source, `.env.dev`. Inside the containers both resolve to the same path,
`/opt/ai-engkit/.env` — mirroring the single-filename property that keeps
the Admin env read/write path free of per-context aliasing.

## Problem

Previously production used `.env.v2` while dev/CI used `.env`, at two
different in-container paths (`/opt/ai-engkit/.env.v2` vs `.env`). Code
that reads env and compose `env_file` entries each needed a per-context
alias, and any missing alias failed silently (`required: false`): an
Admin-side recreate dropped `OPENCHAMBER_UI_PASSWORD`, OpenChamber refused
to bind `0.0.0.0`, ai-dev crash-looped, and the Projects list rendered
empty while every API returned 200.

## Solution

One in-container path end to end; host files split by purpose:

| Consumer | Path used | Wiring |
|---|---|---|
| Production host file | `.env` (from `.env.example`) | created by `install-v2.sh` (`ENV_FILE=".env"`) |
| ai-dev container env (prod) | `.env` (relative `env_file`) | resolves against the install dir on host runs, against `/opt/ai-engkit` on Admin-side runs — the same filename exists in both |
| ai-admin read/write | `/opt/ai-engkit/.env` | single bind `./.env:/opt/ai-engkit/.env:rw` |
| Compose `--env-file` flags (Admin) | `resolveEnvPath()` | `/opt/ai-engkit/.env` on prod and dev |
| Dev stack host source | `.env.dev` (from `.env.example`) | `docker-compose.dev.yml` `env_file` entries point at `.env.dev`; every dev command passes `--env-file .env.dev` explicitly |

Admin code resolves the single path unconditionally
(`resolveEnvPath()` in `src/admin/lib/env.ts`); there is no line-aware
selection and no fallback.

The dev `--env-file` flag is load-bearing: a bare
`docker compose -f docker-compose.dev.yml ...` auto-loads `./.env` (the
production file, when present in the same directory) for variable
substitution and leaks production passwords/settings into dev. Passing
`--env-file .env.dev` suppresses that default load (verified by render
experiment and by the sentinel assertion in
`test/test-compose-isolation.sh`).

Password semantics are unchanged and independent of filename:

- `ADMIN_PASSWORD` is read from the env file on every request
  (`src/admin/lib/auth.ts` `getPassword()`), so saving it in the env editor
  takes effect immediately without any restart.
- `OPENCHAMBER_UI_PASSWORD` is injected into ai-dev once at container
  creation via `env_file`; changing it requires the env editor's
  **Restart ai-dev** button (`POST /api/env/restart`) before OpenChamber
  picks it up.

## Why It Works

Compose resolves a relative `env_file` against the compose file's
directory, and both directories that can host the Admin (the install dir
bind and the dev `admin-data-v2dev` volume, whose `/opt/ai-engkit/.env` is
generated at startup from the `.env.dev` injection) carry `.env`. There is
no alias to forget and no second entry to keep in sync; a missing file in
either context is a single obvious absence instead of a silent partial
load.

## Dual-Layout Exception (V1-Switched Directories)

A directory switched from V1 by `upgrade.sh --to-v2` keeps the V2 pair as
`docker-compose.v2.yml` + `.env.v2` beside the untouched V1 `.env`. There
the single-filename property cannot hold on the host side, so the
dual-layout transform (`transform_compose_binds_for_dual_layout` in
`upgrade-v2.sh`, mirrored by `transformComposeBindsForLegacySources` in
`src/admin/lib/upgrade.ts`) rewrites the fetched standard-name base:

- `env_file` path `.env` → `.env.v2`, and `required: false` → `true`
  (dual detection guarantees `.env.v2` exists on the host; a missing
  in-container file must fail the recreate loudly, not silently drop
  every `env_file` variable — the failure that crash-looped ai-dev
  without `OPENCHAMBER_UI_PASSWORD`, issue #1).
- ai-admin binds the same host file at **both** targets:
  `./.env.v2:/opt/ai-engkit/.env:rw` (the Admin code's hardcoded path)
  **and** `./.env.v2:/opt/ai-engkit/.env.v2:rw` (so the rewritten
  `env_file` resolves when Compose runs from inside ai-admin against
  `/opt/ai-engkit/compose.yml`).

Standard and legacy-converted layouts are untouched by this exception.

## Side Effects / Tradeoffs

- `entrypoint.d/00-fix-perms.sh` touches only `/opt/ai-engkit/.env`.
- Rollout is atomic by construction for fresh installs: `install-v2.sh`
  fetches the new compose and the `:latest` image (promoted from the same
  `main`) together. Deploying the new compose with an old image (or vice
  versa) breaks Admin login because the env bind path and the Admin read
  path moved together — publish/promote the image before the install-side
  config lands on `main`.
- `.env` and `.env.dev` are both gitignored and never committed; only
  `.env.example` is tracked.

## Evidence

- `docker-compose.yml`: single `env_file: .env`, single bind
  `./.env:/opt/ai-engkit/.env:rw`, `./docker-compose.yml:/opt/ai-engkit/compose.yml:rw`.
- `docker-compose.dev.yml`: `env_file` entries point at `.env.dev`;
  prescribed commands pass `--env-file .env.dev`.
- `src/admin/lib/env.ts` `resolveEnvPath()`; call sites in `upgrade.ts`,
  `restart-ai-dev.ts`, `compose-overlay.ts`, `agent/commands.ts`,
  `db-maintenance.ts` evaluate it per call.
- `test/test-compose-isolation.sh` sentinel render: a production `.env`
  beside the dev stack does not leak into the dev-rendered config.

## Related Files

- `.env.example` — the single tracked template (includes
  `BREW_PACKAGES` / `BUN_PACKAGES` diagnostics defaults)
- `docker-compose.yml` — prod routing
- `docker-compose.dev.yml` — dev routing (requires `.env.dev`)
- `install-v2.sh` / `upgrade-v2.sh` — prod `ENV_FILE` definitions
- `src/admin/lib/env.ts` / `src/admin/lib/auth.ts` — read path and live
  password check
- `src/admin/routes/env.ts` — env editor save + restart endpoints

## Tags

`v2-branch` `env` `compose` `env_file` `openchamber` `admin` `password`
