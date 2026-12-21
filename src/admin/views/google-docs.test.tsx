import { describe, expect, test } from "bun:test";
import type { GoogleStatus } from "../lib/google-auth";
import { GoogleDocsPage, GoogleDocsResultPage } from "./google-docs";

function status(overrides: Partial<GoogleStatus> = {}): GoogleStatus {
  return {
    configured: false,
    clientId: "",
    hasSecret: false,
    maskedSecret: "",
    connected: false,
    email: "",
    scopes: [],
    connectedAt: null,
    expiryState: null,
    refreshExpiresAtMs: null,
    expiryEstimated: false,
    redirectUri: "http://localhost:8082/api/auth/google/callback",
    customRedirectUri: "",
    ...overrides,
  };
}

describe("GoogleDocsPage", () => {
  test("not-configured state shows setup steps and the exact redirect URI", () => {
    const html = String(GoogleDocsPage(status()));
    expect(html).toContain("Not configured");
    expect(html).toContain("http://localhost:8082/api/auth/google/callback");
    expect(html).toContain("Google Sheets API");
    expect(html).toContain("Web application");
    expect(html).toContain("Testing-mode projects expire refresh tokens");
    expect(html).toContain("Finish connecting from another device");
    expect(html).toContain("google-redirect-url");
    expect(html).toContain("google-custom-redirect-uri");
  });

  test("configured but not connected state offers Connect", () => {
    const html = String(GoogleDocsPage(status({ configured: true, clientId: "cid", hasSecret: true, maskedSecret: "supe…alue" })));
    expect(html).toContain("no Google account is connected yet");
    expect(html).toContain("Connect Google");
    expect(html).toContain('<form method="post" action="/api/google/connect" target="_blank" rel="noopener">');
    expect(html).toContain("Google authorization opens in a new tab");
    expect(html).toContain("supe…alue");
    expect(html).not.toContain("super-secret-value");
  });

  test("public callback is shown in the editable field and registration instructions", () => {
    const redirectUri = "https://admin.example.com/api/auth/google/callback";
    const html = String(GoogleDocsPage(status({ configured: true, hasSecret: true, customRedirectUri: redirectUri, redirectUri })));
    expect(html).toContain(`value="${redirectUri}"`);
    expect(html).toContain(`<code>${redirectUri}</code>`);
    expect(html).toContain("without restarting");
    expect(html).toContain("https://admin.example.com/google-docs");
    expect(html).toContain("Saving converts it to the callback shown above");
  });

  test("connected state shows account, scope labels, and expiry", () => {
    const html = String(
      GoogleDocsPage(
        status({
          configured: true,
          clientId: "cid",
          hasSecret: true,
          connected: true,
          email: "me@gmail.com",
          scopes: ["https://www.googleapis.com/auth/documents", "https://www.googleapis.com/auth/spreadsheets", "openid", "email"],
          connectedAt: 1_700_000_000_000,
          expiryState: "active",
          refreshExpiresAtMs: 1_800_000_000_000,
          expiryEstimated: false,
        }),
      ),
    );
    expect(html).toContain("Connected");
    expect(html).toContain("me@gmail.com");
    expect(html).toContain("Google Docs (read/write)");
    expect(html).toContain("Google Sheets (read/write)");
    expect(html).toContain("Disconnect");
  });

  test("expired estimated state surfaces the 7-day Testing expiry and reconnect", () => {
    const html = String(
      GoogleDocsPage(
        status({
          configured: true,
          clientId: "cid",
          hasSecret: true,
          connected: true,
          email: "me@gmail.com",
          scopes: [],
          connectedAt: 1_700_000_000_000,
          expiryState: "expired",
          refreshExpiresAtMs: 1_700_604_800_000,
          expiryEstimated: true,
        }),
      ),
    );
    expect(html).toContain("Authorization expired");
    expect(html).toContain("~7 days after connecting");
    expect(html).toContain("Reconnect Google");
    expect(html).toContain('<form method="post" action="/api/google/connect" target="_blank" rel="noopener">');
  });
});

describe("GoogleDocsResultPage", () => {
  test("success and failure variants render their guidance", () => {
    expect(String(GoogleDocsResultPage({ ok: true, message: "done" }))).toContain("Google connected");
    const failed = String(GoogleDocsResultPage({ ok: false, message: "try again" }));
    expect(failed).toContain("Google connection failed");
    expect(failed).toContain("try again");
    expect(failed).toContain("/google-docs");
  });
});
