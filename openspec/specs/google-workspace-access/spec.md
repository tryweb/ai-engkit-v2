# Google Workspace Access

## Purpose

Lets an operator connect their own Google account in the Admin UI so OpenCode sessions can read/write Google Docs and Google Sheets values that account is authorized for (Docs returned as Markdown), with write success governed by the account's Google permissions, without exposing OAuth tokens to the browser or chat.

## Requirements

### Requirement: Operator-provided OAuth client configuration

The Admin UI SHALL let the operator save a Google OAuth `client_id` and `client_secret` from their own Google Cloud project. The secret SHALL be stored with mode `0600` under the Admin data directory, SHALL NOT be written to `.env`, and SHALL NOT be returned in plaintext by any GET/status response (masked display only).

#### Scenario: Save and masked display

- **WHEN** the operator saves a client ID and secret in the Admin Google Docs page
- **THEN** the secret is persisted `0600` in Admin data and subsequent page/API reads show only a masked value

#### Scenario: Secret never leaks through status

- **WHEN** any Admin status or configuration endpoint is queried
- **THEN** the response contains no plaintext client secret and no OAuth token material

### Requirement: Authorization-code connection with PKCE

The Admin SHALL start Google consent for scopes `documents`, `spreadsheets`, and `openid email` using authorization-code + PKCE with server-side state bound to the Admin session. The redirect URI SHALL default to `http://localhost:<ADMIN_V2_PORT>/api/auth/google/callback` and MAY be configured for reverse-proxy deployments by entering a validated HTTPS origin, the Admin `/google-docs` page URL, or the exact HTTPS callback URL. Admin SHALL normalize a supported public URL to the exact `/api/auth/google/callback` URI when saving and use that callback for Google consent and token exchange. Completion SHALL work via the redirect callback or by pasting the redirect URL into the authenticated Admin page; tokens SHALL never reach the browser.

#### Scenario: Explicit public HTTPS callback

- **WHEN** the operator configures a valid public HTTPS callback and registers it for the Google OAuth client
- **THEN** Admin displays and uses that exact callback for both the authorization request and token exchange

#### Scenario: Public Admin URL is normalized to the callback

- **WHEN** the operator saves a public HTTPS origin or `/google-docs` page URL in the callback field
- **THEN** Admin saves and displays the corresponding exact `/api/auth/google/callback` URI, preserving any non-default HTTPS port

#### Scenario: Unsupported public callback input is rejected

- **WHEN** the operator saves an HTTP URL, an unsupported HTTPS path, or a URL containing credentials, a query, or a fragment
- **THEN** Admin rejects the value and does not use it as the OAuth callback

#### Scenario: Successful consent connects the account

- **WHEN** the operator completes Google consent and Google redirects to the Admin callback with a valid code and state
- **THEN** the Admin exchanges the code, records the connected account email, and the status page shows the account as connected

#### Scenario: Manual completion from a browser on another machine

- **WHEN** the operator approves consent in a browser that cannot reach the localhost redirect URI (remote/headless Admin) and pastes the full redirect URL from the browser address bar into the Admin page
- **THEN** the Admin completes the same server-side exchange using the stored code verifier, stores the token, and marks the account connected

#### Scenario: State mismatch is rejected

- **WHEN** the callback arrives with a missing or mismatched state, or without a code
- **THEN** the connection is refused, no token is stored, and the operator sees an error

#### Scenario: Operator denies consent

- **WHEN** the operator declines the Google consent screen
- **THEN** no token is stored and the status page remains not connected

#### Scenario: Reconnect replaces the existing connection

- **WHEN** the operator completes consent again while already connected (possibly as a different Google account)
- **THEN** the stored token record is replaced and the status shows the newly connected account

### Requirement: Connected status and authorization expiry

The Admin status SHALL distinguish not-configured, not-connected, connected (account email and granted scopes), and expired states. For External/Testing consent projects, the ~7-day refresh-token expiry SHALL be surfaced before or at expiry with a reconnect path.

#### Scenario: Connected status shows the account

- **WHEN** a connection exists
- **THEN** the status shows the connected email address and that read access is active

#### Scenario: Expired authorization is reported

- **WHEN** the stored refresh token is expired or rejected by Google
- **THEN** the status reports reauthorization required and offers the reconnect action

### Requirement: Disconnect revokes and removes the token

Disconnecting SHALL revoke the grant at Google on a best-effort basis and SHALL delete the stored token record from ai-dev, after which sessions can no longer read Google Docs through this capability.

#### Scenario: Disconnect ends session access

- **WHEN** the operator disconnects the Google account
- **THEN** the token record in ai-dev is removed and a subsequent `google_docs_read` call reports not connected

### Requirement: Token storage boundary

The OAuth token record SHALL persist only in ai-dev's `google-config-v2` volume (`~/.config/google/tokens.json`, mode `0600`), survive ai-dev container recreation, and SHALL NOT be written to `.env`, the workspace, or any chat-visible output.

#### Scenario: Token survives ai-dev recreation

- **WHEN** the ai-dev container is recreated and the `google-config-v2` volume exists
- **THEN** sessions can still read Google Docs without reconnecting

### Requirement: Sessions read Google Docs through the MCP tool

OpenCode sessions SHALL be able to invoke the `google_docs_read` MCP tool — including agents whose shell access is denied — with either a `https://docs.google.com/document/d/<id>/...` URL or a bare document ID, and receive the document title plus Markdown content.

#### Scenario: Chat-pasted private Doc URL is read

- **WHEN** a user pastes a Google Doc URL they can access into an OpenChamber chat and asks the agent to use it
- **THEN** the agent obtains the document content via `google_docs_read` instead of failing on the Google sign-in page

#### Scenario: Bare document ID is accepted

- **WHEN** `google_docs_read` is called with a bare document ID
- **THEN** the same content is returned as for the equivalent URL

### Requirement: Sessions write Google Docs text

`google_docs_write` SHALL apply append-at-end or replace-all-text to the identified Doc. Append (first tab's body end, non-empty text) and replace (all tabs, non-empty search text, case-insensitive unless `matchCase`) SHALL return `occurrencesChanged` resp. the new revision ID when Google provides them. Success depends on the connected account's Google permission; viewer/commenter accounts get a permission error and the Doc is unchanged.

#### Scenario: Editor appends text to a Doc

- **WHEN** the connected account can edit a Doc and the agent appends text to it
- **THEN** the text is added at the end of the document and the tool result reports the operation and new revision

#### Scenario: Replace-all reports occurrences

- **WHEN** the agent replaces all occurrences of a search string in an editable Doc
- **THEN** Google applies the replacement and the tool result reports how many occurrences changed

#### Scenario: Viewer-only account cannot write

- **WHEN** a write is attempted on a Doc where the connected account has only view/comment access
- **THEN** Google rejects it, the tool reports a permission error naming the connected account, and the document is unchanged

### Requirement: Transparent access-token refresh

The MCP server SHALL detect an expired or near-expiry access token and refresh it with the stored refresh token without user interaction, persisting the updated expiry. If the refresh token is rejected, the tool SHALL return an explicit reauthorization error directing the user to reconnect in Admin.

#### Scenario: Silent refresh before expiry

- **WHEN** a read is requested after the access token expired but the refresh token is still valid
- **THEN** the read succeeds with a refreshed access token and no user action

#### Scenario: Rejected refresh token reports reauthorization

- **WHEN** Google rejects the refresh token (for example after Testing-mode expiry or revocation)
- **THEN** the tool returns an authorization-expired error naming Admin reconnect as the remedy, and no document content

### Requirement: Authorization boundary and explicit errors

The tools SHALL access only documents/spreadsheets the connected account is authorized for. Permission/not-found failures from Google, wrong-kind Google URLs (for example a Sheets URL passed to the Docs tool, or any Slides URL), and the not-connected state SHALL each produce a distinct, explicit error rather than fabricated or partial content presented as complete.

#### Scenario: Document shared with another account

- **WHEN** the connected account cannot open the requested document
- **THEN** the tool reports a permission/not-found error identifying the connected account as lacking access

#### Scenario: Wrong-kind Google URL

- **WHEN** a Sheets URL is passed to `google_docs_read`, a Doc URL is passed to a Sheets tool, or any Slides URL is passed to either tool
- **THEN** the tool reports the URL kind mismatch (or that Slides are unsupported in v1) instead of returning content

#### Scenario: Not connected

- **WHEN** `google_docs_read` is called before any Admin connection exists
- **THEN** the tool reports not connected and directs the user to the Admin Google Docs page

### Requirement: Markdown conversion fidelity and size limits

The returned Markdown SHALL preserve document structure observable to the agent: heading levels, bold/italic emphasis, links, bulleted and numbered lists, tables, and all tabs of the document. Oversized documents SHALL be truncated with an explicit truncation notice, never silently cut.

#### Scenario: Structured content survives conversion

- **WHEN** a document contains headings, a list, a link, and a table
- **THEN** the returned Markdown contains the corresponding heading, list, link target, and table rows

#### Scenario: Oversized document is visibly truncated

- **WHEN** converted content exceeds the tool output limit
- **THEN** the result states that it was truncated and that the document continues beyond what was returned

### Requirement: Sessions read Google Sheets values

Sessions SHALL be able to invoke `google_sheets_read` with a `docs.google.com/spreadsheets/d/<id>/...` URL or bare spreadsheet ID and an optional A1 range. Without a range it SHALL return the first sheet's used range (other sheets are read by naming them in the range); values SHALL be returned as Markdown tables (formatted values), with an explicit truncation notice when output limits are exceeded.

#### Scenario: Chat-pasted Sheets URL is read

- **WHEN** a user pastes a spreadsheet URL they can access into an OpenChamber chat and asks the agent to inspect it
- **THEN** the agent obtains the first sheet's values via `google_sheets_read` as a Markdown table headed by sheet name

#### Scenario: Specified range limits the read

- **WHEN** `google_sheets_read` is called with a range such as `Budget!B2:D10`
- **THEN** only that range's values are returned

### Requirement: Sessions write Google Sheets values to explicit ranges

`google_sheets_write` SHALL update or append values only at a caller-specified A1 range, accepting `valueInputOption` `USER_ENTERED` (the default when unspecified) or `RAW`, and SHALL return the updated range and cell/row counts from Google's response. A write without an explicit range SHALL be rejected. The server SHALL expose no clear-range, delete, or structural (sheet create/delete/format) operation.

#### Scenario: Update an explicit range

- **WHEN** the agent writes values to `Budget!B2:D3` in update mode
- **THEN** those cells hold the new values and the tool result reports the updated range and counts

#### Scenario: Append rows after a table

- **WHEN** the agent writes values in append mode anchored at a sheet/table range
- **THEN** the values appear as new rows after the existing table and the tool result reports where they landed

#### Scenario: Write without a range is rejected

- **WHEN** `google_sheets_write` is called without an explicit A1 range
- **THEN** the call fails without modifying the spreadsheet

### Requirement: Scoped mutation boundary

Mutation SHALL be limited to Docs append/replace-all-text and Sheets values update/append through the write tools above; no tool SHALL create documents, change sharing/permissions, delete files, or clear sheet ranges. Beyond these operation shapes, write success SHALL be governed solely by Google's permission decision for the connected account on the target file.

#### Scenario: Only the four scoped tools are exposed

- **WHEN** a session lists the google-docs MCP tools
- **THEN** the tools are `google_docs_read`, `google_docs_write`, `google_sheets_read`, and `google_sheets_write` only — no share, create, clear, or delete operation exists
