import { describe, expect, test } from "bun:test";
import {
  createAgentSettingsRoutes,
  validateAgentConfig,
  applyAgentConfig,
  effectiveAgentIdentity,
  type AgentSettingsDeps,
} from "./agent";

function memoryDeps(initial: Record<string, string> = {}): {
  deps: AgentSettingsDeps;
  store: Record<string, string>;
  caFile: { content: string | null };
  reloads: number;
} {
  const store: Record<string, string> = { ...initial };
  const caFile = { content: null as string | null };
  let reloads = 0;
  return {
    store,
    caFile,
    deps: {
      readEnv: () => ({ ...store }),
      upsert: (key, value) => { store[key] = value; },
      remove: (key) => { delete store[key]; },
      writeCa: (content) => { caFile.content = content; },
      removeCa: () => { caFile.content = null; },
      reload: () => { reloads++; return { state: "disabled", last_error: null }; },
      status: () => ({ state: "disabled", last_error: null }),
    },
    get reloads() { return reloads; },
  };
}

describe("validateAgentConfig", () => {
  test("accepts a minimal empty object", () => {
    expect(validateAgentConfig({})).toBeNull();
  });

  test("accepts a valid wss URL", () => {
    expect(validateAgentConfig({ CENTER_URL: "wss://center.example.com/ws?token=abc" })).toBeNull();
  });

  test("accepts a valid ws URL", () => {
    expect(validateAgentConfig({ CENTER_URL: "ws://localhost:9000" })).toBeNull();
  });

  test("accepts a valid workstation name", () => {
    expect(validateAgentConfig({ WORKSTATION_NAME: "jonathan-198" })).toBeNull();
  });

  test("rejects an invalid workstation name", () => {
    const error = validateAgentConfig({ WORKSTATION_NAME: "Jonathan_198" });
    expect(error).toContain("WORKSTATION_NAME must use lowercase letters, digits and hyphens");
  });

  test("rejects an https URL", () => {
    const error = validateAgentConfig({ CENTER_URL: "https://center.example.com/ws" });
    expect(error).toContain("ws:// or wss://");
  });

  test("rejects a malformed URL", () => {
    const error = validateAgentConfig({ CENTER_URL: "not a url" });
    expect(error).toContain("valid URL");
  });

  test("rejects a non-object body", () => {
    expect(validateAgentConfig("nope")).toContain("JSON object");
    expect(validateAgentConfig(null)).toContain("JSON object");
  });

  test("rejects non-string values", () => {
    expect(validateAgentConfig({ WORKSTATION_NAME: 42 })).toContain("WORKSTATION_NAME must be a string");
    const error = validateAgentConfig({ AGENT_ID: 42 });
    expect(error).toContain("AGENT_ID must be a string");
  });
});

describe("applyAgentConfig", () => {
  test("upserts non-empty values and deletes empty ones", () => {
    const { deps, store } = memoryDeps({ WORKSTATION_NAME: "old-id" });
    applyAgentConfig(deps, { CENTER_URL: "ws://c:9000", WORKSTATION_NAME: "", CENTER_TOKEN: undefined });
    expect(store.CENTER_URL).toBe("ws://c:9000/");
    expect(store.WORKSTATION_NAME).toBeUndefined();
    expect(store.AGENT_ID).toBeUndefined();
  });

  test("trims values before storing", () => {
    const { deps, store } = memoryDeps();
    applyAgentConfig(deps, { WORKSTATION_NAME: "  my-agent  " });
    expect(store.WORKSTATION_NAME).toBe("my-agent");
    expect(store.AGENT_ID).toBeUndefined();
  });

  test("migrates legacy AGENT_ID to WORKSTATION_NAME", () => {
    const { deps, store } = memoryDeps({ AGENT_ID: "legacy-id" });
    applyAgentConfig(deps, { AGENT_ID: "  legacy-id  " });
    expect(store.WORKSTATION_NAME).toBe("legacy-id");
    expect(store.AGENT_ID).toBeUndefined();
  });

  test("prefers WORKSTATION_NAME over legacy AGENT_ID and removes the legacy value", () => {
    const { deps, store } = memoryDeps({ AGENT_ID: "legacy-id" });
    applyAgentConfig(deps, { WORKSTATION_NAME: "jonathan", AGENT_ID: "legacy-id" });
    expect(store.WORKSTATION_NAME).toBe("jonathan");
    expect(store.AGENT_ID).toBeUndefined();
  });

  test("extracts embedded token and CA before storing the connection settings", () => {
    const ctx = memoryDeps();
    const pem = "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----";
    const encoded = Buffer.from(pem, "utf-8").toString("base64url");

    applyAgentConfig(ctx.deps, {
      CENTER_URL: `wss://center.example.com/agent?token=secret-token&ca=${encoded}`,
      WORKSTATION_NAME: "jonathan",
    });

    expect(ctx.store.CENTER_URL).toBe("wss://center.example.com/agent");
    expect(ctx.store.CENTER_TOKEN).toBe("secret-token");
    expect(ctx.store.CENTER_CA_CERT).toBe("/opt/ai-engkit/admin-data/center-ca.pem");
    expect(ctx.caFile.content).toBe(pem);
  });

  test("reloads after applying", () => {
    const ctx = memoryDeps();
    applyAgentConfig(ctx.deps, { CENTER_URL: "ws://c:9000", WORKSTATION_NAME: "jonathan" });
    expect(ctx.reloads).toBe(1);
  });
});

describe("effectiveAgentIdentity", () => {
  test("uses current env values for a partial payload", () => {
    expect(effectiveAgentIdentity({ CENTER_TOKEN: "x" }, { CENTER_URL: "ws://c", WORKSTATION_NAME: "jonathan" })).toEqual({
      centerUrl: "ws://c",
      workstationName: "jonathan",
    });
  });

  test("resolves legacy AGENT_ID from current env", () => {
    expect(effectiveAgentIdentity({}, { CENTER_URL: "ws://c", AGENT_ID: "legacy" })).toEqual({
      centerUrl: "ws://c",
      workstationName: "legacy",
    });
  });

  test("clearing WORKSTATION_NAME clears the effective identity", () => {
    expect(effectiveAgentIdentity({ WORKSTATION_NAME: "" }, { WORKSTATION_NAME: "jonathan" })).toEqual({
      centerUrl: "",
      workstationName: "",
    });
  });
});

describe("createAgentSettingsRoutes", () => {
  test("GET /api/agent/status returns current state", async () => {
    const { deps } = memoryDeps();
    const app = createAgentSettingsRoutes(deps);
    const res = await app.request("http://localhost/api/agent/status");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ state: "disabled", last_error: null });
  });

  test("PUT /api/agent/config applies and returns agent status", async () => {
    const { deps, store } = memoryDeps();
    const app = createAgentSettingsRoutes(deps);
    const res = await app.request("http://localhost/api/agent/config", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ CENTER_URL: "wss://center.example.com/ws", WORKSTATION_NAME: "jonathan" }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      agent_status: { state: "disabled", last_error: null },
      agent_config: {
        CENTER_URL: "wss://center.example.com/ws",
        CENTER_TOKEN: "",
        WORKSTATION_NAME: "jonathan",
        CENTER_CA_CERT: "",
      },
    });
    expect(store.CENTER_URL).toBe("wss://center.example.com/ws");
    expect(store.WORKSTATION_NAME).toBe("jonathan");
  });

  test("PUT /api/agent/config rejects enabling Center without WORKSTATION_NAME", async () => {
    const ctx = memoryDeps();
    const app = createAgentSettingsRoutes(ctx.deps);
    const res = await app.request("http://localhost/api/agent/config", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ CENTER_URL: "wss://center.example.com/ws" }),
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "WORKSTATION_NAME is required when CENTER_URL is set" });
    expect(ctx.store.CENTER_URL).toBeUndefined();
  });

  test("PUT /api/agent/config allows clearing identity when Center is disabled", async () => {
    const ctx = memoryDeps({ CENTER_URL: "ws://c:9000", WORKSTATION_NAME: "jonathan" });
    const app = createAgentSettingsRoutes(ctx.deps);
    const res = await app.request("http://localhost/api/agent/config", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ CENTER_URL: "", WORKSTATION_NAME: "" }),
    });
    expect(res.status).toBe(200);
    expect(ctx.store.WORKSTATION_NAME).toBeUndefined();
    expect(ctx.store.CENTER_URL).toBeUndefined();
  });

  test("PUT /api/agent/config rejects an invalid URL with 400", async () => {
    const { deps, store } = memoryDeps();
    const app = createAgentSettingsRoutes(deps);
    const res = await app.request("http://localhost/api/agent/config", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ CENTER_URL: "https://center.example.com/ws", WORKSTATION_NAME: "jonathan" }),
    });
    expect(res.status).toBe(400);
    expect(store.CENTER_URL).toBeUndefined();
  });

  test("GET /agent renders the settings page with env values", async () => {
    const { deps } = memoryDeps({ CENTER_URL: "wss://c.example.com/ws", WORKSTATION_NAME: "my-agent" });
    const app = createAgentSettingsRoutes(deps);
    const res = await app.request("http://localhost/agent");
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("Center Connection");
    expect(html).toContain("wss://c.example.com/ws");
    expect(html).toContain("id=\"ag-WORKSTATION_NAME\" value=\"my-agent\"");
    expect(html).toContain("CENTER_TOKEN");
  });

  test("GET /agent resolves legacy AGENT_ID and explains the migration", async () => {
    const { deps } = memoryDeps({ CENTER_URL: "wss://c.example.com/ws", AGENT_ID: "legacy-agent" });
    const app = createAgentSettingsRoutes(deps);
    const res = await app.request("http://localhost/agent");
    const html = await res.text();
    expect(html).toContain("id=\"ag-WORKSTATION_NAME\" value=\"legacy-agent\"");
    expect(html).toContain("Currently inherited from legacy AGENT_ID");
  });

  test("GET /agent separates embedded credentials in the rendered settings", async () => {
    const ctx = memoryDeps({ CENTER_URL: "wss://c.example.com/agent?token=secret-token&ca=encoded" });
    const app = createAgentSettingsRoutes(ctx.deps);

    const res = await app.request("http://localhost/agent");
    const html = await res.text();

    expect(html).toContain('id="ag-CENTER_URL" value="wss://c.example.com/agent"');
    expect(html).toContain('id="ag-CENTER_TOKEN"');
    expect(html).toContain('type="password"');
    expect(html).toContain('value="secret-token"');
    expect(html).not.toContain('id="ag-CENTER_URL" value="wss://c.example.com/agent?token=');
  });

  test("GET /agent marks a retained error as resolved when connected", async () => {
    const ctx = memoryDeps();
    ctx.deps.status = () => ({ state: "connected", last_error: "Expected 101 status code" });
    const app = createAgentSettingsRoutes(ctx.deps);

    const res = await app.request("http://localhost/agent");
    const html = await res.text();

    expect(html).toContain("Previous connection error (resolved): Expected 101 status code");
    expect(html).not.toContain("Last error: Expected 101 status code");
  });
});
