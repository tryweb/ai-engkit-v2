import { html } from "hono/html";
import { Layout } from "./layout";
import type { GoogleStatus } from "../lib/google-auth";

function scopeLabel(scope: string): string {
  if (scope === "https://www.googleapis.com/auth/documents") return "Google Docs (read/write)";
  if (scope === "https://www.googleapis.com/auth/spreadsheets") return "Google Sheets (read/write)";
  if (scope === "openid" || scope === "email") return "Identity (email)";
  return scope;
}

function expiryText(status: GoogleStatus): string {
  if (!status.refreshExpiresAtMs) return "";
  return new Date(status.refreshExpiresAtMs).toISOString().slice(0, 10);
}

export const GoogleDocsPage = (status: GoogleStatus, redirectUriError = "") => (
  <Layout title="Google Docs" currentPath="/google-docs">
    <div>
      <div class="flex items-center justify-between mb-4">
        <h2>Google Docs &amp; Sheets</h2>
        <span class="text-sm text-muted">Connect your Google account once; sessions inherit it</span>
      </div>

      <div class="card mb-4">
        <h3 style="margin:0 0 8px;">Connection status</h3>
        {!status.configured && (
          <p class="text-warning">Not configured — save your OAuth client below first.</p>
        )}
        {status.configured && !status.connected && (
          <p class="text-muted">Client saved, but no Google account is connected yet.</p>
        )}
        {redirectUriError && <p class="text-warning" role="alert">{redirectUriError}</p>}
        {status.connected && (
          <div>
            <p>
              <span class="text-success">● Connected</span>{" "}
              <strong>{status.email || "(email unavailable)"}</strong>
            </p>
            <p class="text-sm text-muted">
              Scopes: {status.scopes.map(scopeLabel).join(", ")}
            </p>
            {status.expiryState === "expired" && (
              <p class="text-warning">
                Authorization expired{expiryText(status) ? ` (${expiryText(status)})` : ""} — reconnect to restore access.
                {status.expiryEstimated ? " Testing-mode projects expire refresh tokens ~7 days after connecting." : ""}
              </p>
            )}
            {status.expiryState === "expiring" && (
              <p class="text-warning">
                Authorization expiring soon ({expiryText(status)}). Reconnect before it expires.
                {status.expiryEstimated ? " Testing-mode projects expire refresh tokens ~7 days after connecting." : ""}
              </p>
            )}
            {status.expiryState === "active" && expiryText(status) && (
              <p class="text-sm text-muted">
                Refresh authorization until approximately {expiryText(status)}
                {status.expiryEstimated ? " (Testing-mode estimate ~7 days from connect; publish the project in Google Console to remove this limit)" : ""}.
              </p>
            )}
          </div>
        )}
        <div class="flex gap-2" style="flex-wrap:wrap;margin-top:12px;">
          <form method="post" action="/api/google/connect" target="_blank" rel="noopener">
            <button type="submit" id="google-connect-button" disabled={!status.configured || !status.hasSecret || Boolean(redirectUriError)}>
              {status.connected ? "Reconnect Google" : "Connect Google"}
            </button>
          </form>
          {status.connected && (
            <button type="button" class="btn-outline btn-outline--danger" onclick="disconnectGoogle()">
              Disconnect
            </button>
          )}
        </div>
        <p class="text-sm text-muted" style="margin-top:12px;">
          After connecting, paste a <code>docs.google.com/document/...</code> or{" "}
          <code>docs.google.com/spreadsheets/...</code> URL in OpenChamber chat. Writes follow
          your account's own permissions on that file — viewers can read but cannot write.
          Google authorization opens in a new tab; return here when finished. Remote Admin tip:
          if your browser is on another machine, the redirect to localhost may
          fail to load — that is expected. Copy the full URL from the browser address bar and
          complete the connection with the card below (within 10 minutes of clicking Connect).
          If the callback succeeds in the new tab, refresh this page to see the connected status.
        </p>
      </div>

      <div class="card mb-4">
        <h3 style="margin:0 0 8px;">Finish connecting from another device</h3>
        <p class="text-sm text-muted">
          If the browser cannot reach the registered callback after consent, copy the full
          redirect URL from the browser address bar and paste it here within 10 minutes of
          clicking Connect Google. Use the same Admin session that started the connection.
        </p>
        <div class="form-group">
          <label for="google-redirect-url">Redirect URL from browser</label>
          <input
            type="text"
            id="google-redirect-url"
            autocomplete="off"
            placeholder={`${status.redirectUri}?code=...&state=...`}
          />
        </div>
        <div id="google-manual-status" class="text-sm text-muted" style="margin-bottom:8px;" />
        <button type="button" onclick="completeManualCallback()">Complete connection</button>
      </div>

      <div class="card mb-4">
        <h3 style="margin:0 0 8px;">Google Cloud setup (one time)</h3>
        <ol style="line-height:1.7;padding-left:20px;">
          <li>Create your own Google Cloud project (this instance never ships a shared OAuth client).</li>
          <li>Enable the <strong>Google Docs API</strong> and <strong>Google Sheets API</strong>.</li>
          <li>Configure the OAuth consent screen as External and add your Google account as a test user.</li>
          <li>Create a <strong>Web application</strong> OAuth client.</li>
          <li>
            {redirectUriError ? "Correct or clear the invalid redirect URI below first." : (
              <>Register this authorized redirect URI: <code>{status.redirectUri}</code> (register
              exactly this URI; localhost callbacks on another machine may require the manual
              completion card above)</>
            )}
          </li>
          <li>
            Copy the client ID and secret into the form below. Testing-mode projects expire refresh tokens
            after ~7 days — the status above counts down and offers reconnect; publishing the project in
            Google Console removes the 7-day limit.
          </li>
        </ol>
      </div>

      <div class="card">
        <h3 style="margin:0 0 8px;">OAuth client</h3>
        <div class="form-group">
          <label for="google-client-id">Client ID</label>
          <input type="text" id="google-client-id" value={status.clientId} autocomplete="off" />
        </div>
        <div class="form-group">
          <label for="google-client-secret">Client Secret</label>
          <input
            type="password"
            id="google-client-secret"
            autocomplete="new-password"
            placeholder={status.hasSecret ? `Saved (${status.maskedSecret}) — leave blank to keep` : "Client secret"}
          />
        </div>
        <div class="form-group">
          <label for="google-custom-redirect-uri">Public HTTPS Admin URL or redirect URI (optional)</label>
          <input
            type="url"
            id="google-custom-redirect-uri"
            value={status.customRedirectUri}
            placeholder="https://admin.example.com/google-docs"
            autocomplete="off"
          />
          <p class="text-sm text-muted">
            Leave blank to use localhost. For a reverse proxy, paste the HTTPS Admin origin,
            /google-docs URL, or callback URI. Saving converts it to the callback shown above;
            register that exact callback in Google Cloud. Connect from the same HTTPS origin.
            Changes apply without restarting.
          </p>
        </div>
        <div id="google-client-status" class="text-sm text-muted" style="margin-bottom:8px;" />
        <button type="button" onclick="saveGoogleClient()">Save client</button>
      </div>

      <script>{html`
        function saveGoogleClient() {
          var statusEl = document.getElementById('google-client-status');
          var clientId = document.getElementById('google-client-id').value.trim();
          var clientSecret = document.getElementById('google-client-secret').value.trim();
          var redirectUri = document.getElementById('google-custom-redirect-uri').value.trim();
          if (!clientId) {
            statusEl.textContent = 'Client ID is required';
            statusEl.style.color = 'var(--danger)';
            return;
          }
          statusEl.textContent = 'Saving...';
          statusEl.style.color = 'var(--text-muted)';
          fetch('/api/google/client', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ clientId: clientId, clientSecret: clientSecret, redirectUri: redirectUri }),
          })
            .then(function(r) {
              if (!r.ok) { return r.json().then(function(d) { throw new Error(d.error || 'Failed to save'); }); }
              return r.json();
            })
            .then(function() { location.reload(); })
            .catch(function(err) {
              statusEl.textContent = err.message;
              statusEl.style.color = 'var(--danger)';
            });
        }

        function completeManualCallback() {
          var statusEl = document.getElementById('google-manual-status');
          var redirectUrl = document.getElementById('google-redirect-url').value.trim();
          if (!redirectUrl) {
            statusEl.textContent = 'Paste the redirect URL from your browser address bar first';
            statusEl.style.color = 'var(--danger)';
            return;
          }
          statusEl.textContent = 'Completing connection...';
          statusEl.style.color = 'var(--text-muted)';
          fetch('/api/google/manual-callback', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ redirectUrl: redirectUrl }),
          })
            .then(function(r) {
              if (!r.ok) { return r.json().then(function(d) { throw new Error(d.error || 'Completion failed'); }); }
              return r.json();
            })
            .then(function() { location.reload(); })
            .catch(function(err) {
              statusEl.textContent = err.message;
              statusEl.style.color = 'var(--danger)';
            });
        }

        function disconnectGoogle() {
          if (!confirm('Disconnect the Google account? Sessions will lose Google Docs/Sheets access and the grant is revoked.')) return;
          fetch('/api/google/disconnect', { method: 'POST' })
            .then(function(r) { if (!r.ok) throw new Error('Disconnect failed'); })
            .then(function() { location.reload(); })
            .catch(function() { alert('Disconnect failed'); });
        }
      `}</script>
    </div>
  </Layout>
);

export const GoogleDocsResultPage = ({ ok, message }: { ok: boolean; message: string }) => (
  <Layout title="Google Docs" currentPath="/google-docs">
    <div class="card">
      <h2 style="margin:0 0 8px;">{ok ? "Google connected" : "Google connection failed"}</h2>
      <p class={ok ? "text-success" : "text-warning"}>{message}</p>
      <p style="margin-top:16px;">
        <a href="/google-docs">Back to Google Docs settings</a>
      </p>
    </div>
  </Layout>
);
