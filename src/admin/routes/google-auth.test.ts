import { beforeEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { clearPendingFlows, getGoogleRedirectUri, type GoogleClientConfig, type GoogleStatus, type GoogleTokenRecord } from "../lib/google-auth";
import { createGoogleAuthRoutes } from "./google-auth";

interface FakeState {
  config: GoogleClientConfig | null;
  record: GoogleTokenRecord | null;
  written: GoogleTokenRecord[];
  revoked: string[];
  deleted: number;
  failDelete: boolean;
  email: string;
  now: number;
}

const SESSION = { Cookie: "session=test-session-token" };

function makeApp(initial?: Partial<FakeState>, options: { validateSession?: (token: string) => boolean; redirectUri?: string; invalidRedirect?: boolean } = {}) {
  const state: FakeState = {
    config: { clientId: "test-client", clientSecret: "super-secret-value" },
    record: null,
    written: [],
    revoked: [],
    deleted: 0,
    failDelete: false,
    email: "me@gmail.com",
    now: 1_700_000_000_000,
    ...initial,
  };
  const statusOf = (): GoogleStatus => ({
    configured: state.config !== null,
    clientId: state.config?.clientId ?? "",
    hasSecret: Boolean(state.config?.clientSecret),
    maskedSecret: state.config ? "supe…alue" : "",
    connected: state.record !== null,
    email: state.record?.email ?? "",
    scopes: state.record?.scopes ?? [],
    connectedAt: state.record?.connectedAt ?? null,
    expiryState: state.record ? "active" : null,
    refreshExpiresAtMs: state.record ? state.record.connectedAt + 1000 : null,
    expiryEstimated: true,
    redirectUri: options.redirectUri ?? getGoogleRedirectUri({}, state.config?.redirectUri),
    customRedirectUri: state.config?.redirectUri ?? "",
  });
  const app = new Hono();
  app.route(
    "/",
    createGoogleAuthRoutes({
      readClientConfig: () => state.config,
      writeClientConfig: (config) => {
        state.config = config;
      },
      getStatus: async () => statusOf(),
      readTokenRecord: async () => state.record,
      writeTokenRecord: async (record) => {
        state.written.push(record);
        state.record = record;
      },
      deleteTokenRecord: async () => {
        if (state.failDelete) throw new Error("rm failed");
        state.deleted++;
        state.record = null;
      },
      exchangeCode: async (params) => {
        expect(params.codeVerifier.length).toBeGreaterThan(0);
        expect(params.redirectUri).toBe(options.redirectUri ?? getGoogleRedirectUri({}, state.config?.redirectUri));
        return {
          accessToken: `access-for-${params.code}`,
          refreshToken: `refresh-for-${params.code}`,
          expiresInSec: 3600,
          scope: "openid email",
        };
      },
      fetchEmail: async () => state.email,
      revokeToken: async (token) => {
        state.revoked.push(token);
        return true;
      },
      redirectUri: () => {
        if (options.invalidRedirect) throw new Error("invalid configuration");
        return options.redirectUri ?? getGoogleRedirectUri({}, state.config?.redirectUri);
      },
      validateSession: options.validateSession ?? (() => true),
      now: () => state.now,
    }),
  );
  return { app, state };
}

async function connectState(app: Hono): Promise<string> {
  const response = await app.request("http://localhost/api/google/connect", { method: "POST", headers: SESSION, redirect: "manual" });
  expect(response.status).toBe(302);
  const location = response.headers.get("location") ?? "";
  expect(location).toContain("accounts.google.com/o/oauth2/v2/auth");
  return new URL(location).searchParams.get("state") ?? "";
}

beforeEach(() => {
  clearPendingFlows();
});

describe("google client config routes", () => {
  test("GET returns masked config without the secret", async () => {
    const { app } = makeApp();
    const response = await app.request("http://localhost/api/google/client");
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({ configured: true, clientId: "test-client", hasSecret: true });
    expect(JSON.stringify(body)).not.toContain("super-secret-value");
  });

  test("PUT saves config and blank secret keeps the existing one", async () => {
    const { app, state } = makeApp({ config: null });
    const bad = await app.request("http://localhost/api/google/client", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ clientSecret: "x" }),
    });
    expect(bad.status).toBe(400);

    const saved = await app.request("http://localhost/api/google/client", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ clientId: "new-client", clientSecret: "new-secret" }),
    });
    expect(saved.status).toBe(200);
    expect(state.config).toEqual({ clientId: "new-client", clientSecret: "new-secret" });

    const kept = await app.request("http://localhost/api/google/client", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ clientId: "new-client", clientSecret: "" }),
    });
    expect(kept.status).toBe(200);
    expect(state.config?.clientSecret).toBe("new-secret");
  });

  test("public callback can be saved, kept, validated, and cleared without losing the secret", async () => {
    const { app, state } = makeApp();
    const put = (body: object) => app.request("http://localhost/api/google/client", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const redirectUri = "https://admin.example.com/api/auth/google/callback";
    expect((await put({ clientId: "test-client", redirectUri })).status).toBe(200);
    expect(state.config).toEqual({ clientId: "test-client", clientSecret: "super-secret-value", redirectUri });
    expect((await put({ clientId: "test-client" })).status).toBe(200);
    expect(state.config?.redirectUri).toBe(redirectUri);
    expect((await put({ clientId: "test-client", redirectUri: "http://example.com/api/auth/google/callback" })).status).toBe(400);
    expect((await put({ clientId: "test-client", redirectUri: `${redirectUri}?` })).status).toBe(400);
    expect((await put({ clientId: "test-client", redirectUri: `${redirectUri}#` })).status).toBe(400);
    expect(state.config?.redirectUri).toBe(redirectUri);
    expect((await put({ clientId: "test-client", redirectUri: "" })).status).toBe(200);
    expect(state.config).toEqual({ clientId: "test-client", clientSecret: "super-secret-value" });
  });

  test("pasted Admin URL is saved and sent as the exact HTTPS callback", async () => {
    const { app, state } = makeApp();
    const callback = "https://admin.example.com/api/auth/google/callback";
    for (const redirectUri of ["https://admin.example.com", "https://admin.example.com/google-docs", callback]) {
      const saved = await app.request("http://localhost/api/google/client", {
        method: "PUT",
        headers: { ...SESSION, "Content-Type": "application/json" },
        body: JSON.stringify({ clientId: "test-client", redirectUri }),
      });
      expect(saved.status).toBe(200);
      expect((await saved.json()).customRedirectUri).toBe(callback);
      expect(state.config?.redirectUri).toBe(callback);
    }
    const connect = await app.request("http://internal:8080/api/google/connect", {
      method: "POST",
      headers: { ...SESSION, Origin: "https://admin.example.com" },
      redirect: "manual",
    });
    expect(connect.status).toBe(302);
    expect(new URL(connect.headers.get("location") ?? "").searchParams.get("redirect_uri")).toBe(callback);
  });

  test("non-default HTTPS port survives normalization and must match the connect origin", async () => {
    const { app, state } = makeApp();
    const saved = await app.request("http://localhost/api/google/client", {
      method: "PUT",
      headers: { ...SESSION, "Content-Type": "application/json" },
      body: JSON.stringify({ clientId: "test-client", redirectUri: "https://admin.example.com:8443/google-docs" }),
    });
    expect(saved.status).toBe(200);
    expect(state.config?.redirectUri).toBe("https://admin.example.com:8443/api/auth/google/callback");
    const connect = (origin: string) => app.request("http://internal:8080/api/google/connect", {
      method: "POST",
      headers: { ...SESSION, Origin: origin },
      redirect: "manual",
    });
    expect((await connect("https://admin.example.com")).status).toBe(400);
    const allowed = await connect("https://admin.example.com:8443");
    expect(allowed.status).toBe(302);
    expect(new URL(allowed.headers.get("location") ?? "").searchParams.get("redirect_uri")).toBe(state.config?.redirectUri);
  });
});

describe("google connect + callback", () => {
  test("invalid saved redirect remains editable, cannot connect, and can be cleared", async () => {
    const invalid = "https://admin.example.com/api/auth/google/callback?";
    const { app, state } = makeApp({ config: { clientId: "test-client", clientSecret: "super-secret-value", redirectUri: invalid } });
    const page = await app.request("http://localhost/google-docs");
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain("Invalid saved Google redirect URI");
    expect(html).toContain(`value="${invalid}"`);
    expect(html).toContain('id="google-connect-button" disabled');
    const connect = await app.request("http://localhost/api/google/connect", { method: "POST", headers: SESSION });
    expect(connect.status).toBe(500);
    expect(await connect.json()).toMatchObject({ error: expect.stringContaining("Invalid saved Google redirect URI") });
    const clear = await app.request("http://localhost/api/google/client", {
      method: "PUT",
      headers: { ...SESSION, "Content-Type": "application/json" },
      body: JSON.stringify({ clientId: "test-client", redirectUri: "" }),
    });
    expect(clear.status).toBe(200);
    expect(state.config?.redirectUri).toBeUndefined();
    const repaired = await app.request("http://localhost/google-docs");
    expect(await repaired.text()).not.toContain("Invalid saved Google redirect URI");
    expect((await app.request("http://localhost/api/google/connect", { method: "POST", headers: SESSION })).status).toBe(302);
  });

  test("public HTTPS callback works behind TLS termination and is used for authorization and exchange", async () => {
    const redirectUri = "https://admin.example.com/api/auth/google/callback";
    const { app, state } = makeApp();
    const saved = await app.request("https://admin.example.com/api/google/client", {
      method: "PUT",
      headers: { ...SESSION, "Content-Type": "application/json" },
      body: JSON.stringify({ clientId: "test-client", redirectUri }),
    });
    expect(saved.status).toBe(200);
    const page = await app.request("https://admin.example.com/google-docs");
    expect(await page.text()).toContain(redirectUri);
    const connect = await app.request("http://internal:8080/api/google/connect", {
      method: "POST",
      headers: { ...SESSION, Origin: "https://admin.example.com", "X-Forwarded-Host": "untrusted.example", "X-Forwarded-Proto": "http" },
      redirect: "manual",
    });
    expect(connect.status).toBe(302);
    const authorization = new URL(connect.headers.get("location") ?? "");
    expect(authorization.searchParams.get("redirect_uri")).toBe(redirectUri);
    const stateParam = authorization.searchParams.get("state");
    expect(stateParam).toBeTruthy();
    const callback = await app.request(`https://admin.example.com/api/auth/google/callback?code=code-1&state=${stateParam}`, {
      headers: SESSION,
    });
    expect(await callback.text()).toContain("Google connected");
    expect(state.written).toHaveLength(1);
  });

  test("public callback rejects cross-origin or missing browser origin before creating a flow", async () => {
    const { app } = makeApp({ config: {
      clientId: "test-client",
      clientSecret: "super-secret-value",
      redirectUri: "https://admin.example.com/api/auth/google/callback",
    } });
    for (const origin of ["http://localhost:8082", "", "https://admin.example.com.evil.test", "https://admin.example.com:8443", "http://admin.example.com"]) {
      const connect = await app.request("http://localhost/api/google/connect", {
        method: "POST",
        headers: { ...SESSION, ...(origin ? { Origin: origin } : {}) },
        redirect: "manual",
      });
      expect(connect.status).toBe(400);
      expect(await connect.text()).toContain("Open and sign in to the Google Docs Admin page at https://admin.example.com");
      expect(connect.headers.get("location")).toBeNull();
    }
  });

  test("connect without client config is rejected", async () => {
    const { app } = makeApp({ config: null });
    const response = await app.request("http://localhost/api/google/connect", { method: "POST", headers: SESSION });
    expect(response.status).toBe(400);
  });

  test("successful callback exchanges, stores the record, and is single-use", async () => {
    const { app, state } = makeApp();
    const stateParam = await connectState(app);
    expect(stateParam.length).toBeGreaterThan(0);

    const callback = await app.request(`http://localhost/api/auth/google/callback?code=code-1&state=${stateParam}`, {
      headers: SESSION,
    });
    expect(callback.status).toBe(200);
    expect(await callback.text()).toContain("Google connected");
    expect(state.written).toHaveLength(1);
    expect(state.written[0]).toMatchObject({ accessToken: "access-for-code-1", refreshToken: "refresh-for-code-1", email: "me@gmail.com" });

    const replay = await app.request(`http://localhost/api/auth/google/callback?code=code-1&state=${stateParam}`, {
      headers: SESSION,
    });
    expect(await replay.text()).toContain("Google connection failed");
    expect(state.written).toHaveLength(1);
  });

  test("callback bound to a different session stores nothing", async () => {
    const { app, state } = makeApp();
    const stateParam = await connectState(app);
    const callback = await app.request(`http://localhost/api/auth/google/callback?code=code-1&state=${stateParam}`, {
      headers: { Cookie: "session=someone-else" },
    });
    expect(await callback.text()).toContain("expired or does not match");
    expect(state.written).toHaveLength(0);
  });

  test("denied consent and missing code store nothing", async () => {
    const { app, state } = makeApp();
    const denied = await app.request("http://localhost/api/auth/google/callback?error=access_denied&state=x", { headers: SESSION });
    expect(await denied.text()).toContain("access_denied");
    const missing = await app.request("http://localhost/api/auth/google/callback", { headers: SESSION });
    expect(await missing.text()).toContain("Missing authorization code");
    expect(state.written).toHaveLength(0);
  });

  test("callback with an expired Admin session renders guidance and stores nothing", async () => {
    const { app, state } = makeApp({}, { validateSession: () => false });
    const stateParam = await connectState(app);
    const callback = await app.request(`http://localhost/api/auth/google/callback?code=code-1&state=${stateParam}`, {
      headers: SESSION,
    });
    expect(callback.status).toBe(200);
    expect(await callback.text()).toContain("Admin session has expired");
    expect(state.written).toHaveLength(0);
  });

  test("reconnect overwrites the previous record", async () => {
    const { app, state } = makeApp();
    const first = await connectState(app);
    await app.request(`http://localhost/api/auth/google/callback?code=one&state=${first}`, { headers: SESSION });
    state.email = "other@gmail.com";
    const second = await connectState(app);
    await app.request(`http://localhost/api/auth/google/callback?code=two&state=${second}`, { headers: SESSION });
    expect(state.written).toHaveLength(2);
    expect(state.record).toMatchObject({ refreshToken: "refresh-for-two", email: "other@gmail.com" });
  });
});

describe("google manual callback (remote browser)", () => {
  const manualPost = (app: Hono, redirectUrl: unknown) =>
    app.request("http://localhost/api/google/manual-callback", {
      method: "POST",
      headers: { ...SESSION, "Content-Type": "application/json" },
      body: JSON.stringify({ redirectUrl }),
    });

  test("pasted redirect URL completes the connection via the stored verifier", async () => {
    const { app, state } = makeApp();
    const stateParam = await connectState(app);
    const response = await manualPost(
      app,
      `http://localhost:8082/api/auth/google/callback?code=mc-1&state=${stateParam}`,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(state.written[0]).toMatchObject({ accessToken: "access-for-mc-1", refreshToken: "refresh-for-mc-1" });
  });

  test("bare query string pastes are accepted too", async () => {
    const { app, state } = makeApp();
    const stateParam = await connectState(app);
    const response = await manualPost(app, `?code=mc-2&state=${stateParam}`);
    expect(response.status).toBe(200);
    expect(state.record?.refreshToken).toBe("refresh-for-mc-2");
  });

  test("malformed paste is rejected without storing anything", async () => {
    const { app, state } = makeApp();
    await connectState(app);
    for (const bad of ["not a url", "", 42, null]) {
      const response = await manualPost(app, bad);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ ok: false });
    }
    expect(state.written).toHaveLength(0);
  });

  test("stale state and Google errors in the pasted URL are rejected with guidance", async () => {
    const { app, state } = makeApp();
    const stale = await manualPost(app, "http://localhost:8082/api/auth/google/callback?code=x&state=stale-state");
    expect(stale.status).toBe(400);
    expect(JSON.stringify(await stale.json())).toContain("expired or does not match");

    const denied = await manualPost(app, "http://localhost:8082/api/auth/google/callback?error=access_denied&state=x");
    expect(denied.status).toBe(400);
    expect(JSON.stringify(await denied.json())).toContain("access_denied");
    expect(state.written).toHaveLength(0);
  });
});

describe("google status + disconnect", () => {
  test("status reflects the stored record without token material", async () => {
    const { app, state } = makeApp();
    const stateParam = await connectState(app);
    await app.request(`http://localhost/api/auth/google/callback?code=c&state=${stateParam}`, { headers: SESSION });
    const response = await app.request("http://localhost/api/google/status");
    const body = await response.json();
    expect(body).toMatchObject({ connected: true, email: "me@gmail.com" });
    expect(JSON.stringify(body)).not.toContain("refresh-for-c");
    expect(state.record).not.toBeNull();
  });

  test("disconnect revokes the refresh token and deletes the record", async () => {
    const { app, state } = makeApp();
    const stateParam = await connectState(app);
    await app.request(`http://localhost/api/auth/google/callback?code=c&state=${stateParam}`, { headers: SESSION });
    const response = await app.request("http://localhost/api/google/disconnect", { method: "POST", headers: SESSION });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, revoked: true });
    expect(state.revoked).toEqual(["refresh-for-c"]);
    expect(state.deleted).toBe(1);
    expect(state.record).toBeNull();
  });

  test("disconnect reports failure when the token record cannot be removed", async () => {
    const { app, state } = makeApp();
    const stateParam = await connectState(app);
    await app.request(`http://localhost/api/auth/google/callback?code=c&state=${stateParam}`, { headers: SESSION });
    state.failDelete = true;
    const response = await app.request("http://localhost/api/google/disconnect", { method: "POST", headers: SESSION });
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ ok: false });
    expect(state.record).not.toBeNull();
  });
});
