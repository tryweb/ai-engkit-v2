# V2 Post-Upgrade Production Verification: Three-Way Config Comparison

## Context

After upgrading a V2 production install (`upgrade-v2.sh` on the host, or the
Admin UI one-click upgrade), an operator must confirm that the current Admin
configuration still matches expectations. The verification session typically
runs **inside** the production `ai-dev` container (`ai-engkit-v2`), reaching
`ai-admin` (`ai-engkit-admin-v2`) as a DooD sibling through the host Docker
socket (`docker ps` / `docker exec` / `docker inspect`).

`docs/knowledge/maintenance/production-verification-upgrade-env.md` is a
historical V1 plan and must not be executed against V2: it assumes port
`8080`, container names `ai-engkit` / `ai-engkit-admin`, and an env PUT
validation behavior that no longer exists. V2 production uses project `v2`,
chamber/admin published ports read from `CHAMBER_V2_PORT` / `ADMIN_V2_PORT`
in `.env` (defaults `8002` / `8082`), and container names
`ai-engkit-v2` / `ai-engkit-admin-v2`.

## Problem

Single-source checks produce false confidence after an upgrade:

- **Env file changed != applied.** `OPENCHAMBER_UI_PASSWORD` and
  `OPENCODE_SERVER_PASSWORD` only take effect on compose recreate;
  a `docker restart` alone does not re-read `.env`. `ADMIN_PASSWORD` is the
  opposite: re-read on every request, immediate.
- **Stale Admin image.** The Admin UI upgrade path recreates only `ai-dev`,
  never `ai-admin`. New Admin code is inactive until the host script
  recreates `ai-admin`, while the dashboard still looks healthy.
- **Digest shape confusion.** `docker inspect .Image` and
  `GET /api/versions/image` report the image (config) ID, while GHCR
  manifests report the manifest-list digest. Comparing those two shapes
  looks like a mismatch when the images are identical. Compare
  `RepoDigests` against the remote manifest digest instead.
- **"Pinned" is not "latest".** With `AI_ENGKIT_VERSION` set in `.env`,
  `GET /api/versions/check-update` returns `status:"pinned"` and
  `update_available:false`. That means "intentionally pinned", not
  "following the latest channel".
- **Outdated env validation test.** Current `PUT /api/env/:key`
  (`src/admin/routes/env.ts`) validates only that the value is a string and
  that `OPENCODE_PROVIDER` parses as JSON. The older plan's negative test
  (invalid port -> HTTP 400) would now **write** the bad value. Test the
  validation path through an invalid `OPENCODE_PROVIDER` JSON instead.
- **Endpoint relocation/removal looks like failure.** LeanCTX
  `drift`/`status`/`doctor` routes were deliberately removed (404 is
  expected). Maintenance endpoints live under `/api/admin/...`
  (e.g. `/api/admin/host-maintenance/schedule`,
  `/api/admin/retention-policy`, `/api/admin/db-maintenance/status`).
- **Effectiveness evidence can predate the upgrade.** Agent Models
  `effectiveness:"effective"` relies on historical last-successful-request
  metadata; after an upgrade this proves configuration consistency, not
  live inference. Inference verification sends real requests and consumes
  quota, so it stays opt-in.

## Solution

Run the checks in tiers, read-only first. Derive every port, gateway, and
path at runtime; never hardcode or guess them.

### Tier 0 — Anchor the stack

- Confirm the session is in the **production** container
  (`docker inspect $(cat /etc/hostname)` -> project `v2`, service `ai-dev`).
  A dev-stack session can only report dev state; mark production items SKIP.
- From inside `ai-dev`, `localhost:<admin-port>` does **not** reach the
  sibling `ai-admin`. Either `docker exec ai-engkit-admin-v2 curl
  http://localhost:8080/...` or derive the bridge gateway
  (`docker network inspect v2_default`) and call the published port.
- Record both containers' `Config.Image`, `State.Health.Status`,
  `State.StartedAt`, and `RestartCount`.

### Tier 1 — Version and image consistency

- Compare `RepoDigests` of the local image with
  `docker buildx imagetools inspect ghcr.io/tryweb/ai-engkit-v2:<tag>`
  manifest digest. Both containers must match; a mismatch is the
  stale-admin failure class.
- `GET /api/versions/image` (version string) and
  `GET /api/versions/check-update`: expect `update_available:false`;
  distinguish `pinned` (explicit `AI_ENGKIT_VERSION`) from up-to-date with
  `:latest`. `check-failed` or `version=dev` in production is a FAIL.
- `GET /api/versions` for component versions (OpenCode, OpenChamber,
  lean-ctx, gh, glab).

### Tier 2 — Baseline diff against the upgrade backup

The Admin UI upgrade leaves `/opt/ai-engkit/backups/pre-<timestamp>/`
inside `ai-admin` (host `./backups-v2`); the host script leaves
`backup_v2_<timestamp>/` in the install directory. Use the newest as the
expectation baseline:

- `.env`: added/removed keys must be only intentional merges; every
  pre-existing value must be unchanged. Compare non-secret values directly
  and secret values by `sha256sum` prefix (never print secret values).
- Compose file: byte-compare with the backup copy. Unexpected diffs are a
  FAIL; identical is the expected outcome when only the image changed.
- `openchamber-settings.json` in the backup: project paths must match the
  current `~/.config/openchamber/settings.json`.

### Tier 3 — Secrets and applied env

- `GET /api/secrets`: expect the three managed keys with `hasValue:true`
  and activation statuses (`ADMIN_PASSWORD` = `immediate`, the other two =
  `restart_required`). This endpoint never returns values; do not call the
  per-key `/value` endpoint for verification.
- Default-password check by hash/equality only: flag any managed password
  still equal to the `.env.example` defaults (`devonly` / `chamber`).
  A surviving default after upgrade is a WARN (successful but should be
  rotated via `/secrets`, followed by a restart).
- Applied state: compare `sha256` of each password from `GET /api/env`
  against `printenv` inside `ai-dev`. Mismatch on a `restart_required`
  secret = env-not-applied class; fix is `POST /api/env/restart` or
  `make up`, never a bare `docker restart`.
- Write smoke tests, same-value only on production: PUT a key back with its
  current value and read it back; PUT invalid `OPENCODE_PROVIDER` JSON and
  require HTTP 400 with the key unchanged.

### Tier 4 — Admin-managed persisted configuration

- **Providers:** `GET /api/providers` — configured set is the entries with
  `authStoreKeyPresent` / `oauthConnected` / `hasApiKey` / registry keys;
  require `error:null`. The untouched catalog majority is expected, not
  drift. `admin-data/provider-keys.json` content must survive the upgrade
  (V2 credentials primarily live in the Integrations auth store).
- **Agent Models:** `GET /api/agent-models` and `/policy`. Require every
  listed agent `providerConnected:true`, `invalid:false`, and `resolved`
  equal to the first entry of its configured chain; cross-check
  `routing.json` chains against `opencode.json` agent models (first chain
  entry). `/api/agent` reporting a different model is a known V2 property,
  not drift. Note which agents' `lastSuccessfulRequestAt` predates the
  upgrade — those are readiness-level evidence only.
- **LeanCTX:** `GET /api/leanctx/config` — the subset of keys present in
  `.baseline` must equal the baseline values unless a customization is
  expected. Removed drift/status endpoints returning 404 are expected.
- **Projects:** `GET /api/projects/sync` must return empty `missingInOC`
  and `staleInOC`; cross-check registration count in `settings.json`
  against workspace directory count. Never auto-remove stale entries.
- **Git/SSH:** git `user.name`, SSH public key count, `gh auth status`,
  `glab auth status` — presence/identity only.
- **Center agent:** when `CENTER_URL` is set, `GET /api/agent/status`
  must be `connected`; unset is a deliberate disabled state, not a failure.
- **Schedules:** db-maintenance status/schedule, host-maintenance
  status/schedule/policy, retention-policy — read-only; require
  started/enabled with a sane next evaluation time.
- **DB health:** `GET /api/db-health` for file size, freelist, and free
  disk space.

### Tier 5 — Pages, smoke, logs

- Authenticated GET of every nav page (`/`, `/projects`, `/providers`,
  `/agent-models`, `/secrets`, `/upgrade`, `/host-maintenance`,
  `/leanctx`, `/agent`, `/openchamber`, `/env`) must return 200 (a 404 on
  non-existent paths such as `/env-editor` is correct).
- Chamber published port returns 200 unauthenticated.
- One minimal model smoke with a free-tier model, e.g.
  `opencode run --model opencode/big-pickle "Reply with exactly: OK"`.
- `docker logs --since <StartedAt>` for both containers: error/fatal/
  panic/EBUSY/EACCES lines must be zero.

### Execution mechanics

- lean-ctx blocks inline `sh -c` and direct execution of non-allowlisted
  scripts from the host shell. Write the probe to a script file and run it
  container-side: `docker exec ai-engkit-v2 sh /tmp/<script>.sh` (the same
  pattern works for `ai-engkit-admin-v2`, which has `curl` but no `jq` —
  summarize JSON with `jq` on the ai-dev side).
- Login with the `ADMIN_PASSWORD` taken from the container's own
  environment inside the script; never echo it.
- Delete sensitive temp artifacts (cookie jar, saved `/api/env` JSON,
  providers response) immediately after the run.
- Report per item as PASS / FAIL / SKIP with one line of evidence
  (versions, counts, hash-prefix equality, HTTP codes), and classify
  failures: `stale-admin-image`, `env-not-applied`,
  `registration-drift`, `version-check-failed`, real config loss.
  Tier-2 remediation (recreate, password rotation, sync writes, agent
  model apply, leanctx apply, inference verify) requires explicit
  operator confirmation.

## Why It Works

- The three sources fail independently: the backup proves what the
  configuration **was**, the Admin API proves what it **declares**, and
  container env/inspect/logs prove what is **applied**. Upgrade bugs in
  this system (stale sibling image, env written but not recreated,
  registry reset with data intact) are each visible in exactly one source.
- Hash-prefix comparison of secrets verifies equality and default-value
  survival without ever exposing the values in logs or transcripts.
- Deriving ports/gateway from `.env` and Docker metadata keeps the same
  procedure valid for pinned, latest-tracking, and overlay deployments.

## Side Effects / Tradeoffs

- Readiness-level agent verification does not prove live inference after
  the upgrade; agents whose last successful request predates the upgrade
  remain unverified at inference level until a real request lands.
- A pinned `AI_ENGKIT_VERSION` makes `check-update` report `pinned`
  permanently; operators expecting automatic latest tracking must unpin
  deliberately and re-verify the tag exists in the v2 image repository.
- The same-value env write smoke still rewrites `.env` (mtime change);
  it is a no-op in content but should be disclosed in the report.
- Backup location differs by path (Admin UI: bind-mounted `backups-v2`;
  host script: install-dir `backup_v2_*`). If both upgrades ran, the
  newest backup of either kind is the valid baseline.

## Evidence

- 2026-12-20 production run on image `v2.2.5`: both containers healthy,
  `RestartCount` 0, started 07:25:31Z / 07:26:09Z; local `RepoDigests`
  `ghcr.io/tryweb/ai-engkit-v2@sha256:b66e4faa...` equals the GHCR
  manifest digest for `:v2.2.5`, while the image ID is
  `sha256:ce1e7517...` (the value also shown truncated by
  `/api/versions/image`).
- Backup `pre-2026-12-20T07-25-29-809Z`: `.env` zero added/removed/changed
  keys, `compose.yml` byte-identical, OpenChamber project paths identical
  (8 current = 8 backup = 8 workspace dirs), `provider-keys.json`
  preserved (17 bytes).
- `GET /api/versions/check-update` returned
  `{"current":"v2.2.5","latest":"","update_available":false,"status":"pinned","configured":"v2.2.5"}`.
- Secrets: all three `hasValue:true` with correct activation statuses;
  applied-env sha256 prefixes matched for all three passwords; equality
  check flagged `OPENCODE_SERVER_PASSWORD` still equal to the example
  default (length 7), the other two custom (length 24).
- Env smoke: same-value PUT round-tripped `{"ok":true}`; invalid
  `OPENCODE_PROVIDER` JSON returned HTTP 400 and left the key absent;
  unknown secret key returned HTTP 404.
- Providers: `error:null`, `invalid:false`; configured set =
  google (auth store + API key), openai (OAuth connected), opencode-go
  (auth store, 6 keys).
- Agent Models: 8 agents all `effectiveness:"effective"`,
  `providerConnected:true`, `invalid:false`, resolved == configured chain
  head; policy `{"mode":"economy"}`; catalog available.
- LeanCTX: every baseline key in the saved config equaled the image
  baseline (e.g. `compression_level:"lite"`, `permission_inheritance:"on"`).
- Center: `GET /api/agent/status` = `connected`, `last_error:null`.
  DB maintenance: idle, last success `2026-12-19T19:00:21Z`, next
  `2026-12-20T19:00:00Z`. Host maintenance and retention policies enabled
  (daily 03:00).
- All 11 authenticated pages HTTP 200; chamber 200; `opencode run
  --model opencode/big-pickle` replied `OK`; error-pattern log lines
  since container start: 0 in both containers.

## Related Files

- `docs/knowledge/maintenance/production-verification-upgrade-env.md` — historical V1 plan, superseded for V2 by this entry
- `docs/knowledge/patterns/compose-change-upgrade-checklist.md` — why the Admin UI upgrade does not recreate `ai-admin`
- `docs/knowledge/troubleshooting/admin-v2-stale-image-missing-feature.md` — stale sibling image incident pattern
- `docs/knowledge/architecture/admin-secrets-management.md` — secrets metadata API and activation statuses
- `docs/knowledge/architecture/v2-env-file-routing.md` — `.env` routing and immediate vs restart-required semantics
- `docs/knowledge/architecture/leanctx-simple-config.md` — removed drift/status surface
- `docs/knowledge/troubleshooting/v2-agent-model-verification-scope.md` — readiness vs inference boundary
- `src/admin/routes/env.ts` — current env PUT validation behavior
- `src/admin/routes/versions.ts` — check-update pinned semantics and digest sources
- `src/admin/routes/secrets.ts`, `src/admin/routes/agent-models.ts`, `src/admin/routes/leanctx.ts`, `src/admin/routes/project-sync.ts` — verification endpoints

## Tags

`v2` `upgrade` `verification` `production` `admin` `secrets` `dood` `digest`
