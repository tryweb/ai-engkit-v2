# Proposal

## Why

OpenCode sessions running in ai-dev cannot open Google Docs that require authorization: `webfetch` only receives the Google sign-in redirect, so users must copy/paste private documents by hand into chat. The instance already solves the analogous problem for GitHub/GitLab (Admin-initiated OAuth, tokens persisted in ai-dev volumes, sessions inherit the identity), but Google has no equivalent path. Adding one lets a user connect their own Google account once in Admin UI and then paste a Google Doc or Sheets URL in an OpenChamber chat to have the agent read it and — exactly to the extent the connected account's own permissions on that file allow — write back: append/replace text in Docs, update/append values in Sheets.

## What Changes

- New Admin UI **Google Docs** page where the operator:
  - Enters the OAuth client credentials (`client_id` / `client_secret`) of a Google Cloud project they own (personal project; no shared client is shipped).
  - Starts a Google OAuth authorization-code flow with PKCE (scopes `documents` + `spreadsheets` + `openid email`), bound to the Admin session, and lands back on an Admin callback at `http://localhost:8082/api/auth/google/callback`.
  - Sees connection status: connected account email, granted scopes, and authorization expiry (including the ~7-day refresh-token expiry of External/Testing consent projects, with a reconnect path).
  - Can disconnect, which revokes the grant at Google and deletes the stored token.
- Tokens never reach the browser. After the server-side code exchange, Admin writes the token record (client credentials, refresh/access tokens, expiry, account email) into ai-dev via `docker exec`, into a new `google-config-v2` volume at `~/.config/google/tokens.json` (mode `0600`) — the same placement pattern GitHub/GitLab CLI tokens already use. The OAuth client secret at rest in Admin follows the provider-key registry pattern: `admin-data-v2`, mode `0600`, masked in the UI, never in `.env`.
- New local MCP server in ai-dev (`google-docs` server, baked into the image like `pw-mcp`), registered in `entrypoint.d/02-init-config.sh` with allow rules for its tools. Sessions call `google_docs_read` with a `docs.google.com/document/d/<id>` URL or a bare document ID; the server refreshes the access token when needed, calls the Google Docs API, and returns the document as Markdown (headings, emphasis, links, lists, tables, tabs). Sessions call `google_docs_write` to append text at the end of a Doc or replace all occurrences of a search string via Docs API `batchUpdate`; whether a write succeeds is decided by Google from the connected account's permission on that document (viewer/commenter rejected, editor applied), not by extra ai-engkit policy. Sessions call `google_sheets_read` / `google_sheets_write` with a `docs.google.com/spreadsheets/d/<id>` URL or bare spreadsheet ID: reads return sheet values as Markdown tables; writes update or append values at an explicit A1 range (no clearing, no structural changes) and echo the updated range/cell count. Without a stored connection the tools return an explicit "connect in Admin" error instead of failing opaquely.
- Non-goals for v1: Google Drive listing/search, Slides, comments, structural Docs edits (styles, table restructuring, document creation), structural Sheets operations (creating/deleting sheets, formatting, clearing ranges), multiple Google accounts, and sharing/permission management.

## Capabilities

### New Capabilities

- `google-workspace-access`: Admin-side Google OAuth connection lifecycle (client configuration, consent, status, disconnect) plus session-side access to authorized Google Docs (read/write text) and Google Sheets (read/write values) through local MCP tools, governed by the connected account's Google permissions.

### Modified Capabilities

- (none)

## Impact

- **Admin (`src/admin/`)**: new `lib/google-auth.ts` (OAuth/PKCE/token lifecycle, mirroring `openai-oauth.ts` server-side pending flows and `gh-auth.ts` expiry classification), new routes for client config / connect / callback / status / disconnect, a new Google Docs view and nav entry, route registration in `server.ts`.
- **ai-dev runtime**: new baked MCP server script (Bun, stdio MCP, no new npm dependency — plain `fetch` against Google endpoints, as in `openai-oauth.ts`), registered in `entrypoint.d/02-init-config.sh` alongside codegraph/playwright/lean-ctx.
- **Compose**: new `google-config-v2` named volume mounted only in `ai-dev` (`~/.config/google`) in both `docker-compose.yml` and `docker-compose.dev.yml`, per the compose-change checklist (overlay/dev parity tests included).
- **User prerequisites (documented in Admin UI)**: own GCP project with Google Docs API and Google Sheets API enabled, External consent screen with the operator as a test user, a Web-application OAuth client with redirect URI `http://localhost:8082/api/auth/google/callback`. Testing-mode projects expire refresh tokens after ~7 days; the status page surfaces this and offers reconnect. No shipped/shared OAuth client — Google policy and verification cost make per-installation clients the only viable model.
- **Security posture**: the Docs (`documents`) and Sheets (`spreadsheets`) scopes permit API read/write on files the connected account can access, and per-file permission is enforced by Google's ACLs for that account (a viewer-only file rejects writes). The MCP server additionally constrains mutations to Docs append/replace-all-text and Sheets explicit-range update/append, with no share/permission changes, document creation, clear, or delete operations. Tokens live only in the ai-dev volume and Admin's `admin-data` (both `0600`); document/sheet content returned to sessions is treated as untrusted input, same as fetched web content.
