# OpenChamber Upgrade Integration Verification

## Context

AI-EngKit installs `@openchamber/web` in `Dockerfile` and couples the runtime
to OpenChamber through Docker startup, `settings.json`, project registration,
the Admin Dashboard, and end-to-end tests. An OpenChamber version bump must
therefore be validated as an integration change, not only as an npm install.

## Problem

An upgrade can build successfully while breaking one of the local contracts:

- Bun or OpenChamber version metadata no longer matches the Dockerfile pins.
- `settings.json` loses required keys or changes the `projects[]` shape.
- Startup reconciliation drops or duplicates registered projects.
- Admin tests report misleading 401 failures because the persistent admin
  volume's `.env` password differs from the Compose default.

## Solution

Run this procedure for every OpenChamber upgrade:

1. **Change the pin in the Dockerfile.** Update `ARG OPENCHAMBER_VERSION` in
   `Dockerfile`; this is the single source of truth on both release lines. On
   V2, `docker-compose.v2.dev.yml` forwards bare build-arg keys and must not
   define duplicate version defaults. Prefer one package change per upgrade
   unless the update request explicitly includes other packages.
1b. **Register the new version with the update guard.** `scripts/patch-openchamber-update-guard.py`
   is fail-closed: `VERSION_PATCHES` lists every supported OpenChamber version
   and the build dies at step 18/49 with
   `unsupported pinned version 'X.Y.Z'` until the new one is added. Unpack the
   published tarball, classify the three anchors with the module's own
   `check_version`/`classify`, then add `"X.Y.Z": PATCHES_V2` with a comment
   naming which guarded file drifted (if any). Unchanged files need no new
   patch table; anchor drift must still fail the build closed.
1d. **Prove the CLI guard at the seam, not via `openchamber update`.** When the
   pinned version is already npm-latest, `openchamber update` short-circuits
   (`you are running the latest version`, exit 0) before reaching
   `executeUpdate`, so its exit code proves nothing about the guard. Call the
   guarded seam directly inside the candidate image:

   ```bash
   docker exec <candidate> bun -e 'const m = await import("/home/devuser/.bun/install/global/node_modules/@openchamber/web/build/server/lib/package-manager.js"); console.log(JSON.stringify(m.executeUpdate("bun", {})))'
   ```

   Expect the image-managed refusal `{"success":false,"exitCode":1}` with no
   spawn. Verified 2026-12-19 against `@openchamber/web@2.11.0` in the
   isolated eval image (v2.2.2 evaluation); the HTTP guard routes likewise
   sit behind UI auth (401 unauthenticated), so the harness's dynamic 409
   assertions remain the HTTP-side evidence.
1c. **Check the OpenCode floor.** OpenChamber release notes state the minimum
   supported OpenCode version (e.g. `2.5.3` → "Bundled OpenCode updated to
   2.2.0, now the minimum supported version"). Never ship an older
   `OPENCODE_CLI_VERSION` than that floor.
2. **Check derived versions.** Run:

   ```bash
   .opencode/scripts/check-versions.sh check
   ```

   Confirm `OPENCHAMBER_VERSION` and its derived `BUN_VERSION` are `OK current`.
3. **Build and recreate both services.**

   ```bash
   docker compose -p dev -f docker-compose.dev.yml build ai-dev
   docker compose -p dev -f docker-compose.dev.yml up -d ai-dev ai-admin
   ```

4. **Run runtime smoke tests.**

   ```bash
   ./test/run-tests.sh ai-engkit-dev
   ./test/test-openchamber-settings-seed.sh
   bun test src/admin/routes/projects-registration-guard.test.ts \
     src/admin/routes/project-sync.test.ts
   ```

5. **Run Admin and browser checks.** If the persistent admin volume has its own
     `.env`, pass that password to the test process without printing it:

   ```bash
   ADMIN_PASSWORD="$(docker exec ai-engkit-admin-dev sh -c \
     "sed -n 's/^ADMIN_PASSWORD=//p' /opt/ai-engkit/.env 2>/dev/null")" \
     ./test/test-admin.sh
   ADMIN_PASSWORD="$(docker exec ai-engkit-admin-dev sh -c \
     "sed -n 's/^ADMIN_PASSWORD=//p' /opt/ai-engkit/.env 2>/dev/null")" \
     ./test/test-admin-ui.sh
   (cd e2e && ADMIN_PASSWORD="$(docker exec ai-engkit-admin-dev sh -c \
     "sed -n 's/^ADMIN_PASSWORD=//p' /opt/ai-engkit/.env 2>/dev/null")" \
     bunx playwright test admin-p1-p2.spec.ts)
   ```

6. **Compare settings and registrations across restart.** Record a summary of
   `defaultModel`, `showOpenCodeUpdateNotifications`, project count, unique
   project IDs, unique project paths, and sorted project entries; restart
   `ai-dev`; record the same summary and require an exact match.

## Why It Works

The checks cover the complete local contract: image contents and versions,
settings migration/backfill, API-level registration guards, Admin routes and
UI, and browser-visible behavior. Comparing the normalized settings summary
before and after restart detects both destructive migration and duplicate
registration without depending on volatile timestamps or unrelated settings.

## Side Effects / Tradeoffs

- `docker compose up -d` recreates the development containers but preserves
  named volumes; do not use `down -v` during this verification.
- Admin tests can mutate their test fixtures and provider state; use the
  existing test cleanup and inspect the persistent volume afterward.
- The Compose default `ADMIN_PASSWORD` is not authoritative once a persistent
  `/opt/ai-engkit/.env` exists; using the stored value avoids false 401 failures
  without resetting credentials.
- A passing build does not prove `settings.json` compatibility; the restart
  comparison remains mandatory.

## Evidence

The OpenChamber `1.19.0 → 1.20.0` upgrade was validated with:

- Docker image build succeeded; both services ran from the rebuilt image.
- `test/run-tests.sh`: **128 passed, 0 failed**; runtime reported
  `openchamber version (1.20.0)`.
- Settings seed/backfill tests passed.
- Project registration and sync tests: **15 passed, 0 failed**.
- Version check reported `OPENCHAMBER_VERSION=1.20.0` and
  `BUN_VERSION=1.3.14` as current.
- Admin API: **21 passed, 0 failed**; Admin UI: **69 passed, 0 failed**.
- `admin-p1-p2.spec.ts`: **7 passed**.
- `settings.json` remained stable across restart: 4 projects, 4 unique IDs,
  and 4 unique paths before and after.

## Evidence (2026-12-22, 2.11.1 → 2.11.2 eval)

- Guard anchors verified against the published `@openchamber/web@2.11.2`
  tarball (sha256 `71a43d91…`): `classify` = apply ×3;
  `package-manager.js`/`routes.js` byte-identical to 2.11.1,
  `openchamber-routes.js` drift outside the anchor. Registered
  `"2.11.2": PATCHES_V2_8_0`; harness 28 passed incl. published-package run.
- Isolated eval stack (candidate built by `--build-arg`, fresh volumes):
  serve healthy, CLI guard seam refuses, both baked plugins load, Admin's
  experimental wait endpoint probes 204.
- Migration: a live 2.11.1 `settings.json` copied into the 2.11.2 eval
  stack survived boot + restart with identical `defaultModel`, project
  count/IDs/paths. Fresh-install volumes have no `settings.json` until
  first setup — the restart-stability comparison needs a seeded file.

## Evidence (2026-12-24, 2.11.2 → 2.12.0)

- Derived pins: `OPENCHAMBER_VERSION` `2.11.2 → 2.12.0`; the release's
  `packageManager` moved Bun to `bun@1.5.0`, so the derived `BUN_VERSION` moved
  `1.4.5 → 1.5.0` (`check-versions.sh outdated` clean afterward).
  `OPENCODE_CLI_VERSION` stayed `2.6.7`, matching the release's
  `@opencode/client`/`@opencode/schema` 2.6.7 and `engines.opencode >=2.2.4`.
- Guard anchors verified against the published `@openchamber/web@2.12.0`
  tarball (sha256 `408f39b95cf0656a86bcff203b22f3f40240ccd17106291a48b0556f465ab4ab`):
  `classify` = apply ×3, all unique; `routes.js` byte-identical to 2.11.2,
  `package-manager.js` and `openchamber-routes.js` drift outside the anchors.
  Registered `"2.12.0": PATCHES_V2_8_0`; harness 28 passed incl. published
  package run and second-run byte identity.
- Bun 1.5.0 resume semantics exposed two fragile fake-timer assertions in
  `agent/client.test.ts`: one `await Promise.resolve()` no longer drained the
  heartbeat status chain to `socket.send`. Replaced with a bounded
  `flushMicrotasks()` drain; no production code changed.
- Final image (`80c8279b71f0`): image unit suite **1571 pass, 9 skip, 0 fail**
  and Admin typecheck pass; `test/test-v2.sh` exit 0 (cells 1–3, incl. headless
  Chromium/pw-mcp); `test/test-v2-admin-integration.sh` 11/11 pass.
- CLI guard seam in the live container returned `{"success":false,"exitCode":1}`
  (image-managed refusal); `openchamber --version` 2.12.0, `bun --version` 1.5.0.
- OpenChamber 2.12.0 nests `7zip-bin` under `@openchamber/web/node_modules`
  instead of hoisting it to the Bun global root; the old exact-path Windows
  cleanup left `win/{x64,ia32,arm64}/7za.exe` in the image, and CI `scan-v2`
  failed with 14 new High 7-Zip findings. The Dockerfile now removes every
  `7zip-bin` directory in both global-install layers (the package is imported
  only by Windows `.bz2` model extraction), and `test-v2.sh` cell1 asserts none
  remain.
- Settings summary survived `docker restart ai-engkit-v2dev` unchanged:
  `defaultModel=opencode/big-pickle`, `showOpenCodeUpdateNotifications=false`,
  2 projects / 2 unique IDs / 2 unique paths before and after.

## Evidence (2026-12-27, 2.12.0 → 2.12.1 + lean-ctx 3.12.27 → 3.12.29)

- Derived pins: `OPENCHAMBER_VERSION` `2.12.0 → 2.12.1`; the release's
  `packageManager` stayed `bun@1.5.0`, so `BUN_VERSION` remained `1.5.0`.
  `LEANCTX_VERSION` `3.12.27 → 3.12.29`. `OPENCODE_CLI_VERSION` stayed
  `2.6.7`, matching the release's `@opencode/client`/`@opencode/schema`
  2.6.7 and `engines.opencode >=2.2.4`; `check-versions.sh outdated` exited 0
  afterward.
- Guard anchors verified against the published `@openchamber/web@2.12.1`
  tarball (sha256 `f26bd5669f865740a8dbd23a0b545d07af0472480b0805c7df20ff3fece383aa`):
  `classify` = apply ×3, all unique. All three guarded files drifted outside
  the anchors: `openchamber-routes.js` gained models.dev selection filtering
  and simplified `/api/zen/models` error handling; `package-manager.js`
  refactored package-manager detection into a worker probe and dropped null
  checks; `routes.js` shares `compareVersions` from `version-order.js`.
  Update/upgrade route endpoint sets identical to 2.12.0. Registered
  `"2.12.1": PATCHES_V2_8_0`; harness 28 passed incl. published package run
  and second-run byte identity.
- Final image (`a2d81452b24e`): `openchamber --version` 2.12.1,
  `lean-ctx --version` 3.12.29, `bun --version` 1.5.0, `opencode --version`
  2.6.7. CLI guard seam returned `{"success":false,"exitCode":1}`
  (image-managed refusal).
- `bun test --isolate src/`: **1595 pass, 10 skip, 0 fail** across 113 files;
  `test/test-v2.sh` exit 0 (cells 1–3); `test/test-v2-admin-integration.sh`
  11/11 pass.
- Settings summary survived `docker restart ai-engkit-v2dev` unchanged:
  `defaultModel=opencode/big-pickle`, `showOpenCodeUpdateNotifications=false`,
  2 projects / 2 unique IDs / 2 unique paths before and after.
- Deferred vulnerability register Active section is empty; no rows resolved.

## Related Files

- `Dockerfile`
- `docker-compose.dev.yml`
- `.opencode/scripts/check-versions.sh`
- `entrypoint.d/lib-openchamber-settings.bash`
- `scripts/reconcile-openchamber-projects.sh`
- `src/admin/lib/openchamber-projects.ts`
- `src/admin/routes/projects-registration-guard.test.ts`
- `src/admin/routes/project-sync.test.ts`
- `test/run-tests.sh`
- `test/test-admin.sh`
- `test/test-admin-ui.sh`
- `e2e/admin-p1-p2.spec.ts`

## Tags

`openchamber` `upgrade` `docker` `settings` `project-registration` `regression-testing`
