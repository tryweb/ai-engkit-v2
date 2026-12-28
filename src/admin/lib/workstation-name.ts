/**
 * Canonical workstation identity.
 *
 * `WORKSTATION_NAME` is the single human-readable identity for a workstation:
 * Center `agent_id`, SSH key comment labels, and the key used by external
 * ai-nfs / scheduling mappings. `AGENT_ID` remains accepted as a legacy alias
 * until an operator saves the Center settings (which migrates the value).
 * The container hostname is never used as a fallback.
 */
export const WORKSTATION_NAME_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/;

export const WORKSTATION_NAME_RULE =
  "lowercase letters, digits and hyphens, 1-32 characters, no leading or trailing hyphen";

export type WorkstationNameSource = "workstation_name" | "agent_id" | "none";

export interface WorkstationIdentity {
  name: string | null;
  source: WorkstationNameSource;
  legacyAgentId: string | null;
  conflict: boolean;
}

export function isValidWorkstationName(value: string): boolean {
  return WORKSTATION_NAME_PATTERN.test(value);
}

/** Reduce an arbitrary host name to a valid workstation-name suggestion. */
export function normalizeWorkstationNameSuggestion(raw: string): string {
  const normalized = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+/, "")
    .replace(/-+$/, "")
    .slice(0, 32)
    .replace(/-+$/, "");
  return normalized;
}

/** Resolve the workstation identity, preferring WORKSTATION_NAME over legacy AGENT_ID. */
export function resolveWorkstationIdentity(env: Record<string, string | undefined>): WorkstationIdentity {
  const workstation = (env["WORKSTATION_NAME"] ?? "").trim();
  const legacy = (env["AGENT_ID"] ?? "").trim();
  if (workstation !== "") {
    return {
      name: workstation,
      source: "workstation_name",
      legacyAgentId: legacy === "" ? null : legacy,
      conflict: legacy !== "" && legacy !== workstation,
    };
  }
  if (legacy !== "") {
    return { name: legacy, source: "agent_id", legacyAgentId: legacy, conflict: false };
  }
  return { name: null, source: "none", legacyAgentId: null, conflict: false };
}

export function resolveWorkstationName(env: Record<string, string | undefined>): string | null {
  return resolveWorkstationIdentity(env).name;
}
