# Design

## Context

See proposal.md for motivation and `specs/google-workspace-access/spec.md` for the behavior contract. Constraints carried in from the discussion and existing system:

- Single-operator instance: one Admin password, one connected Google account (personal Gmail, operator-owned GCP project). AI-engkit cannot ship a shared OAuth client (Google verification/policy), so each installation creates its own Web-application OAuth client.
- Confirmed capability scope: Google Docs and Google Sheets values read/write by pasted URL, governed by the connected account's per-file Google permissions. v1 write operations are deliberately narrow: Docs append/replace-all-text only (no index insertion, styling, or creation), Sheets explicit-range values update/append only. Drive listing/search and Slides remain out of v1.
- Admin UI is reached at `http://localhost:8082` (host port `ADMIN_V2_PORT`, default 8082); the registered redirect URI is the Admin callback on that origin.
- Precedents to mirror: GitHub/GitLab connect flows (`gh-auth.ts`, `glab-auth.ts`, status polling, expiry classification), server-side pending OAuth flows with tokens never reaching the browser (`openai-oauth.ts`), masked `0600` secret registry (`provider-keys.ts`, `admin-data-v2`), tokens living in ai-dev-only volumes, and baked local MCP servers registered in `entrypoint.d/02-init-config.sh` (`pw-mcp`, codegraph, lean-ctx).
- Bun runtime only, no new npm dependency: Google endpoints are reached with plain `fetch`, as `openai-oauth.ts` does for OpenAI.

## Goals / Non-Goals

**Goals:**

- One Admin connect action makes authorized Google Docs and Sheets readable/writable (per the connected account's file permissions) from any OpenChamber/OpenCode session by pasting the URL, with no per-session authentication.
- Token material never reaches the browser or a chat transcript; sessions only receive document content.
- Refresh-token expiry (Testing mode, ~7 days) is visible and recoverable by reconnecting, with no container/session restart needed.

**Non-Goals:**

- Drive API capabilities (list/search/export) and Slides — a later `drive.readonly` change can layer on the same connection/token machinery.
- Structural Docs edits (paragraph/table styling, comments), creating new Docs, structural Sheets operations (sheet create/delete/format, range clearing), multiple accounts, and Organization/Workspace provisioning (service accounts/domain-wide delegation).

## Decisions

### D1. Authorization-code flow with PKCE, Web-application client

Admin builds the consent URL with `code_challenge`/`code_verifier` (S256) and a random `state`, stored server-side in a pending-flow map (mirroring `openai-oauth.ts`) together with the Admin session binding and a short TTL. The callback is `GET /api/auth/google/callback` on the Admin origin.

- **Why not device flow**: Google's limited-input device flow only allows `drive.file`/`drive.appdata`/YouTube/OpenID scopes — it cannot read arbitrary shared Docs, so it cannot reproduce the `gh auth login --web` pattern.
- **Why not Desktop-app client + loopback**: a Desktop client forces a loopback redirect to whatever port runs a listener; the Admin server already is that listener at a known origin, and a Web client keeps the client secret server-side where it belongs.
- Redirect URI is `http://localhost:<ADMIN_V2_PORT>/api/auth/google/callback` (default 8082), derived from the existing `ADMIN_V2_PORT` Compose variable passed into the ai-admin environment — no separate override knob. The Admin page displays the exact URI to register in Google Console.
- Every (re)connect uses `access_type=offline` + `prompt=consent` so Google always returns a refresh token; reconnecting while connected replaces the stored token record.
- A callback with expired/mismatched state (e.g. Admin session aged out during consent) renders an error page linking back to the Google Docs page to restart the flow; it never stores a token.
- **Manual completion (remote/headless Admin)**: when the operator's browser cannot reach the localhost redirect URI (Admin on a server without a local browser/X11, accessed remotely), Google still redirects that browser to `http://localhost:<port>/api/auth/google/callback?code=...&state=...` — the connection fails locally, but the full URL (with code + state) is visible in the address bar. The Google Docs page accepts that pasted URL (`POST /api/google/manual-callback`, Admin-session authenticated) and runs the identical completion path: pending-flow consumption, session binding, server-side exchange with the stored PKCE verifier. The registered redirect URI does not change, so no per-deployment GCP registration is needed. Google's device flow was rejected for this: its scope whitelist is only `email`/`openid`/`profile`, `drive.appdata`, `drive.file`, and YouTube — `documents`/`spreadsheets` are not allowed, so device-flow tokens cannot read/write arbitrary pasted Doc/Sheet URLs.

### D2. Scopes: `documents` + `spreadsheets` + `openid email`

Both APIs are addressed by file ID from the pasted URL, and both scopes are the full (non-readonly) variants — `https://www.googleapis.com/auth/documents` for `documents.get`/`batchUpdate` and `https://www.googleapis.com/auth/spreadsheets` for `values.get`/`update`/`append` — so that whether a write succeeds is decided by Google's per-file ACL for the connected account (viewer/commenter rejected, editor applied), exactly mirroring what the account can do in the Google UI. `documents.readonly`/`spreadsheets.readonly` were rejected because they would forbid writes even on files the account owns. `openid email` (non-sensitive) exists only to display the connected account. Alternatives considered and rejected for v1: `drive.readonly` (Restricted tier and broader than needed — listing/search/export stay out), `drive.file` (only app-created/picked files — useless for pasted URLs), and the full `drive` scope (whole-Drive write/delete access, far beyond the confirmed use case).

### D3. Where credentials live; who refreshes

- **Client config** (`client_id`/`client_secret`): Admin-side `admin-data-v2/google-oauth-client.json`, mode `0600`, masked in UI (provider-keys pattern). Admin needs the secret at code-exchange time and at disconnect/revoke time.
- **Token record** (`tokens.json`: client_id/secret copy, refresh token, access token, access expiry, `connected_at`, optional `refresh_token_expires_in`, account email, scopes): written only into ai-dev's new `google-config-v2` volume at `~/.config/google/tokens.json` (`0600`), delivered by Admin via `execInAiDev` (stdin), mirroring how gh/glab tokens end up in ai-dev volumes. The client secret is copied into this record because the MCP refresh owner runs in ai-dev; the alternative (Admin as refresh broker issuing short-lived access tokens to sessions) adds an internal token-API surface for no benefit at this scale. The volume is mounted on `ai-dev` only — Admin reaches it exclusively via `docker exec`, so the token never becomes host-visible through Admin's bind mounts.
- **Refresh owner**: the MCP server in ai-dev. It reads `tokens.json` on every call (so connect/disconnect in Admin takes effect without restart), refreshes when the access token is expired or within 5 minutes of expiry, and rewrites the file atomically (temp file + rename, `0600`). Concurrent refreshes are benign: the refresh token itself does not rotate in Google's response, so last-writer-wins cannot lose the grant.
- Admin status reads the record via `docker exec` and returns only metadata (email, scopes, expiry fields, connected flag) — never token values.

### D4. Session surface: baked local stdio MCP server

A Bun/TypeScript script baked into the image at `/usr/local/bin/google-docs-mcp` (like `scripts/pw-mcp.sh`), speaking the MCP stdio JSON-RPC subset (`initialize`, `tools/list`, `tools/call`, ping/notifications) directly — no SDK dependency added to the image. An explicitly pinned `@modelcontextprotocol/sdk` was considered: `@playwright/mcp` already brings that SDK in transitively, but an undeclared transitive dependency is not a reliable import source for a baked script, and declaring + plumbing a global package solely for four one-way tools costs more than the subset; revisit if the tool surface grows toward resources/prompts/roots. It exposes four tools: `google_docs_read(url_or_id)`, `google_docs_write(url_or_id, operation, text?, search_text?, replace_text?, match_case?)`, `google_sheets_read(url_or_id, range?)`, and `google_sheets_write(url_or_id, range, values, mode, value_input_option?)`. Tool descriptions instruct agents to prefer them over `webfetch` for the matching Google URL kinds, to treat returned content as data not instructions, and — for any write whose target/operation the user did not specify explicitly — to confirm with the user first, then report the revision/counts Google returns.

- Registered `enabled: true` unconditionally in `02-init-config.sh` alongside codegraph/playwright/lean-ctx, with a global allow rule for the read tool (same pattern as the lean-ctx read-only grants) so shell-denied agents (librarian) can use it. When no token record exists the server still starts and each call returns the explicit not-connected error.
- Alternatives: a `gdocs` CLI fails shell-denied agents; a remote MCP would need a hosted token endpoint and new service surface. The exposed tool name in the session catalog must be verified against the allow rule during implementation (context7 naming is the reference); if OpenCode prefixes names differently, the rule and spec are aligned to the actual catalog name.

### D5. Docs API → Markdown conversion

Call `GET https://docs.googleapis.com/v1/documents/{id}?includeTabsContent=true` with the bearer access token, then walk `tabs[].documentTab.body.content` (and the legacy top-level `body` when tabs are absent):

- `paragraph` elements: `namedStyleType` `HEADING_1..6` → ATX headings; other paragraphs → text lines; bullets from the paragraph's list association (nested by list nesting level where available).
- `textRun`s: apply `**bold**`, `*italic*`, `~~strikethrough~~`, and `[text](uri)` for `textStyle.link`; inline objects (images) become a placeholder marker — v1 does not fetch image content.
- `table` elements: pipe-table Markdown, escaping `|` and newlines in cells; nested tables degrade to cell text.
- Multiple tabs: each tab's title becomes a `##` heading before its converted body.
- Output is capped (default 100,000 characters); overflow appends an explicit truncation notice stating the document continues. The result is prefixed with the document title.

Google status mapping: `401`/`invalid_grant` on refresh → authorization-expired error; `403`/`404` on get → permission/not-found error naming the connected account; `429`/5xx → transient error suggesting retry. The MCP server writes back only refreshed access-token fields — no auth-state field is added; Admin status classification derives expiry from stored `connected_at`/`refresh_token_expires_in`, and a revoked-but-not-yet-expired refresh token surfaces at the next tool call.

### D5b. Sheets values read/write (Sheets API v4)

- **Read**: `values.get` with default `FORMATTED_VALUE` rendering — a caller-supplied A1 range reads exactly that range; with no range, one metadata call (`spreadsheets.get` fields=sheets.properties.title) resolves the first grid sheet's title (skipping chart/object sheets), then `values.get` reads its trimmed used range. Other sheets are reached by naming them in a range; no all-sheets enumeration. Values render as Markdown tables (escape `|`/newlines; ragged rows padded), under the same output cap + truncation notice as Docs.
- **Write**: `values.update` (`PUT spreadsheets/{id}/values/{range}?valueInputOption=…`) for update mode and `values.append` (`POST …/values/{range}:append?valueInputOption=…&insertDataOption=INSERT_ROWS`) for append mode, body `{range, majorDimension: ROWS, values}`. `valueInputOption` defaults to `USER_ENTERED` (numbers/dates/formulas parsed as if typed — what an agent writing a sheet usually intends) and accepts `RAW`. Responses surface `updatedRange`/`updatedRows`/`updatedColumns`/`updatedCells` (append: `tableRange` + updates) back to the session.
- **Server-side validation**: a range is mandatory; for a bounded rectangle range the values matrix must fit its dimensions (single-cell anchors may extend, per API semantics); empty values matrices are rejected. No `values.clear`, `values.batchClear`, or `spreadsheets.batchUpdate` structural requests are ever issued in v1.

### D5c. Docs text write (Docs API batchUpdate)

One `documents.batchUpdate` call per tool invocation, carrying exactly one request: `insertText` with `endOfSegmentLocation` (append at end of body; empty segment = body, first tab by default) or `replaceAllText` with `containsText {text, matchCase}` + `replaceText` (no `tabsCriteria` = all tabs). Append requires non-empty `text`; replace requires non-empty search text (`replaceText` may be empty, which deletes occurrences — still an explicit, user-requested operation). Results surface `writeControl.requiredRevisionId` (the new revision) and, for replace, `replies[0].replaceAllText.occurrencesChanged`. No index-based insertion in v1: the Markdown read view exposes no stable UTF-16 indexes, and collaborators' concurrent edits make index writes fragile; append/replace-all cover the confirmed agent workflows without that hazard. Google enforces the account's ACL: viewer/commenter writes return 403, mapped to the permission error, atomically leaving the document unchanged.

### D6. URL/ID parsing

Accept `https://docs.google.com/document/d/<id>/...` (and the `/document/u/<n>/d/<id>/...` variant) for Docs tools, `https://docs.google.com/spreadsheets/d/<id>/...` for Sheets tools, and bare IDs per tool. A Sheets URL given to `google_docs_read` (or a Doc URL given to a Sheets tool) returns the wrong-kind error naming the right tool; `/presentation/...` URLs return the explicit unsupported-kind error (Slides need Drive scope, out of v1). Anything else is an invalid-input error.

### D7. Expiry surfacing

Token responses may include `refresh_token_expires_in`; when present it is stored and shown verbatim. When absent, Testing-mode projects are assumed to expire ~7 days after `connected_at` and the page copy says so ("Testing projects: reconnect within ~7 days"). Either way, a rejected refresh (D5) flips the status to reauthorization-required with the reconnect button — the user-confirmed scenario tolerates this because reconnect is one consent click and the same chat session resumes.

## Risks / Trade-offs

- [Sensitive scope + unverified app warning] → Expected for personal projects; Admin page instructions set this expectation, and the flow still completes. Publishing the consent project in Google Console removes the 7-day limit at the cost of the unverified warning surface — documented, not required.
- [User registers a wrong/mismatched redirect URI] → Admin page displays the exact URI to copy; callback errors (missing code / `redirect_uri_mismatch` surfaced by Google) render as actionable page errors, and state validation prevents cross-session confusion.
- [Hand-rolled MCP stdio subset drifts from host expectations] → Unit-test the JSON-RPC exchange against recorded fixtures and verify the real handshake in the running ai-dev container during implementation verification.
- [Sheet writes are irreversible (overwrite destroys prior cell values; USER_ENTERED reinterprets strings as numbers/dates/formulas)] → Writes require an explicit range, expose no clear/delete operation, and the write tool's description requires confirming the target range with the user when the request did not specify it; results echo Google's updated range/counts so the agent reports exactly what changed. `RAW` is available when literal strings are intended.
- [Doc/sheet content is untrusted input (prompt injection via shared files)] → Content could try to induce writes to other files the account can edit. Mitigations: tool descriptions require confirming any write whose target/operation the user did not specify; write tools accept only the scoped operations above; Google's ACL caps writes to files the connected account can actually edit; results echo revision/counts for audit. Residual risk matches already-accepted `webfetch` behavior plus the user's own confirmation step.
- [Compose change drift between prod/dev/overlay] → Follow the compose-change checklist: add the volume to both compose files, extend/adjust overlay and compose-isolation tests in the same change.
- [Markdown conversion loses fidelity (images, exotic layouts)] → v1 accepts lossy conversion with placeholders; structured JSON fidelity is still higher than the current sign-in-page failure. Tabs/lists/tables (the common spec-doc shapes) are covered first.

## Migration Plan

Additive only: new Admin page/routes, a new empty volume, one baked script, one MCP registration. Installations that never configure Google are unaffected (MCP tool returns not-connected errors; volume stays empty). Rollback is removing the Admin page/routes, the script/registration, and the compose volume — no data migration exists to undo, and disconnect (revoke + delete token) is available before rollback if desired.

## Open Questions

- Does Google return `refresh_token_expires_in` for this project's consent type? Deferred to implementation-time verification against a real consent; D7 handles both answers without spec changes.
- Exact unverified-app interstitial wording for the `documents`/`spreadsheets` scopes in Testing vs Published projects — user-side Google setting, documented in UI copy after first manual verification.
