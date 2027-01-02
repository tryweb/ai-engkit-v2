# V2 acceptance matrix

`Audit` cases are required in both modes where applicable. `Full` adds the
listed cases. Expand each row for every applicable item unless noted otherwise.
Do not replace a blocked live check with a mock or an easier provider.

| ID | Mode | Case and passing evidence |
| --- | --- | --- |
| DEP-01 | Audit | `ai-dev` and `ai-admin` both match the expected release/image identities, are running/healthy as configured, and respond to bounded readiness probes. Check actual installed versions against candidate pins. Compare registry manifest digest to the corresponding repo digest, not the container image config ID. Distinguish intentionally pinned releases from current-channel tracking. |
| DEP-02 | Audit | Compare the backup for **this upgrade**, the Admin-declared state, and actual runtime state. Account for expected changes to Compose/overlays, env, providers, routing, lean-ctx, OpenChamber settings/projects, and maintenance/retention policy. Missing required baseline evidence is `BLOCKED`, not “no drift.” Check new startup logs for relevant regressions, without dumping them. |
| DEP-03 | Full | Upgrade a seeded prior-release stack through every applicable deployment path in scope (host and/or Admin UI). Check fresh boot separately. Verify preserved state, backup contents, real health after recreate, and rollback on a controlled failure. A sandboxed shell test does not prove the real pull/recreate path. |
| AGT-01 | Audit | For each enabled agent, record the effective agent identity, configured model chain, connected providers and available model IDs in the target project/location. Compare rendered Admin state with current configuration and runtime metadata. Separate `configured`/readiness, static Agent API model, historical last request, and fresh inference. |
| AGT-02 | Full | For each enabled subagent, have a real parent session delegate a harmless unique fixture with no explicit model override. Verify parent/child linkage, actual child agent, response, completion and current assistant-message provider/model metadata. Model must be in the effective chain; record head vs configured fallback. A normal named-agent prompt (including Admin Verify All) is useful corroboration, but not evidence of delegation. Run at least one chain from the OpenChamber UI. |
| AGT-03 | Full | Use isolated routing fixtures to simulate a recoverable primary failure and prove the next eligible configured fallback; verify an out-of-chain result is rejected or surfaced as a failure by the verifier. Check role boundaries with harmless fixtures: a permitted read succeeds and a disallowed action is absent or denied according to the effective policy, with no side effect. Do not induce real provider failures or change deployed routing. |
| MCP-01 | Audit | For each applicable MCP server record effective registration, expected enabled/auth state, and connection status. Compare configured visibility policy with the target; `connected` does not prove callable. |
| MCP-02 | Full | In the target managed session, discover the actual tool signature, call it and inspect its result: Context7 resolves/queries public docs; CodeGraph returns a known symbol from a fixture with a prepared index; Playwright navigates to a synthetic page and finds its heading; Google Docs reads an authorized fixture document. Use direct calls for lean-ctx; use the effective tool surface for custom servers and record a fixture probe per server. Also verify discovery/callability in each other supported session type affected by the upgrade, e.g. standalone. For denied roles, use a benign fixture to confirm the expected boundary, not a bypass attempt. |
| LCTX-01 | Audit | Check effective lean-ctx version, doctor/config, registration, and explicit-call policy; verify triage/redaction against the expected configuration and that automatic routing remains off. Compare available Admin config fields, not removed drift/status/doctor endpoints. |
| LCTX-02 | Full | In disposable, explicitly scoped fixtures, verify permitted `ctx_read`/`ctx_search`/`ctx_shell`, session and permitted knowledge continuity across calls/sessions, raw/expanded output against native evidence, fake-secret redaction, and rejection of a benign sentinel outside the allowed root. Verify role-specific shell/meta-tool permissions and unredirected native tools; do not weaken shell security, enable routing, or run G0–G4 as a release gate. |
| OC-01 | Audit | Inspect actual OpenChamber auth, project registration, unique IDs/paths, configured default model and update-notification state against expected settings; open an approved existing history fixture if available. Check missing/stale registration against intentionally managed scope, not every arbitrary folder. Do not auto-sync. |
| OC-02 | Full | In the real browser, select a seeded project, start a session, verify the effective default model and assistant streaming/completion with an approved request, reopen the persisted transcript, and confirm project/session scoping. Recreate/restart only the isolated target and verify persisted project IDs/paths, settings, and session history. |
| OC-03 | Full | Verify the image-managed update guard using the patch harness plus a safe candidate-image guard seam; verify notification suppression without starting an actual self-update. Do not use a latest-version CLI short-circuit as evidence that the guard ran. |
| ADM-01 | Audit | As a fresh authenticated browser session, verify login/logout, unauthorized page/API behavior as specified by current routes, and each current Admin page's navigation, heading, rendered non-secret state, and relevant console/network errors. Check desktop and the available responsive navigation. HTTP 200 alone is insufficient. |
| ADM-02 | Full | For each applicable mutable Admin control, exercise a successful fixture action and readback/effect; check validation/error handling and that rejected input leaves state unchanged. Include Projects registration, Providers, Agent Models, Env, Secrets, LeanCTX and OpenChamber settings. Verify immediate vs recreate-required behavior according to the current source. Verify auth/integrations with approved test accounts only. |
| ADM-03 | Full | With isolated data, exercise Upgrade progress/failure/rollback, DB health and backup/retention, host maintenance, and enabled Center/other integrations. Verify actual scheduler state, expected backup/restore effects, and removal limited to seeded data. Never run host cleanup against a shared DooD daemon: use a dedicated daemon or a fixture and mark unverified live scope. |

## Inventory prompts

- Admin: use `src/admin/server.ts`, `src/admin/routes/`, and
  `src/admin/views/layout.tsx`, plus links/actions within each page.
  Start with Dashboard/About/setup, Projects, Git Hosting/SSH, Google Docs,
  Providers, Agent Models, Secrets, Env, Versions & Upgrade, Host/DB
  Maintenance and retention, LeanCTX Config, Center Connection, and OpenChamber.
  A setup-only page can be tested on a fresh isolated instance.
- OpenChamber: enumerate enabled session/project features (such as project
  registration, worktrees, workflows or scheduling) and any changed feature.
  Add a case per enabled feature not covered above; exercise stateful actions
  only in the isolated target. For scheduling, use a bounded disposable fixture.
- Add cases for every changed surface and enabled integration not covered by
  the current matrix. Mark intentional disables `N/A` only with observed
  configuration and, where safe/applicable, the expected disabled behavior.
