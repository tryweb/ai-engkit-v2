import { Hono } from "hono";
import { existsSync, unlinkSync, writeFileSync } from "node:fs";
import { readEnvFile, upsertEnvVar, deleteEnvVar } from "../lib/env";
import {
  isValidWorkstationName,
  resolveWorkstationIdentity,
  resolveWorkstationName,
  WORKSTATION_NAME_RULE,
} from "../lib/workstation-name";
import { reloadAgent, getAgentStatus } from "../agent";
import { extractCaFromUrl, extractTokenFromUrl } from "../agent/protocol";
import { AgentSettingsPage, type AgentSettingsState } from "../views/agent";

const AGENT_KEYS = ["CENTER_URL", "CENTER_TOKEN", "WORKSTATION_NAME", "CENTER_CA_CERT"] as const;
const AGENT_CONFIG_INPUT_KEYS = [...AGENT_KEYS, "AGENT_ID"] as const;
const CENTER_CA_PATH = "/opt/ai-engkit/admin-data/center-ca.pem";

export interface AgentConfigInput {
  CENTER_URL?: string;
  CENTER_TOKEN?: string;
  WORKSTATION_NAME?: string;
  /** Legacy alias accepted for backward compatibility; migrated to WORKSTATION_NAME. */
  AGENT_ID?: string;
  CENTER_CA_CERT?: string;
  [key: string]: unknown;
}

export interface AgentSettingsDeps {
  readEnv: () => Record<string, string>;
  upsert: (key: string, value: string) => void;
  remove: (key: string) => void;
  writeCa: (content: string) => void;
  removeCa: () => void;
  reload: () => AgentSettingsState;
  status: () => AgentSettingsState;
}

export const DEFAULT_AGENT_SETTINGS_DEPS: AgentSettingsDeps = {
  readEnv: readEnvFile,
  upsert: upsertEnvVar,
  remove: deleteEnvVar,
  writeCa: (content) => writeFileSync(CENTER_CA_PATH, content, { encoding: "utf-8", mode: 0o600 }),
  removeCa: () => {
    if (existsSync(CENTER_CA_PATH)) unlinkSync(CENTER_CA_PATH);
  },
  reload: reloadAgent,
  status: getAgentStatus,
};

/** Validate an agent config payload. Returns an error message or null. */
export function validateAgentConfig(input: unknown): string | null {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return "Request body must be a JSON object";
  }
  const record = input as Record<string, unknown>;

  for (const key of AGENT_CONFIG_INPUT_KEYS) {
    if (key in record && record[key] !== undefined && typeof record[key] !== "string") {
      return `${key} must be a string or omitted`;
    }
  }

  const workstationName = typeof record.WORKSTATION_NAME === "string" ? record.WORKSTATION_NAME.trim() : "";
  if (workstationName !== "" && !isValidWorkstationName(workstationName)) {
    return `WORKSTATION_NAME must use ${WORKSTATION_NAME_RULE}`;
  }

  const centerUrl = typeof record.CENTER_URL === "string" ? record.CENTER_URL.trim() : "";
  if (centerUrl !== "") {
    let parsed: URL;
    try {
      parsed = new URL(centerUrl);
    } catch {
      return "CENTER_URL must be a valid URL";
    }
    if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") {
      return "CENTER_URL must use ws:// or wss://";
    }
  }

  return null;
}

/** Apply a validated config payload to the env file and reload the agent. */
export function applyAgentConfig(deps: AgentSettingsDeps, input: AgentConfigInput): void {
  const rawCenterUrl = input.CENTER_URL?.trim() ?? "";
  let centerUrl = rawCenterUrl;
  let embeddedToken: string | null = null;
  let embeddedCa: string | null = null;

  if (rawCenterUrl !== "") {
    const parsed = new URL(rawCenterUrl);
    embeddedToken = extractTokenFromUrl(rawCenterUrl);
    embeddedCa = extractCaFromUrl(rawCenterUrl);
    if (embeddedToken !== null) parsed.searchParams.delete("token");
    if (embeddedCa !== null) parsed.searchParams.delete("ca");
    centerUrl = parsed.toString();
  }

  if (centerUrl !== "") deps.upsert("CENTER_URL", centerUrl);
  else deps.remove("CENTER_URL");

  const token = embeddedToken || input.CENTER_TOKEN?.trim() || "";
  if (token !== "") deps.upsert("CENTER_TOKEN", token);
  else deps.remove("CENTER_TOKEN");

  const hasWorkstationInput = Object.prototype.hasOwnProperty.call(input, "WORKSTATION_NAME");
  const hasLegacyInput = Object.prototype.hasOwnProperty.call(input, "AGENT_ID");
  if (hasWorkstationInput || hasLegacyInput) {
    const workstationName = typeof input.WORKSTATION_NAME === "string" ? input.WORKSTATION_NAME.trim() : "";
    const legacyName = typeof input.AGENT_ID === "string" ? input.AGENT_ID.trim() : "";
    const resolvedName = workstationName !== "" ? workstationName : legacyName;
    if (resolvedName !== "") {
      deps.upsert("WORKSTATION_NAME", resolvedName);
      deps.remove("AGENT_ID");
    } else {
      deps.remove("WORKSTATION_NAME");
      deps.remove("AGENT_ID");
    }
  }

  if (embeddedCa !== null) {
    deps.writeCa(embeddedCa);
    deps.upsert("CENTER_CA_CERT", CENTER_CA_PATH);
  } else {
    const caPath = input.CENTER_CA_CERT?.trim() ?? "";
    if (caPath !== "") deps.upsert("CENTER_CA_CERT", caPath);
    else {
      deps.removeCa();
      deps.remove("CENTER_CA_CERT");
    }
  }

  deps.reload();
}

function agentConfigView(env: Record<string, string>): Record<string, string> {
  const identity = resolveWorkstationIdentity(env);
  return {
    CENTER_URL: env.CENTER_URL ?? "",
    CENTER_TOKEN: env.CENTER_TOKEN ?? "",
    WORKSTATION_NAME: identity.name ?? "",
    CENTER_CA_CERT: env.CENTER_CA_CERT ?? "",
  };
}

/** Effective values after applying a partial config payload to the current env. */
export function effectiveAgentIdentity(
  input: AgentConfigInput,
  currentEnv: Record<string, string>,
): { centerUrl: string; workstationName: string } {
  const hasCenterUrl = Object.prototype.hasOwnProperty.call(input, "CENTER_URL");
  const centerUrl = hasCenterUrl
    ? (typeof input.CENTER_URL === "string" ? input.CENTER_URL.trim() : "")
    : (currentEnv.CENTER_URL ?? "").trim();
  const hasWorkstationInput = Object.prototype.hasOwnProperty.call(input, "WORKSTATION_NAME");
  const hasLegacyInput = Object.prototype.hasOwnProperty.call(input, "AGENT_ID");
  let workstationName = resolveWorkstationName(currentEnv) ?? "";
  if (hasWorkstationInput) {
    const value = typeof input.WORKSTATION_NAME === "string" ? input.WORKSTATION_NAME.trim() : "";
    const legacyValue = hasLegacyInput && typeof input.AGENT_ID === "string" ? input.AGENT_ID.trim() : "";
    workstationName = value !== "" ? value : legacyValue;
  } else if (hasLegacyInput) {
    workstationName = typeof input.AGENT_ID === "string" ? input.AGENT_ID.trim() : "";
  }
  return { centerUrl, workstationName };
}

export function createAgentSettingsRoutes(deps: AgentSettingsDeps): Hono {
  const agent = new Hono();

  agent.put("/api/agent/config", async (c) => {
    const body: unknown = await c.req.json().catch(() => null);
    const error = validateAgentConfig(body);
    if (error !== null) return c.json({ error }, 400);
    const input = (body ?? {}) as AgentConfigInput;
    const identity = effectiveAgentIdentity(input, deps.readEnv());
    if (identity.centerUrl !== "" && identity.workstationName === "") {
      return c.json({ error: "WORKSTATION_NAME is required when CENTER_URL is set" }, 400);
    }

    applyAgentConfig(deps, input);
    const env = deps.readEnv();
    return c.json({
      ok: true,
      agent_status: deps.status(),
      agent_config: agentConfigView(env),
    });
  });

  agent.get("/api/agent/status", (c) => {
    return c.json(deps.status());
  });

  agent.get("/agent", (c) => {
    const env = deps.readEnv();
    const identity = resolveWorkstationIdentity(env);
    const centerUrl = env.CENTER_URL ?? "";
    const token = env.CENTER_TOKEN ?? extractTokenFromUrl(centerUrl) ?? "";
    if (centerUrl !== "") {
      const parsed = new URL(centerUrl);
      parsed.searchParams.delete("token");
      parsed.searchParams.delete("ca");
      env.CENTER_URL = parsed.toString();
    }
    env.CENTER_TOKEN = token;
    return c.html(
      AgentSettingsPage({
        status: deps.status(),
        env: agentConfigView(env),
        identity,
      }),
    );
  });

  return agent;
}

/** Default agent settings routes backed by the real env file and singleton runtime. */
export const agentRoutes = createAgentSettingsRoutes(DEFAULT_AGENT_SETTINGS_DEPS);

export default agentRoutes;
