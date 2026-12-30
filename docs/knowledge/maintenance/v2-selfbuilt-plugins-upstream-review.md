# V2 Self-Built Plugins: Upstream Review Cadence + Prod-Like Verification

## Context

- The V2 line ships two self-built behavioral plugins baked into the image:
  `b1-routing` (per-agent fallback chain + head enforcement, ~524 lines;
  `handleFailure` cognitive complexity 50) and `m3-enforcer` (todo
  continuation on idle, ~325 lines; `handleIdle` complexity 57). Sources:
  `src/v2-plugins/`; build/deploy mechanics and the lazy per-location load
  behavior are recorded in `docs/knowledge/tooling/v2-plugin-bake.md`.
- Self-building was a deliberate D1 decision (2026-09-29): no OMO-family
  runtime on V2, native agents + thin self-built mechanisms instead
  (`trial/DECISIONS.md` D1). OpenCode upstream has since grown native
  surfaces that overlap parts of both plugins, so the maintenance question
  is now periodic: what can shrink or retire as upstream stabilizes?
- Separately, core operational paths (pull-based upgrade, DB maintenance
  backup/deletion) cannot be meaningfully verified in the dev stack —
  documented in `docs/knowledge/architecture/dev-verification-limitations.md`.
  Dev proves build/UI mechanics; prod-like hosts must prove the rest.

## Problem

Without a review cadence, self-built plugins accrete: each upstream release
is checked for "does it still load" but not for "does upstream now cover
this mechanism natively". The known upstream candidates as of 2026-12:

- **Retry hook** (`ctx.session.hook("retry", ...)` in the V2 plugin API):
  plugins can override the retry decision and delay after OpenCode's own
  failure classification. Overlaps `b1-routing`'s failure handling, but
  b1 also owns per-agent fallback chains, head enforcement, and
  caller-model last resort — none of which a retry-decision hook expresses
  on its own. (https://opencode.ai/docs/build/plugins/server)
- **`experimental.model.resolve` hook**: can swap the model for a same-provider
  request before dispatch. Marked experimental; same-provider only, so it
  cannot replace cross-provider fallback chains. Treat as watch-only.
- **Native Session Goals / Loops**: OpenCode V2 carries goal/loop behavior
  natively (also used by this repo's guidance). Overlaps `m3-enforcer`'s
  idle todo-continuation only partially — enforcer watches the repo's own
  todo store semantics, not session goals.

Adopting any of these on announcement alone would repeat the shim-contract
mistakes rejected in D1 (options B/C). Each needs load + behavior evidence
in this repo's harness first.

## Solution

### Review trigger: every `OPENCODE_CLI_VERSION` bump

When the Dockerfile pin moves, before promote:

1. Re-run the plugin-load evidence: `test/test-v2.sh cell1` still asserts
   both plugins are deployed **and** load (`setup start` per location;
   see `v2-plugin-bake.md` — activation is lazy per location, so the test
   activates a fresh location explicitly).
2. Check the three upstream candidates above against the then-current
   OpenCode docs/changelog:
   - retry hook: stable or still experimental? Does its decision surface
     cover per-agent chain advance, or only retry delay/veto?
   - model.resolve: graduated from experimental? Cross-provider?
   - Session Goals/Loops: does native behavior now cover repo todo-store
     continuation semantics that `m3-enforcer` implements?
3. Record the outcome as a dated addendum in this file (keep / shrink /
   retire per plugin). No addendum = no upstream-substitution claim.

### Addendum 2026-12-22 (OpenCode CLI 2.6.6 → 2.6.7 bump)

- Release-note scan of upstream v2.6.7 (2026-12-22): no graduation of the
  retry hook or `experimental.model.resolve`, and nothing covering the repo
  todo-store continuation semantics. **Keep both plugins** as the mechanism
  of record; no shrink/retire claim.
- Upstream touched the plugin-ABI schema (`schema/v2.json`,
  `opencode-plugin.d.ts`); the baked plugins are rebuilt against
  `@opencode/plugin@2.6.7` in the image build and were verified loading in
  the isolated eval stack (`setup start` logged for both on fresh-location
  activation, equivalent to `test-v2.sh cell1`'s load assertion).
- Upstream removed the agent `wait` **tool**; the HTTP endpoint Admin uses
  (`POST /api/experimental/session/{id}/wait`) is unaffected — probed `204`
  on a live session in the eval stack (stable `/api/session/{id}/wait`
  remains `404`, as before).

### Addendum 2026-12-30 (OpenCode CLI 2.6.7 → 2.7.0 bump)

- Release-note scan of upstream v2.7.0 (2026-12-29): the retry hook remains
  documented as a session hook; `experimental.model.resolve` remains
  experimental and same-provider-only; nothing indicates native Session
  Goals/todo-store continuation now covers `m3-enforcer`. **Keep both
  plugins** as the mechanism of record; no shrink/retire claim.
- Upstream 2.7.0 changes checked against AI-EngKit: standalone `webfetch`
  removed (`fetch()` in Code Mode, still gated by the `webfetch` permission)
  → `.opencode/agents/librarian.md` URL-fetch guidance updated; `opencode api`
  no longer appends a trailing newline on non-TTY output (Admin parses JSON
  without relying on it); `subagent_join`, `codemode_shell_timeout`,
  `opencode_api`, `compaction_jobs`, `litellm_gateways` graduated (no repo
  experimental config); Git project IDs are normalized (sessions, automations,
  saved permissions migrate automatically).
- Plugin ABI: baked plugins rebuilt against `@opencode/plugin@2.7.0`; the
  isolated candidate stack (OpenCode 2.7.0, lean-ctx 3.12.31, OpenSpec 2.5.0,
  OpenChamber 2.12.1, Bun 1.5.0) loaded both (`setup start` logged on
  fresh-location activation), had 5/5 MCP connected, passed admin integration
  11/11, and a headless `opencode/big-pickle` smoke replied `OK`.
- Final dev image (`43e3ad6fe623`): `test/test-v2.sh` exit 0,
  `test/test-v2-admin-integration.sh` 11/11, host
  `(cd src/admin && bun test --isolate)` 1612 pass / 10 skip / 0 fail.

Until then: `b1-routing` and `m3-enforcer` remain the mechanism of record.
Complexity hotspots (`handleFailure`, `handleIdle`) are refactoring debt to
pay down opportunistically, not rewrite triggers.

### Prod-like verification runbook (upgrade + DB maintenance)

The upgrade path itself is health-gated in `upgrade-v2.sh` (`wait_healthy`
polls `State.Health.Status`, falling back to `running` only when a service
defines no healthcheck). What dev cannot prove must be exercised by hand on
a prod-shaped host (image-pull compose, bind-mounted install dir) before a
release is called verified:

1. **Upgrade drill**: run `./upgrade-v2.sh` on the prod-like host; confirm
   `V2 services healthy` is reached (not merely containers running), env
   merge only appends new keys, and `backup_v2_<timestamp>/` exists.
2. **Rollback drill**: `./upgrade-v2.sh --rollback` to the pre-upgrade
   backup. Note the documented limit: rollback restores Compose/env files;
   a moving tag may resolve to a different digest — preserve the previous
   version tag/digest and verify the DB snapshot independently (README
   "Upgrade and rollback").
3. **DB maintenance drill**: trigger a manual maintenance run; verify the
   backup artifact is actually written before any retention deletion, and
   that deletion only occurs behind the prior-success gate. In dev this
   fails closed before deletion (named-volume backup target) — expected,
   not a pass.
4. Record host, image digest, and outcomes in the release notes or a dated
   knowledge entry; a dev-only green run is not upgrade evidence.

### External-harness experiment policy (trigger-based, no standing benchmark)

Pi-family runtimes (Pi, oh-my-pi/OMP, senpi, OmO Native) and LSP-backed
agents are **not** standing evaluation targets. An experiment is justified
only by a concrete, documented pain point in real V2 work (e.g. repeated
cross-file rename errors, long-task failure patterns), and then:

- scope to 3–5 tasks of that single capability class, same model pairing,
  isolated environments, recorded cost/success/manual-fix counts;
- decide on that evidence only; a win on one capability class does not
  justify a runtime migration (Web UI, Admin, permissions, MCP wiring,
  session storage all move with the runtime).

## Why It Works

- It converts "are we too conservative?" from opinion into a per-release
  checklist with named upstream surfaces and explicit adoption criteria
  (stable API + in-harness load/behavior evidence), consistent with D1's
  contract-first rejections.
- It keeps the verification burden where the risk is: the phases dev
  structurally cannot exercise (image-pull upgrade, backup-then-delete)
  get a named prod-like drill instead of false confidence from dev greens.

## Side Effects / Tradeoffs

- Review addenda are manual discipline; skipping the OpenCode-bump check
  silently returns to accretion. The checklist is intentionally short.
- Upstream experimental hooks (`model.resolve`, GUI plugins on web/remote)
  may graduate quickly; the per-bump check exists so graduation is noticed
  within one release cycle rather than rediscovered by accident.
- The prod-like drill needs a sacrificial prod-shaped host; scheduling it
  is release overhead this project accepts for its upgrade/rollback claim.

## Evidence

- `src/v2-plugins/b1-routing/index.ts` (524 lines, `handleFailure`),
  `src/v2-plugins/m3-enforcer/index.ts` (325 lines, `handleIdle`).
- `docs/knowledge/tooling/v2-plugin-bake.md` (bake mechanics, lazy
  per-location loading, CI load assertions, run 37862545802).
- `trial/DECISIONS.md` D1 (no OMO-family runtime; shim-contract rejections).
- `upgrade-v2.sh` `wait_healthy()` (health polling with no-healthcheck
  running fallback) and `merge_env()` (append-missing-keys only).
- `docs/knowledge/architecture/dev-verification-limitations.md` (dev vs
  prod verification split), README "Upgrade and rollback" (rollback digest
  caveat).
- OpenCode V2 plugin server docs (retry hook, experimental model.resolve):
  https://opencode.ai/docs/build/plugins/server

## Related Files

- `src/v2-plugins/b1-routing/`, `src/v2-plugins/m3-enforcer/`
- `entrypoint.d/08-deploy-v2-plugins.sh`
- `docs/knowledge/tooling/opencode-v2-migration-watch.md`
- `Dockerfile` (`OPENCODE_CLI_VERSION` pin — the review trigger)

## Tags

- v2-plugins
- upstream-watch
- maintenance
- upgrade
- verification
