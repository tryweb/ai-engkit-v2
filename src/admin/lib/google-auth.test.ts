import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExecResult } from "./docker";
import {
  buildAuthorizationUrl,
  buildGoogleTokenRecord,
  classifyGoogleExpiry,
  clearPendingFlows,
  computeCodeChallenge,
  consumePendingFlow,
  deleteGoogleTokenRecord,
  exchangeAuthorizationCode,
  fetchGoogleEmail,
  getGoogleRedirectUri,
  getGoogleStatus,
  maskGoogleClientConfig,
  normalizeGoogleRedirectUri,
  readGoogleClientConfig,
  readGoogleTokenRecord,
  startPendingFlow,
  writeGoogleClientConfig,
  writeGoogleTokenRecord,
  type GoogleTokenRecord,
} from "./google-auth";

const CLIENT = { clientId: "test-client", clientSecret: "super-secret-value" };

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

describe("authorization URL + PKCE", () => {
  test("requests documents+spreadsheets scopes offline with consent and PKCE", () => {
    const url = new URL(
      buildAuthorizationUrl({
        clientId: CLIENT.clientId,
        redirectUri: "http://localhost:8082/api/auth/google/callback",
        state: "state-xyz",
        codeChallenge: "challenge-abc",
      }),
    );
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(url.searchParams.get("client_id")).toBe("test-client");
    expect(url.searchParams.get("redirect_uri")).toBe("http://localhost:8082/api/auth/google/callback");
    expect(url.searchParams.get("response_type")).toBe("code");
    const scopes = (url.searchParams.get("scope") ?? "").split(" ");
    expect(scopes).toContain("https://www.googleapis.com/auth/documents");
    expect(scopes).toContain("https://www.googleapis.com/auth/spreadsheets");
    expect(scopes).toContain("openid");
    expect(scopes).toContain("email");
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("prompt")).toBe("consent");
    expect(url.searchParams.get("code_challenge")).toBe("challenge-abc");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("state")).toBe("state-xyz");
  });

  test("computes the RFC 7636 S256 challenge vector", async () => {
    expect(await computeCodeChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe(
      "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
    );
  });

  test("redirect URI derives from ADMIN_V2_PORT with 8082 default", () => {
    expect(getGoogleRedirectUri({})).toBe("http://localhost:8082/api/auth/google/callback");
    expect(getGoogleRedirectUri({ ADMIN_V2_PORT: "8080" })).toBe("http://localhost:8080/api/auth/google/callback");
    expect(getGoogleRedirectUri({ ADMIN_V2_PORT: "8083" })).toBe("http://localhost:8083/api/auth/google/callback");
    expect(getGoogleRedirectUri({}, " ")).toBe("http://localhost:8082/api/auth/google/callback");
  });

  test("explicit HTTPS callback takes precedence and is used in the authorization URL", () => {
    const redirectUri = "https://admin.example.com/api/auth/google/callback";
    expect(getGoogleRedirectUri({ ADMIN_V2_PORT: "8080" }, ` ${redirectUri} `)).toBe(redirectUri);
    const authorization = new URL(buildAuthorizationUrl({
      clientId: CLIENT.clientId,
      redirectUri,
      state: "state",
      codeChallenge: "challenge",
    }));
    expect(authorization.searchParams.get("redirect_uri")).toBe(redirectUri);
  });

  test("invalid explicit callbacks fail closed", () => {
    for (const uri of [
      "http://admin.example.com/api/auth/google/callback",
      "https://admin.example.com/api/auth/google/callback/",
      "https://admin.example.com/api/auth/google/callback?code=secret",
      "https://admin.example.com/api/auth/google/callback#fragment",
      "https://admin.example.com/api/auth/google/callback?",
      "https://admin.example.com/api/auth/google/callback#",
      "https://user:password@admin.example.com/api/auth/google/callback",
      "https://admin.example.com/other",
      "not a url",
    ]) {
      expect(() => getGoogleRedirectUri({}, uri)).toThrow("Invalid redirect URI");
    }
  });

  test("normalizes only supported public HTTPS Admin URLs to the callback", () => {
    const callback = "https://admin.example.com/api/auth/google/callback";
    for (const input of [
      "https://admin.example.com",
      "https://admin.example.com/",
      "https://admin.example.com/google-docs",
      "https://admin.example.com/google-docs/",
      callback,
      " https://admin.example.com/google-docs ",
    ]) {
      expect(normalizeGoogleRedirectUri(input)).toBe(callback);
    }
    expect(normalizeGoogleRedirectUri("https://admin.example.com:8443/google-docs")).toBe(
      "https://admin.example.com:8443/api/auth/google/callback",
    );
    expect(normalizeGoogleRedirectUri(" ")).toBe("");
    for (const input of [
      "http://admin.example.com/google-docs",
      "https://admin.example.com/other",
      "https://admin.example.com/prefix/google-docs",
      "https://admin.example.com/abc/../google-docs",
      "https://admin.example.com/a/%2e%2e/google-docs",
      "https://admin.example.com\\google-docs",
      "https://admin.example.com/google-docs?code=secret",
      "https://admin.example.com/google-docs?",
      "https://admin.example.com/google-docs#",
      "https://user:password@admin.example.com/google-docs",
      "not a url",
    ]) {
      expect(() => normalizeGoogleRedirectUri(input)).toThrow("Invalid public HTTPS URL");
    }
  });
});

describe("pending flows", () => {
  test("consume returns the flow once, bound to the Admin session", () => {
    clearPendingFlows();
    const state = startPendingFlow(
      { codeVerifier: "verifier", redirectUri: "http://localhost:8082/api/auth/google/callback", sessionToken: "sess-1" },
      1_000,
      "fixed-state",
    );
    expect(state).toBe("fixed-state");
    expect(consumePendingFlow("fixed-state", "other-session", 2_000)).toBeNull();
    // Single-use even after a mismatched attempt consumed the entry.
    expect(consumePendingFlow("fixed-state", "sess-1", 2_000)).toBeNull();
  });

  test("consume succeeds for the bound session and only once", () => {
    clearPendingFlows();
    startPendingFlow(
      { codeVerifier: "verifier", redirectUri: "r", sessionToken: "sess-1" },
      1_000,
      "fixed-state-2",
    );
    const flow = consumePendingFlow("fixed-state-2", "sess-1", 2_000);
    expect(flow?.codeVerifier).toBe("verifier");
    expect(consumePendingFlow("fixed-state-2", "sess-1", 2_000)).toBeNull();
  });

  test("expired flows are rejected", () => {
    clearPendingFlows();
    startPendingFlow({ codeVerifier: "v", redirectUri: "r", sessionToken: "s" }, 0, "old-state");
    expect(consumePendingFlow("old-state", "s", 11 * 60 * 1000)).toBeNull();
  });
});

describe("token exchange + refresh", () => {
  test("exchanges the code with the verifier and parses refresh_token_expires_in", async () => {
    let seenBody = "";
    const fakeFetch = async (_input: string | URL, init?: RequestInit): Promise<Response> => {
      seenBody = String(init?.body ?? "");
      return jsonResponse({
        access_token: "access-1",
        refresh_token: "refresh-1",
        expires_in: 3599,
        scope: "https://www.googleapis.com/auth/documents openid",
        refresh_token_expires_in: 604800,
      });
    };
    const tokens = await exchangeAuthorizationCode(
      { code: "code-1", codeVerifier: "verifier", redirectUri: "http://localhost:8082/api/auth/google/callback", ...CLIENT },
      fakeFetch,
    );
    const params = new URLSearchParams(seenBody);
    expect(params.get("grant_type")).toBe("authorization_code");
    expect(params.get("code")).toBe("code-1");
    expect(params.get("code_verifier")).toBe("verifier");
    expect(params.get("client_secret")).toBe("super-secret-value");
    expect(tokens).toMatchObject({ accessToken: "access-1", refreshToken: "refresh-1", refreshTokenExpiresInSec: 604800 });
  });

  test("exchange without a refresh token throws", async () => {
    const fakeFetch = async (): Promise<Response> => jsonResponse({ access_token: "access-only" });
    await expect(
      exchangeAuthorizationCode(
        { code: "c", codeVerifier: "v", redirectUri: "r", ...CLIENT },
        fakeFetch,
      ),
    ).rejects.toThrow("no refresh token");
  });

  test("userinfo email is fetched with the bearer token", async () => {
    const fakeFetch = async (_input: string | URL, init?: RequestInit): Promise<Response> => {
      expect((init?.headers as Record<string, string>)["Authorization"]).toBe("Bearer access-1");
      return jsonResponse({ email: "me@gmail.com" });
    };
    expect(await fetchGoogleEmail("access-1", fakeFetch)).toBe("me@gmail.com");
  });
});

describe("client config store", () => {
  test("round-trips at mode 0600 and masks the secret", () => {
    const dir = mkdtempSync(join(tmpdir(), "google-client-"));
    const path = join(dir, "google-oauth-client.json");
    const previous = process.env.GOOGLE_CLIENT_CONFIG_PATH;
    process.env.GOOGLE_CLIENT_CONFIG_PATH = path;
    try {
      expect(readGoogleClientConfig()).toBeNull();
      writeGoogleClientConfig(CLIENT);
      expect(statSync(path).mode & 0o777).toBe(0o600);
      expect(readGoogleClientConfig()).toEqual(CLIENT);
      writeGoogleClientConfig({ ...CLIENT, redirectUri: "https://admin.example.com/api/auth/google/callback" });
      expect(readGoogleClientConfig()).toEqual({ ...CLIENT, redirectUri: "https://admin.example.com/api/auth/google/callback" });
      const masked = maskGoogleClientConfig(CLIENT);
      expect(masked.configured).toBe(true);
      expect(masked.clientId).toBe("test-client");
      expect(JSON.stringify(masked)).not.toContain("super-secret-value");
      expect(maskGoogleClientConfig(null).configured).toBe(false);
    } finally {
      if (previous === undefined) delete process.env.GOOGLE_CLIENT_CONFIG_PATH;
      else process.env.GOOGLE_CLIENT_CONFIG_PATH = previous;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("expiry classification", () => {
  const now = 10 * 24 * 60 * 60 * 1000;
  test("explicit refresh expiry drives active/expiring/expired", () => {
    const base = { connectedAt: 0, refreshTokenExpiresAt: now + 3 * 24 * 60 * 60 * 1000 };
    expect(classifyGoogleExpiry(base, now)).toMatchObject({ state: "active", estimated: false });
    expect(classifyGoogleExpiry({ ...base, refreshTokenExpiresAt: now + 24 * 60 * 60 * 1000 }, now).state).toBe("expiring");
    expect(classifyGoogleExpiry({ ...base, refreshTokenExpiresAt: now - 1 }, now).state).toBe("expired");
  });

  test("missing explicit expiry falls back to the Testing 7-day estimate", () => {
    const result = classifyGoogleExpiry({ connectedAt: now, refreshTokenExpiresAt: null }, now);
    expect(result).toMatchObject({ state: "active", estimated: true, expiresAtMs: now + 7 * 24 * 60 * 60 * 1000 });
    expect(classifyGoogleExpiry({ connectedAt: now - 8 * 24 * 60 * 60 * 1000, refreshTokenExpiresAt: null }, now).state).toBe("expired");
  });
});

describe("token record persistence via exec", () => {
  const record: GoogleTokenRecord = buildGoogleTokenRecord(
    { accessToken: "access-1", refreshToken: "refresh-1", expiresInSec: 3600, scope: "openid email" },
    CLIENT,
    "me@gmail.com",
    1_700_000_000_000,
  );

  test("write sends the record via stdin to a tmp file then renames at 0600", async () => {
    const calls: Array<{ command: string; stdin?: string }> = [];
    const exec = async (command: string, _timeoutMs?: number, options?: { stdin?: string }): Promise<ExecResult> => {
      calls.push({ command, stdin: options?.stdin });
      return { stdout: "", stderr: "", exitCode: 0 };
    };
    await writeGoogleTokenRecord(record, exec);
    expect(calls).toHaveLength(1);
    expect(calls[0].command).toContain("tokens.json.tmp");
    expect(calls[0].command).toContain("chmod 600");
    expect(calls[0].command).toContain("mv ");
    expect(JSON.parse(calls[0].stdin ?? "")).toMatchObject({ refreshToken: "refresh-1", email: "me@gmail.com" });
  });

  test("read parses the record and tolerates a missing file", async () => {
    const execOk = async (): Promise<ExecResult> => ({ stdout: JSON.stringify(record), stderr: "", exitCode: 0 });
    expect(await readGoogleTokenRecord(execOk)).toMatchObject({ email: "me@gmail.com" });
    const execMissing = async (): Promise<ExecResult> => ({ stdout: "", stderr: "no such file", exitCode: 1 });
    expect(await readGoogleTokenRecord(execMissing)).toBeNull();
  });

  test("delete removes the record file", async () => {
    const commands: string[] = [];
    const exec = async (command: string): Promise<ExecResult> => {
      commands.push(command);
      return { stdout: "", stderr: "", exitCode: 0 };
    };
    await deleteGoogleTokenRecord(exec);
    expect(commands[0]).toContain("rm -f");
    expect(commands[0]).toContain("tokens.json");
  });

  test("delete failure is reported, not swallowed", async () => {
    const exec = async (): Promise<ExecResult> => ({ stdout: "", stderr: "rm failed", exitCode: 1 });
    await expect(deleteGoogleTokenRecord(exec)).rejects.toThrow("Failed to delete Google token record");
  });

  test("status exposes metadata only — no token material", async () => {
    const exec = async (): Promise<ExecResult> => ({ stdout: JSON.stringify(record), stderr: "", exitCode: 0 });
    const status = await getGoogleStatus({ exec, now: record.connectedAt + 1000, env: {} });
    expect(status.connected).toBe(true);
    expect(status.email).toBe("me@gmail.com");
    expect(status.scopes).toEqual(["openid", "email"]);
    expect(status.redirectUri).toBe("http://localhost:8082/api/auth/google/callback");
    const serialized = JSON.stringify(status);
    expect(serialized).not.toContain("access-1");
    expect(serialized).not.toContain("refresh-1");
    expect(serialized).not.toContain("super-secret-value");
  });
});
