/**
 * Google OAuth for Docs/Sheets access.
 *
 * Authorization-code flow with PKCE, mirroring `openai-oauth.ts`: pending
 * flow state (code verifier + Admin session binding) stays server-side and
 * tokens never reach the browser. Client credentials live in admin-data
 * (0600, masked in UI, never in .env — provider-keys pattern); the token
 * record is written into ai-dev via docker exec so sessions inherit the
 * connected Google account without ever seeing token material.
 */
import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { execInAiDev, type ExecOptions, type ExecResult } from "./docker";
import { maskKey } from "./provider-keys";

export const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GOOGLE_REVOKE_URL = "https://oauth2.googleapis.com/revoke";
export const GOOGLE_USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo";
export const GOOGLE_SCOPES = [
  "https://www.googleapis.com/auth/documents",
  "https://www.googleapis.com/auth/spreadsheets",
  "openid",
  "email",
];
export const GOOGLE_CLIENT_CONFIG_PATH = "/opt/ai-engkit/admin-data/google-oauth-client.json";
export const GOOGLE_TOKENS_REMOTE_PATH = "$HOME/.config/google/tokens.json";
const PENDING_TTL_MS = 10 * 60 * 1000;
const TESTING_REFRESH_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const EXPIRING_WINDOW_MS = 48 * 60 * 60 * 1000;

export type HttpFetch = (input: string | URL, init?: RequestInit) => Promise<Response>;
export type GoogleExec = (command: string, timeoutMs?: number, options?: ExecOptions) => Promise<ExecResult>;

export interface GoogleClientConfig {
  clientId: string;
  clientSecret: string;
  redirectUri?: string;
}

export interface GoogleTokenRecord {
  clientId: string;
  clientSecret: string;
  accessToken: string;
  refreshToken: string;
  /** Milliseconds since epoch. */
  accessExpiresAt: number;
  /** Milliseconds since epoch, or null when Google did not report one. */
  refreshTokenExpiresAt: number | null;
  connectedAt: number;
  email: string;
  scopes: string[];
}

export interface GoogleTokenResponse {
  accessToken: string;
  refreshToken?: string;
  expiresInSec?: number;
  scope?: string;
  refreshTokenExpiresInSec?: number;
}

export interface MaskedGoogleClientConfig {
  configured: boolean;
  clientId: string;
  hasSecret: boolean;
  maskedSecret: string;
  customRedirectUri: string;
}

export type GoogleExpiryState = "active" | "expiring" | "expired";

export interface GoogleExpiryClassification {
  state: GoogleExpiryState;
  expiresAtMs: number | null;
  /** True when the expiry is the Testing-mode 7-day estimate, not Google-reported. */
  estimated: boolean;
}

export interface GoogleStatus {
  configured: boolean;
  clientId: string;
  hasSecret: boolean;
  maskedSecret: string;
  connected: boolean;
  email: string;
  scopes: string[];
  connectedAt: number | null;
  expiryState: GoogleExpiryState | null;
  refreshExpiresAtMs: number | null;
  expiryEstimated: boolean;
  redirectUri: string;
  customRedirectUri: string;
}

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function randomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return bytes;
}

/** PKCE verifier (43 chars, RFC 7636 unreserved set via base64url). */
export function generateCodeVerifier(): string {
  return base64Url(randomBytes(32));
}

export async function computeCodeChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return base64Url(new Uint8Array(digest));
}

export function buildAuthorizationUrl(params: {
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
}): string {
  const url = new URL(GOOGLE_AUTH_URL);
  url.searchParams.set("client_id", params.clientId);
  url.searchParams.set("redirect_uri", params.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", GOOGLE_SCOPES.join(" "));
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent");
  url.searchParams.set("code_challenge", params.codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("state", params.state);
  return url.toString();
}

const GOOGLE_CALLBACK_PATH = "/api/auth/google/callback";

/** Normalize operator input before saving; never infer the host from proxy headers. */
export function normalizeGoogleRedirectUri(input: string): string {
  const configured = input.trim();
  if (!configured) return "";
  let url: URL;
  try {
    url = new URL(configured);
  } catch {
    throw new Error("Invalid public HTTPS URL");
  }
  if (
    url.protocol !== "https:" ||
    !url.hostname ||
    url.username ||
    url.password ||
    /[\\\u0000-\u001f\u007f]/.test(configured) ||
    configured.includes("?") ||
    configured.includes("#") ||
    !["/", "/google-docs", "/google-docs/", GOOGLE_CALLBACK_PATH].includes(url.pathname) ||
    !(configured === url.href || (url.pathname === "/" && `${configured}/` === url.href))
  ) {
    throw new Error("Invalid public HTTPS URL");
  }
  return `${url.origin}${GOOGLE_CALLBACK_PATH}`;
}

/** Resolve the registered callback without trusting request or proxy headers. */
export function getGoogleRedirectUri(
  env: Readonly<Record<string, string | undefined>> = process.env,
  customRedirectUri = "",
): string {
  const configured = customRedirectUri.trim();
  if (configured) {
    let url: URL;
    try {
      url = new URL(configured);
    } catch {
      throw new Error("Invalid redirect URI: use an HTTPS URL ending in /api/auth/google/callback");
    }
    if (
      url.protocol !== "https:" ||
      !url.hostname ||
      url.username ||
      url.password ||
      url.pathname !== "/api/auth/google/callback" ||
      configured.includes("?") ||
      configured.includes("#") ||
      url.href !== configured
    ) {
      throw new Error("Invalid redirect URI: use an HTTPS URL ending in /api/auth/google/callback");
    }
    return configured;
  }
  const port = env.ADMIN_V2_PORT?.trim() || "8082";
  return `http://localhost:${port}/api/auth/google/callback`;
}

interface PendingGoogleFlow {
  codeVerifier: string;
  redirectUri: string;
  sessionToken: string;
  expiresAtMs: number;
}

const pendingFlows = new Map<string, PendingGoogleFlow>();

/** Register a started flow and return its state (also the map key). */
export function startPendingFlow(
  flow: { codeVerifier: string; redirectUri: string; sessionToken: string },
  now = Date.now(),
  state = base64Url(randomBytes(32)),
): string {
  pendingFlows.set(state, { ...flow, expiresAtMs: now + PENDING_TTL_MS });
  return state;
}

/** Single-use: consume only when state is live and bound to this Admin session. */
export function consumePendingFlow(state: string, sessionToken: string, now = Date.now()): PendingGoogleFlow | null {
  const flow = pendingFlows.get(state);
  if (!flow) return null;
  pendingFlows.delete(state);
  if (now > flow.expiresAtMs) return null;
  if (!sessionToken || flow.sessionToken !== sessionToken) return null;
  return flow;
}

export function clearPendingFlows(): void {
  pendingFlows.clear();
}

function googleClientConfigPath(): string {
  return process.env.GOOGLE_CLIENT_CONFIG_PATH || GOOGLE_CLIENT_CONFIG_PATH;
}

/** Read the operator's OAuth client config, or null when unset/corrupt. */
export function readGoogleClientConfig(): GoogleClientConfig | null {
  const path = googleClientConfigPath();
  if (!existsSync(path)) return null;
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf-8"));
    if (typeof parsed === "object" && parsed !== null) {
      const value = parsed as Record<string, unknown>;
      if (typeof value.clientId === "string" && typeof value.clientSecret === "string") {
        return {
          clientId: value.clientId,
          clientSecret: value.clientSecret,
          ...(typeof value.redirectUri === "string" ? { redirectUri: value.redirectUri } : {}),
        };
      }
    }
  } catch {
    // Corrupt config: treat as unset rather than crashing the admin.
  }
  return null;
}

export function writeGoogleClientConfig(config: GoogleClientConfig): void {
  const path = googleClientConfigPath();
  if (existsSync(path) && !statSync(path).isFile()) {
    throw new Error(`google-oauth-client.json is not a regular file: ${path}`);
  }
  const tmp = join(dirname(path), `.google-oauth-client.json.tmp`);
  writeFileSync(tmp, JSON.stringify(config, null, 2) + "\n", { mode: 0o600 });
  renameSync(tmp, path);
}

export function maskGoogleClientConfig(config: GoogleClientConfig | null): MaskedGoogleClientConfig {
  if (!config) return { configured: false, clientId: "", hasSecret: false, maskedSecret: "", customRedirectUri: "" };
  return {
    configured: true,
    clientId: config.clientId,
    hasSecret: config.clientSecret.length > 0,
    maskedSecret: config.clientSecret ? maskKey(config.clientSecret) : "",
    customRedirectUri: config.redirectUri ?? "",
  };
}

function parseGoogleTokenBody(body: unknown): GoogleTokenResponse {
  const value = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
  const str = (key: string): string | undefined => (typeof value[key] === "string" ? value[key] : undefined);
  const num = (key: string): number | undefined =>
    typeof value[key] === "number" && Number.isFinite(value[key]) ? value[key] : undefined;
  return {
    accessToken: str("access_token") ?? "",
    refreshToken: str("refresh_token"),
    expiresInSec: num("expires_in"),
    scope: str("scope"),
    refreshTokenExpiresInSec: num("refresh_token_expires_in"),
  };
}

async function postTokenForm(params: URLSearchParams, fetchImpl: HttpFetch): Promise<GoogleTokenResponse> {
  const response = await fetchImpl(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: params.toString(),
  });
  if (!response.ok) throw new Error(`Google token endpoint failed: ${response.status}`);
  const tokens = parseGoogleTokenBody(await response.json());
  if (!tokens.accessToken) throw new Error("Google token endpoint returned no access token");
  return tokens;
}

/** Exchange an authorization code; raw tokens only enter the token record. */
export async function exchangeAuthorizationCode(
  params: { code: string; codeVerifier: string; redirectUri: string; clientId: string; clientSecret: string },
  fetchImpl: HttpFetch = fetch,
): Promise<GoogleTokenResponse> {
  const tokens = await postTokenForm(
    new URLSearchParams({
      grant_type: "authorization_code",
      code: params.code,
      redirect_uri: params.redirectUri,
      client_id: params.clientId,
      client_secret: params.clientSecret,
      code_verifier: params.codeVerifier,
    }),
    fetchImpl,
  );
  if (!tokens.refreshToken) throw new Error("Google token exchange returned no refresh token");
  return tokens;
}

/** Best-effort revoke; returns whether Google accepted the revocation. */
export async function revokeGoogleToken(token: string, fetchImpl: HttpFetch = fetch): Promise<boolean> {
  try {
    const response = await fetchImpl(GOOGLE_REVOKE_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token }).toString(),
    });
    return response.ok;
  } catch {
    return false;
  }
}

/** Connected account email via userinfo; empty string when unavailable. */
export async function fetchGoogleEmail(accessToken: string, fetchImpl: HttpFetch = fetch): Promise<string> {
  try {
    const response = await fetchImpl(GOOGLE_USERINFO_URL, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!response.ok) return "";
    const body: unknown = await response.json();
    if (typeof body === "object" && body !== null && typeof (body as Record<string, unknown>)["email"] === "string") {
      return (body as Record<string, unknown>)["email"] as string;
    }
  } catch {
    // Email is display-only; never block a connection on it.
  }
  return "";
}

/** Pure: build the persisted token record from an exchange response. */
export function buildGoogleTokenRecord(
  tokens: GoogleTokenResponse,
  client: GoogleClientConfig,
  email: string,
  now = Date.now(),
): GoogleTokenRecord {
  const expiresInSec = tokens.expiresInSec ?? 3600;
  return {
    clientId: client.clientId,
    clientSecret: client.clientSecret,
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken ?? "",
    accessExpiresAt: now + expiresInSec * 1000,
    refreshTokenExpiresAt:
      tokens.refreshTokenExpiresInSec !== undefined ? now + tokens.refreshTokenExpiresInSec * 1000 : null,
    connectedAt: now,
    email,
    scopes: tokens.scope ? tokens.scope.split(" ").filter(Boolean) : [...GOOGLE_SCOPES],
  };
}

/**
 * Classify refresh-token expiry. Google only reports
 * `refresh_token_expires_in` in some consent modes; without it, assume the
 * Testing-mode ~7-day lifetime from connect time (flagged via `estimated`).
 */
export function classifyGoogleExpiry(
  record: Pick<GoogleTokenRecord, "connectedAt" | "refreshTokenExpiresAt">,
  now = Date.now(),
): GoogleExpiryClassification {
  const estimated = record.refreshTokenExpiresAt === null;
  const expiresAtMs = record.refreshTokenExpiresAt ?? record.connectedAt + TESTING_REFRESH_TTL_MS;
  if (now >= expiresAtMs) return { state: "expired", expiresAtMs, estimated };
  if (expiresAtMs - now <= EXPIRING_WINDOW_MS) return { state: "expiring", expiresAtMs, estimated };
  return { state: "active", expiresAtMs, estimated };
}

function isTokenRecord(value: unknown): value is GoogleTokenRecord {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.clientId === "string" &&
    typeof record.clientSecret === "string" &&
    typeof record.accessToken === "string" &&
    typeof record.refreshToken === "string"
  );
}

/** Write the token record into ai-dev (tmp + atomic rename, mode 0600). */
export async function writeGoogleTokenRecord(
  record: GoogleTokenRecord,
  exec: GoogleExec = execInAiDev,
): Promise<void> {
  const tmp = `${GOOGLE_TOKENS_REMOTE_PATH}.tmp`;
  const command =
    `mkdir -p "$HOME/.config/google" && cat > "${tmp}" && chmod 600 "${tmp}" && mv "${tmp}" "${GOOGLE_TOKENS_REMOTE_PATH}"`;
  const result = await exec(command, 15_000, { stdin: JSON.stringify(record) + "\n" });
  if (result.exitCode !== 0) throw new Error("Failed to write Google token record into ai-dev");
}

/** Read the token record from ai-dev, or null when absent/corrupt. */
export async function readGoogleTokenRecord(exec: GoogleExec = execInAiDev): Promise<GoogleTokenRecord | null> {
  const result = await exec(`cat "${GOOGLE_TOKENS_REMOTE_PATH}"`, 10_000);
  if (result.exitCode !== 0 || !result.stdout.trim()) return null;
  try {
    const parsed: unknown = JSON.parse(result.stdout);
    return isTokenRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export async function deleteGoogleTokenRecord(exec: GoogleExec = execInAiDev): Promise<void> {
  const result = await exec(`rm -f "${GOOGLE_TOKENS_REMOTE_PATH}"`, 10_000);
  if (result.exitCode !== 0) throw new Error("Failed to delete Google token record from ai-dev");
}

/** Metadata-only status for the Admin UI; never includes token material. */
export async function getGoogleStatus(
  deps: { exec?: GoogleExec; now?: number; env?: Readonly<Record<string, string | undefined>> } = {},
): Promise<GoogleStatus> {
  const config = readGoogleClientConfig();
  const masked = maskGoogleClientConfig(config);
  const record = await readGoogleTokenRecord(deps.exec);
  const now = deps.now ?? Date.now();
  const expiry = record ? classifyGoogleExpiry(record, now) : null;
  return {
    configured: masked.configured,
    clientId: masked.clientId,
    hasSecret: masked.hasSecret,
    maskedSecret: masked.maskedSecret,
    customRedirectUri: masked.customRedirectUri,
    connected: record !== null,
    email: record?.email ?? "",
    scopes: record?.scopes ?? [],
    connectedAt: record?.connectedAt ?? null,
    expiryState: expiry?.state ?? null,
    refreshExpiresAtMs: expiry?.expiresAtMs ?? null,
    expiryEstimated: expiry?.estimated ?? false,
    redirectUri: getGoogleRedirectUri(deps.env, config?.redirectUri),
  };
}
