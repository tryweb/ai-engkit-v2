# Google Docs/Sheets OAuth via Admin, consumed by sessions through a local MCP server

## Context

OpenCode sessions in ai-dev could not open Google Docs that require authorization: `webfetch` receives the Google sign-in redirect, so users had to copy/paste private documents into chat by hand. The instance already had the analogous gh/glab pattern (Admin-initiated OAuth, tokens in ai-dev-only volumes, sessions inherit the identity) and a server-side OAuth precedent (`openai-oauth.ts`: pending flows server-side, tokens never reach the browser).

## Problem

Google cannot reuse the GitHub device-flow pattern: Google's limited-input device flow only allows `drive.file`/`drive.appdata`/YouTube/OpenID scopes, so it cannot read arbitrary Docs shared with the account. A shipped shared OAuth client is also not viable (Google verification/policy), so each installation must create its own client in its own GCP project. Additionally, External/Testing consent projects expire refresh tokens after ~7 days, and Docs/Sheets writes must follow the connected account's per-file Google permissions rather than any ai-engkit-side policy.

## Solution

- Admin page `/google-docs`: the operator saves their own GCP Web-application OAuth client (`client_id`/`client_secret` in `admin-data-v2/google-oauth-client.json`, mode `0600`, masked in UI, never in `.env` — provider-keys pattern), then completes an authorization-code + PKCE flow (scopes `documents`, `spreadsheets`, `openid email`; `access_type=offline`, `prompt=consent`) bound to the Admin session. The default redirect is `http://localhost:<ADMIN_V2_PORT>/api/auth/google/callback`; an HTTPS callback saved in the Admin page can instead select the public reverse-proxy URL without restarting.
- Callback exchanges the code server-side, fetches the account email, and writes the token record into ai-dev via `docker exec` stdin at `~/.config/google/tokens.json` (mode `0600`, atomic rename) in the new ai-dev-only `google-config-v2` volume. The browser never sees token material; reconnect overwrites the record; disconnect revokes at Google and deletes the record.
- Remote/headless completion: when the operator's browser is not on the Admin host (no local browser/X11), the localhost redirect cannot reach Admin — but the full redirect URL still appears in the browser address bar after consent. The page's "Finish connecting from another device" card accepts that pasted URL (`POST /api/google/manual-callback`, same session/state/PKCE checks as the callback) and completes the identical server-side exchange, so no per-deployment redirect registration is needed. Google's device flow cannot substitute: its scope whitelist excludes `documents`/`spreadsheets`.
- A baked stdio MCP server (`scripts/google-docs-mcp.ts` → `/usr/local/bin/google-docs-mcp`, like `pw-mcp`) registered in `entrypoint.d/02-init-config.sh` exposes `google_docs_read`, `google_docs_write` (append / replace-all via `batchUpdate`), `google_sheets_read`, and `google_sheets_write` (explicit-range update/append). It reads the token record on every call (connect/disconnect takes effect without restart), refreshes access tokens itself, and returns Docs content as Markdown / sheet values as Markdown tables. It is allow-listed for session agents including shell-denied ones (the lean-ctx read-only grant pattern), and fails soft with an explicit not-connected error before any connection exists.
- Write success is Google's decision: the full `documents`/`spreadsheets` scopes are requested, and Google enforces the connected account's ACL per file (viewer/commenter writes get 403, editors succeed). ai-engkit only constrains operation shapes (Docs append/replace-all; Sheets explicit-range update/append; no clear/delete/share/structural operations) and requires agents to confirm unspecified write targets with the user.

## Why It Works

- Authorization-code + PKCE is the only Google flow that can grant `documents`/`spreadsheets` scopes for arbitrary pasted URLs; the Admin server is the natural loopback listener and holds the client secret server-side.
- Placing the token record in an ai-dev-only volume written via `docker exec` mirrors gh/glab exactly: Admin orchestrates, sessions inherit, tokens survive ai-dev recreation, and no new host-visible credential path is created.
- Letting the MCP server own refresh keeps session tool results free of token material while making expiry transparent until the refresh token itself dies (Testing mode ~7 days), at which point status classification (derived from `connected_at`/`refresh_token_expires_in`) offers reconnect.
- A local stdio MCP server (not a CLI) works for shell-denied agents such as librarian; a hand-rolled JSON-RPC subset avoids adding an npm dependency for four one-way tools ( explicit pinned SDK was considered and rejected: `@playwright/mcp` brings the SDK only transitively, which is not a reliable import source for a baked script).

## Side Effects / Trade-offs

- Per-installation GCP setup is mandatory (enable Docs + Sheets APIs, External consent with self as test user, Web client). Testing-mode refresh tokens expire ~7 days after connect; the status page surfaces the estimate/countdown and reconnect is one consent click. Publishing the consent project removes the limit.
- The client secret exists in two `0600` stores (Admin config and the ai-dev token record) because the refresh owner runs in ai-dev; the alternative Admin-as-refresh-broker design was rejected as added surface for no benefit at this scale.
- No Drive API: no listing/search/export, no Slides, no comments, no document creation, no index-based Docs insertion (the Markdown read view exposes no stable indexes). A later `drive.readonly` change can layer onto the same connection.
- Sheets writes default to `USER_ENTERED` parsing (`RAW` available); Docs replace-all defaults to case-insensitive. Both defaults are stated in tool descriptions, and write results echo revision/counts for audit.
- Document/sheet content returned to sessions is untrusted input (prompt injection via shared files); read-only Docs scope no longer caps this, so write confirmations and Google ACLs are the mitigations.

## Evidence

- Unit tests: `src/admin/lib/google-auth.test.ts` (17 tests: PKCE vector, URL scopes, pending-flow single-use/session binding/expiry, exchange/refresh parsing, `0600` client store + masking, expiry classification incl. Testing estimate, token-record exec write/read and metadata-only status) — pass.
- Route/view tests: `src/admin/routes/google-auth.test.ts`, `src/admin/views/google-docs.test.tsx`, plus `/api/google/status` and `/google-docs` auth-guard tests in `src/admin/server.test.ts` — pass.
- MCP tests: `scripts/google-docs-mcp.test.ts` (21 tests: URL parsing/error taxonomy, Docs→Markdown conversion incl. tables/tabs/truncation, silent refresh + reauthorization error, 403/404 mapping, Docs append/replace-all request shapes, Sheets read/write incl. range-fit validation and first-grid-sheet selection, JSON-RPC handshake/tools with no token leakage) — pass.
- Runtime: `docker build --check` clean; full image build succeeded and the baked `google-docs-mcp` answered initialize/tools-list inside the built image; Playwright smoke (`e2e/google-docs.spec.ts`) passed against a locally running Admin (not-configured → configured, secret masked); `entrypoint.d/02-init-config.test.sh`, compose renders for prod/dev, and `test/test-compose-isolation.sh` (+ overlay allowlist sync) pass.
- V2 dev stack verification (2026-12-20): dev stack rebuilt with the new image (`docker compose --env-file .env.dev -f docker-compose.dev.yml -f /tmp/opencode/admin-bind-override.yml up -d`, the override replicating the pre-existing dev mounts); via the compose gateway `:8083`, unauthenticated status is 401, the Google page renders the derived `http://localhost:8083` redirect URI, client save masks the secret, Playwright smoke passes, dev ai-dev `opencode.json` contains the `google-docs` server + `google-docs_*` allow rule, the baked binary answers the MCP handshake and not-connected errors, fake-token calls against the real Google endpoints map 401/`invalid_grant` to the authorization-expired message, and `opencode mcp list` (from the workspace dir) reports `google-docs connected` alongside the other four servers. Fake test state was cleaned from the dev volumes afterward. After the manual-callback addition, the dev stack was rebuilt/redeployed again and rechecked live: the page renders the manual-completion card, malformed pastes return 400 guidance, and stale-state pastes return the expired-link guidance.
- Operator verification: live Google round-trip (real account, Docs write on owned/viewer-only files, Sheets update/append) was completed by the operator on 2026-12-21 — see `openspec/changes/archive/2026-12-21-google-docs-oauth/manual-verification.md` (operator live verification completed 2026-12-21).

## Related Files

- `src/admin/lib/google-auth.ts` — OAuth/PKCE/token lifecycle, expiry classification, token record persistence via `execInAiDev`
- `src/admin/routes/google-auth.ts` — client config, connect, callback, status, disconnect routes (+ page)
- `src/admin/views/google-docs.tsx` — Admin Google Docs page and callback result page
- `scripts/google-docs-mcp.ts` — baked stdio MCP server (Docs/Sheets read/write tools)
- `entrypoint.d/02-init-config.sh` — `google-docs` MCP registration + allow rule
- `docker-compose.yml`, `docker-compose.dev.yml` — `google-config-v2` volume (ai-dev only), `ADMIN_V2_PORT` pass-through to ai-admin
- `openspec/changes/archive/2026-12-21-google-docs-oauth/` — archived proposal/specs/design/tasks/manual verification checklist; synced main spec at `openspec/specs/google-workspace-access/spec.md`
- `docs/GOOGLE_AUTHENTICATION.md` — operator guide (GCP setup, Admin connect incl. manual paste, reconnect/rotation, troubleshooting)

## Tags

- google
- oauth
- pkce
- google-docs
- google-sheets
- mcp
- credentials
- admin
