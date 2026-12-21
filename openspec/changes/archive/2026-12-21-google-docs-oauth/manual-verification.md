# Manual verification checklist (pending operator)

Live Google verification needs the operator's own Google Cloud project and
account, so it cannot run in CI. Mocked-endpoint verification (unit + route
tests, stdio MCP fixture tests, Playwright smoke against a locally running
Admin) passed during apply. When applying this change on a real installation,
the operator works through this list once:

## Prerequisites

- [x] GCP project (personal account) with **Google Docs API** and **Google Sheets API** enabled.
- [x] OAuth consent screen: External, publishing status Testing, operator's account added as test user.
- [x] Web-application OAuth client with redirect URI `http://localhost:<admin-port>/api/auth/google/callback` (default 8082, dev 8083).

## Admin connect

- [x] Admin → Google Docs: save client ID/secret; reload shows masked secret only.
- [x] Click Connect Google, complete consent (unverified-app warning expected), land on the success page.
- [x] Remote/headless variant: from a browser on another machine, approve consent, copy the full localhost redirect URL from the address bar (the page itself will not load — expected), paste it into the "Finish connecting from another device" card within 10 minutes, and confirm the same connected state.
- [x] Status shows the connected email and Docs/Sheets scopes.
- [x] `~/.config/google/tokens.json` exists in the ai-dev container with mode `0600` and is not present in the workspace or `.env`.

## Chat read/write (OpenChamber)

- [x] Paste a private Google Doc URL (owned by / shared with the connected account) and ask for a summary: agent selects `google_docs_read` without being told the tool name and answers from the document.
- [x] Ask the agent to append a line to an owned test Doc via `google_docs_write`; confirm the line in the Google Docs UI and the reported revision.
- [x] Ask the agent to replace-all a marker string in the same Doc; confirm the UI result and reported occurrence count.
- [x] Attempt a write on a view-only Doc (shared to the account as viewer): agent reports a permission error and the Doc is unchanged.
- [x] Paste a Sheets URL: read with no range (first sheet) and with an explicit range; confirm values match the UI.
- [x] Write to the test sheet with update and append at explicit ranges; confirm cells in the Sheets UI and the reported updated range/counts.
- [x] Paste a Slides URL: agent reports Slides are unsupported in v1.

## Expiry / disconnect

- [x] Admin → Disconnect: grant revoked (check Google Account → third-party access), tool calls report not connected, reconnect restores access in the same chat session without restarting anything.
- [x] (Optional, Testing mode) Revoke the grant from the Google Account page, then read a Doc: agent reports authorization expired; reconnect in Admin and continue the same chat.
- [x] Record the session-catalog tool names for the google-docs server (expected `google-docs_*` prefix per the allow rule; `opencode mcp list` in v2dev already reports the server `connected`) and update the spec naming if OpenCode prefixes differently.
