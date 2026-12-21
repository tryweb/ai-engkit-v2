import { Hono, type Context } from "hono";
import { validateSession } from "../lib/auth";
import {
  buildAuthorizationUrl,
  buildGoogleTokenRecord,
  computeCodeChallenge,
  consumePendingFlow,
  deleteGoogleTokenRecord,
  exchangeAuthorizationCode,
  fetchGoogleEmail,
  generateCodeVerifier,
  getGoogleRedirectUri,
  getGoogleStatus,
  maskGoogleClientConfig,
  readGoogleClientConfig,
  readGoogleTokenRecord,
  revokeGoogleToken,
  startPendingFlow,
  writeGoogleClientConfig,
  writeGoogleTokenRecord,
  type GoogleClientConfig,
  type GoogleStatus,
  type GoogleTokenRecord,
  type GoogleTokenResponse,
} from "../lib/google-auth";
import { GoogleDocsPage, GoogleDocsResultPage } from "../views/google-docs";

export interface GoogleAuthRouteDeps {
  readClientConfig: () => GoogleClientConfig | null;
  writeClientConfig: (config: GoogleClientConfig) => void;
  getStatus: () => Promise<GoogleStatus>;
  readTokenRecord: () => Promise<GoogleTokenRecord | null>;
  writeTokenRecord: (record: GoogleTokenRecord) => Promise<void>;
  deleteTokenRecord: () => Promise<void>;
  exchangeCode: (params: {
    code: string;
    codeVerifier: string;
    redirectUri: string;
    clientId: string;
    clientSecret: string;
  }) => Promise<GoogleTokenResponse>;
  fetchEmail: (accessToken: string) => Promise<string>;
  revokeToken: (token: string) => Promise<boolean>;
  redirectUri: () => string;
  validateSession: (token: string) => boolean;
  now: () => number;
}

const defaultDeps: GoogleAuthRouteDeps = {
  readClientConfig: readGoogleClientConfig,
  writeClientConfig: writeGoogleClientConfig,
  getStatus: () => getGoogleStatus(),
  readTokenRecord: () => readGoogleTokenRecord(),
  writeTokenRecord: (record) => writeGoogleTokenRecord(record),
  deleteTokenRecord: () => deleteGoogleTokenRecord(),
  exchangeCode: (params) => exchangeAuthorizationCode(params),
  fetchEmail: (accessToken) => fetchGoogleEmail(accessToken),
  revokeToken: (token) => revokeGoogleToken(token),
  redirectUri: () => getGoogleRedirectUri(),
  validateSession: (token) => validateSession(token),
  now: () => Date.now(),
};

function sessionTokenFrom(c: { req: { header: (name: string) => string | undefined } }): string {
  const cookie = c.req.header("cookie") || "";
  return cookie.match(/(?:^|;\s*)session=([^;]+)/)?.[1] ?? "";
}

export function createGoogleAuthRoutes(overrides: Partial<GoogleAuthRouteDeps> = {}): Hono {
  const deps: GoogleAuthRouteDeps = { ...defaultDeps, ...overrides };
  const routes = new Hono();

  routes.get("/google-docs", async (c) => {
    // Status read must not break the page before ai-dev is reachable.
    const status = await deps.getStatus().catch((): GoogleStatus => {
      const masked = maskGoogleClientConfig(deps.readClientConfig());
      return {
        ...masked,
        connected: false,
        email: "",
        scopes: [],
        connectedAt: null,
        expiryState: null,
        refreshExpiresAtMs: null,
        expiryEstimated: false,
        redirectUri: deps.redirectUri(),
      };
    });
    return c.html(GoogleDocsPage(status));
  });

  routes.get("/api/google/client", (c) => c.json(maskGoogleClientConfig(deps.readClientConfig())));

  routes.put("/api/google/client", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { clientId?: unknown; clientSecret?: unknown } | null;
    const clientId = typeof body?.clientId === "string" ? body.clientId.trim() : "";
    if (!clientId) return c.json({ error: "clientId is required" }, 400);
    const providedSecret = typeof body?.clientSecret === "string" ? body.clientSecret.trim() : "";
    const existing = deps.readClientConfig();
    const clientSecret = providedSecret || existing?.clientSecret || "";
    if (!clientSecret) return c.json({ error: "clientSecret is required" }, 400);
    deps.writeClientConfig({ clientId, clientSecret });
    return c.json(maskGoogleClientConfig({ clientId, clientSecret }));
  });

  const startConnect = async (c: Context) => {
    const config = deps.readClientConfig();
    if (!config) return c.json({ error: "Google OAuth client is not configured" }, 400);
    const redirectUri = deps.redirectUri();
    const codeVerifier = generateCodeVerifier();
    const codeChallenge = await computeCodeChallenge(codeVerifier);
    const state = startPendingFlow(
      { codeVerifier, redirectUri, sessionToken: sessionTokenFrom(c) },
      deps.now(),
    );
    const url = buildAuthorizationUrl({ clientId: config.clientId, redirectUri, state, codeChallenge });
    return c.redirect(url);
  };
  routes.post("/api/google/connect", startConnect);

  type FinishResult = { ok: true } | { ok: false; message: string };
  const finishAuthorization = async (
    c: Context,
    params: { code: string; state: string; error?: string },
  ): Promise<FinishResult> => {
    if (!deps.validateSession(sessionTokenFrom(c))) {
      return { ok: false, message: "Your Admin session has expired. Sign in again, then return to the Google Docs page to reconnect." };
    }
    if (params.error) {
      return { ok: false, message: `Google authorization was not completed (${params.error}). Return to the Google Docs page and try connecting again.` };
    }
    if (!params.code || !params.state) {
      return { ok: false, message: "Missing authorization code or state. Return to the Google Docs page and try connecting again." };
    }
    const flow = consumePendingFlow(params.state, sessionTokenFrom(c), deps.now());
    if (!flow) {
      return { ok: false, message: "This authorization link has expired or does not match your Admin session. Return to the Google Docs page and try connecting again." };
    }
    const config = deps.readClientConfig();
    if (!config) return { ok: false, message: "Google OAuth client is not configured. Save the client ID and secret first." };
    try {
      const tokens = await deps.exchangeCode({
        code: params.code,
        codeVerifier: flow.codeVerifier,
        redirectUri: flow.redirectUri,
        clientId: config.clientId,
        clientSecret: config.clientSecret,
      });
      const email = await deps.fetchEmail(tokens.accessToken);
      const record = buildGoogleTokenRecord(tokens, config, email, deps.now());
      await deps.writeTokenRecord(record);
    } catch {
      return { ok: false, message: "Google token exchange failed. Return to the Google Docs page and try connecting again." };
    }
    return { ok: true };
  };

  routes.get("/api/auth/google/callback", async (c) => {
    const result = await finishAuthorization(c, {
      code: c.req.query("code") ?? "",
      state: c.req.query("state") ?? "",
      error: c.req.query("error"),
    });
    return c.html(
      GoogleDocsResultPage(
        result.ok
          ? { ok: true, message: "Google account connected. You can now paste Google Doc/Sheet URLs in OpenChamber chat." }
          : { ok: false, message: result.message },
      ),
    );
  });

  // Remote/headless completion: the operator's browser cannot reach the
  // localhost redirect URI, so they paste the full redirect URL from the
  // browser address bar into the authenticated Admin page. The exchange
  // still uses the server-held PKCE verifier from the pending flow.
  routes.post("/api/google/manual-callback", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { redirectUrl?: unknown } | null;
    const pasted = typeof body?.redirectUrl === "string" ? body.redirectUrl.trim() : "";
    let params: URLSearchParams | null = null;
    if (pasted) {
      try {
        params = new URL(pasted).searchParams;
      } catch {
        try {
          params = new URL(pasted, "http://localhost").searchParams;
        } catch {
          params = null;
        }
      }
    }
    if (!params || (!params.has("code") && !params.has("state") && !params.has("error"))) {
      return c.json(
        { ok: false, error: "Paste the full redirect URL from your browser address bar after approving Google consent." },
        400,
      );
    }
    const result = await finishAuthorization(c, {
      code: params.get("code") ?? "",
      state: params.get("state") ?? "",
      error: params.get("error") ?? undefined,
    });
    if (!result.ok) return c.json({ ok: false, error: result.message }, 400);
    return c.json({ ok: true });
  });

  routes.get("/api/google/status", async (c) => c.json(await deps.getStatus()));

  routes.post("/api/google/disconnect", async (c) => {
    const record = await deps.readTokenRecord().catch(() => null);
    let revoked = false;
    if (record?.refreshToken) {
      revoked = await deps.revokeToken(record.refreshToken).catch(() => false);
    }
    try {
      await deps.deleteTokenRecord();
    } catch {
      return c.json({ ok: false, revoked, error: "Failed to remove the stored Google token from ai-dev" }, 500);
    }
    return c.json({ ok: true, revoked });
  });

  return routes;
}

export default createGoogleAuthRoutes();
