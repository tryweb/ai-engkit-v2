# Google Authentication

The Admin Dashboard's **Google Docs** page (`/google-docs`) connects your own Google account once, using the OAuth client of a Google Cloud project you own. After that, OpenCode sessions in OpenChamber can read — and, where your account's own permissions allow, write — Google Docs and Sheets values when you paste a document URL or ID into chat. Sessions inherit the connection through a local MCP server (`google-docs`); you never authenticate per session, and no token ever appears in the browser or a chat transcript.

**Important:** Google credentials are **isolated inside the containers**, like git/gh credentials. The OAuth client secret lives in Admin's data directory and the token record lives in the ai-dev-only `google-config-v2` volume. Your browser only ever talks to Google's consent screen and back to Admin; it does not need to be on the Docker host (see [Connecting from another machine](#4-connect-from-another-machine-manual-paste)).

## How it works

1. You save your own OAuth client ID/secret in Admin. AI-EngKit never ships a shared OAuth client — Google verification/policy makes per-installation clients the only viable model.
2. **Connect Google** starts an authorization-code + PKCE flow (scopes `documents`, `spreadsheets`, `openid email`) with server-side state bound to your Admin session.
3. After consent, Admin exchanges the code server-side and writes the token record into ai-dev (`~/.config/google/tokens.json`, mode `0600`) via `docker exec`.
4. Sessions call the baked local MCP tools — `google_docs_read`, `google_docs_write` (append / replace-all), `google_sheets_read`, `google_sheets_write` (explicit-range update/append). The MCP server refreshes access tokens itself and reads the token record on every call, so connect/disconnect/reconnect take effect without restarting anything.
5. Whether a write succeeds is decided by Google from the connected account's permission on that file: editors can write, viewer/commenter accounts are rejected (403) and the file is unchanged.

Design rationale, storage boundaries, and trade-offs are recorded in the [Google Docs/Sheets OAuth knowledge entry](./knowledge/architecture/google-docs-oauth.md); the behavior contract is the [`google-workspace-access` spec](../openspec/specs/google-workspace-access/spec.md).

## First-time Setup

You need: a Google account, and a browser that can reach both Google's consent screen and the Admin Dashboard. The browser does **not** need to run on the Docker host.

### 1. Create your own Google Cloud OAuth client

1. In the [Google Cloud Console](https://console.cloud.google.com/), create a project (any name, e.g. `ai-engkit`).
2. Under **APIs & Services → Library**, enable both APIs:
   - **Google Docs API**
   - **Google Sheets API**
3. Under **APIs & Services → OAuth consent screen** (newer consoles label this Google Auth Platform):
   - User type: **External**.
   - App name: anything recognizable (e.g. `AI-EngKit`); user-support and developer-contact emails: your own address.
   - **Data access / scopes** — add exactly:
     - `https://www.googleapis.com/auth/documents`
     - `https://www.googleapis.com/auth/spreadsheets`
     - `https://www.googleapis.com/auth/openid`
     - `https://www.googleapis.com/auth/userinfo.email`
   - **Audience → Test users**: add your own Google account. (Without this, Google blocks the consent flow.)
4. Under **APIs & Services → Credentials → Create credentials → OAuth client ID**:
   - Application type: **Web application**.
   - **Authorized redirect URIs**: add the exact URI shown on the Admin Google Docs page — by default `http://localhost:8082/api/auth/google/callback` in production (8082), or the 8083 variant in the dev stack. Copy it verbatim; port, scheme, and trailing characters must match exactly. A reverse-proxy installation can instead use an explicitly configured HTTPS URI (see below).
   - Create, and copy the **client ID** and **client secret**.

**Testing vs Publish:** A consent project left in **Testing** status works immediately for listed test users, but refresh tokens expire ~7 days after connecting (the Admin status card shows the countdown/estimate and a reconnect action). Choosing **Publish app** removes the 7-day limit; because the Docs/Sheets scopes are sensitive, consent may then show an "unverified app" warning — proceed via **Advanced → Go to this app (unsafe)** for your own project. Full verification is only required to remove that warning for other users, which a personal installation does not need.

### Optional: Direct callback through a reverse proxy

The default localhost/manual-paste flow remains available when the optional public redirect URI is blank. To use a direct public HTTPS callback instead:

1. Configure your HTTPS reverse proxy to forward `/api/auth/google/callback` (including its query string) and the Admin UI to the same Admin instance. Open and sign in to Admin using the same HTTPS origin as the callback; start and finish the flow in the same browser and Admin session. A callback at another origin does not receive the initiating origin's session cookie. Ensure the Admin UI is protected from unauthorized access.
2. In **Admin → Google Docs → OAuth client**, paste the public HTTPS Admin URL under **Public HTTPS Admin URL or redirect URI**, for example:

   ```text
   https://admin.example.com/google-docs
   ```

   The canonical HTTPS origin, `/google-docs` page URL, or existing `/api/auth/google/callback` URL are accepted. User information, query strings, fragments, and other paths are rejected. A non-default HTTPS port is preserved. Request or `X-Forwarded-*` headers are not used to choose the callback.
3. Click **Save client**. Admin converts the input to `https://admin.example.com/api/auth/google/callback` and shows it in the setup instructions. The new setting takes effect immediately and persists with the OAuth client; no container restart is needed.
4. Register the exact URI now displayed on the page in the same Google Cloud Web OAuth client saved in Admin. Keep any localhost entries needed by other installations.
5. Start **Connect Google** again. Google consent opens in a new browser tab; after a successful callback, return to the original Admin tab and refresh it. The registered HTTPS callback avoids manual paste when the proxy and session work end to end.

This setting chooses one callback per Admin instance; it does not change automatically based on the URL used to open Admin. The browser's `Origin` header on the Connect POST must match the configured HTTPS callback origin; a missing or different header stops the flow with guidance. Ensure the reverse proxy forwards that header. Clearing the field and saving restores the localhost flow.

### 2. Save the client in Admin

1. Open the Admin Dashboard and select **Google Docs** in the left navigation.
2. In the **OAuth client** card, enter the **Client ID** and **Client Secret** from step 1.
3. Click **Save client**. The page reloads; the secret field becomes empty with a masked placeholder (`Saved (supe…alue) — leave blank to keep`). Leaving the secret blank on later saves keeps the stored one.
4. The secret is stored at `admin-data-v2/google-oauth-client.json` with mode `0600` — never in `.env`, and GET/status responses only ever show the masked form.

### 3. Connect (browser on the Admin host)

1. In the **Connection status** card, click **Connect Google** (disabled until a client with a secret is saved). Consent opens in a new tab.
2. Your browser goes to Google's consent screen. Sign in with the account you listed as a test user, review the Docs/Sheets scopes, and click **Allow**. Dismiss the "unverified app" warning via **Advanced** if shown.
3. Google redirects back to Admin, which shows a **Google connected** result page. The pending flow expires after 10 minutes — complete consent promptly.
4. Back on `/google-docs`, refresh the original tab. The status card shows **Connected**, your account email, the granted scopes, and the refresh-authorization expiry date (marked as a Testing-mode estimate when Google did not report one).

### 4. Connect from another machine (manual paste)

Use this when Admin runs on a headless/remote server and you open it from another computer (the common case):

1. On the Google Docs page, click **Connect Google** and approve consent in your browser as in step 3.
2. With the default localhost callback, the browser is redirected to `http://localhost:<port>/api/auth/google/callback?code=...&state=...`, which **may fail to load** if your machine has nothing listening there. That error page is expected; the full URL in the address bar carries the authorization code and state. If another local service is listening on that port, use caution: the browser sends it the callback URL.
3. Within 10 minutes, copy that **entire URL** from the address bar, return to the Admin page, paste it into the **Finish connecting from another device** card, and click **Complete connection**.
4. Admin completes the identical server-side exchange (it held the PKCE verifier from step 1 of the flow) and the status card shows the account as connected.

Treat that pasted URL like a password while it is live: it contains a single-use authorization code. It only works from the Admin session that started the flow, expires within minutes, and is consumed on first use.

## Using it from OpenChamber chat

After connecting, paste a Google Doc/Sheet URL (or bare document/spreadsheet ID) in chat with your request, for example:

- Read: "Summarize this Doc: `<docs.google.com/document/d/... URL>`" · "Read `<sheet URL>` range `Budget!B2:D10`"
- Docs write: "Append this paragraph to `<Doc URL>`: …" · "Replace all 'TBD' with 'Done' in `<Doc URL>`"
- Sheets write: "Write these totals to `<Sheet URL>` at `Summary!A1:C1`" · "Append a row to the `Budget` table in `<Sheet URL>`: …"

Notes:

- The agent selects the matching tool itself; there is no per-session login.
- When your request does not specify the exact write target (Doc operation, Sheets range), the agent should confirm with you first. Writes report back the new revision (Docs) or updated range/cell counts (Sheets).
- Only Docs and Sheets are supported. Slides URLs, Drive listing/search, comments, and document creation are out of scope for this integration.
- Large documents are truncated at 100,000 characters with an explicit notice; Sheets reads without a range return the first grid sheet's used range (name other sheets in the range, e.g. `Budget!B2:D10`).

## Managing the connection

- **Reconnect after expiry:** In Testing status the refresh token expires ~7 days after connecting. When the status card shows expiring/expired (or a chat tool call reports authorization expired), click **Reconnect Google** and redo the consent (step 3 or 4 above). The same chat session keeps working afterwards — just tell the agent to continue; no restart is needed.
- **Switch account:** Click **Reconnect Google** and approve with the other Google account. The stored token record is overwritten.
- **Disconnect:** Click **Disconnect** and confirm. Admin revokes the grant at Google and deletes the token record from ai-dev; subsequent tool calls report "not connected".
- **Rotate the client secret:** Create a new secret in Google Cloud, save it in Admin (the secret field must be non-blank this time — blank means "keep the old one"), then click **Reconnect Google** once so the new secret is written into the session token record. Do the same after changing the client ID.

## Troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `redirect_uri_mismatch` from Google | The URI in the authorization request differs from one registered for that OAuth client, or the saved change has not propagated | Compare the error's `redirect_uri` and the actual client ID with the exact entry in the same Google Cloud Web client. Reverse proxy access alone does not change the configured callback |
| Invalid public redirect URI | The input is not a canonical HTTPS origin, `/google-docs` URL, or callback URL | Correct or clear the field and save; do not put credentials, queries, or fragments in the URL |
| Google blocks consent ("access blocked" / unverified app) | Your account is not a test user, or the project is published but unverified | Add yourself under Audience → Test users (Testing), or proceed through the unverified-app warning (Advanced) after Publish |
| Callback page says the link expired / session mismatch, or "Admin session has expired" | Consent took >10 minutes, or the Admin login lapsed mid-flow | Sign in to Admin again and click **Connect Google** afresh; complete consent promptly |
| `invalid_client` on connect | Client ID and secret do not pair (typo, or secret rotated in Google without updating Admin) | Copy a fresh ID/secret pair from the GCP client page, save in Admin, reconnect |
| Chat read fails 403/404 | File is not shared with the **connected** Google account, or the ID/URL is wrong | Check the file's sharing settings for the connected email; verify the URL is a Doc/Sheet link |
| Chat writes are rejected but reads work | Connected account has view/comment-only access to that file | This is Google's permission decision; ask the owner for edit access, or use a file you own |
| Reads worked for days, then report authorization expired | Testing-mode 7-day refresh expiry, or the grant was revoked in Google Account settings | Reconnect from the Google Docs page (see Managing the connection) |
| Agent says Slides are unsupported / wrong-kind URL | Slides and Drive-wide operations are out of scope | Paste the file as a Doc/Sheet URL, or export its content and paste that instead |

## Credential storage and security

| Item | Location | Notes |
| --- | --- | --- |
| OAuth client secret | `admin-data-v2/google-oauth-client.json` (prod) / dev admin-data volume, mode `0600` | Masked in UI/API; never in `.env`; never returned to the browser |
| Access + refresh tokens | ai-dev `google-config-v2` volume, `~/.config/google/tokens.json`, mode `0600` | Written by Admin via `docker exec`; read by the MCP server on every call; survives ai-dev recreation |
| Document/sheet content in chat | Session context only | Treated as untrusted input, like fetched web content; write operations additionally require the explicit targets described above |

If you suspect the client secret or the connection leaked, rotate the secret in Google Cloud and reconnect (above), or **Disconnect** to revoke the grant entirely.

## Related files

- `src/admin/lib/google-auth.ts` — OAuth/PKCE/token lifecycle and expiry classification
- `src/admin/routes/google-auth.ts` — client, connect, callback, manual-callback, status, disconnect routes
- `src/admin/views/google-docs.tsx` — this page in the Admin UI
- `scripts/google-docs-mcp.ts` — session-side Docs/Sheets MCP tools
- [`google-workspace-access` spec](../openspec/specs/google-workspace-access/spec.md) — behavior contract
- [Google Docs/Sheets OAuth knowledge entry](./knowledge/architecture/google-docs-oauth.md) — design rationale and trade-offs
