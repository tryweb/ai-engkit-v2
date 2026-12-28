import { describe, expect, test } from "bun:test";
import {
  isValidWorkstationName,
  normalizeWorkstationNameSuggestion,
  resolveWorkstationIdentity,
  resolveWorkstationName,
} from "./workstation-name";

describe("workstation name validation", () => {
  test("accepts lowercase names with digits and interior hyphens", () => {
    expect(isValidWorkstationName("jonathan")).toBe(true);
    expect(isValidWorkstationName("jonathan-198")).toBe(true);
    expect(isValidWorkstationName("ws-ichiayi")).toBe(true);
    expect(isValidWorkstationName("a")).toBe(true);
    expect(isValidWorkstationName("a".repeat(32))).toBe(true);
  });

  test("rejects invalid names", () => {
    expect(isValidWorkstationName("")).toBe(false);
    expect(isValidWorkstationName("Jonathan")).toBe(false);
    expect(isValidWorkstationName("jonathan_198")).toBe(false);
    expect(isValidWorkstationName("-jonathan")).toBe(false);
    expect(isValidWorkstationName("jonathan-")).toBe(false);
    expect(isValidWorkstationName("jonathan 198")).toBe(false);
    expect(isValidWorkstationName("a".repeat(33))).toBe(false);
  });
});

describe("workstation name suggestion normalization", () => {
  test("normalizes hostnames to the allowed format", () => {
    expect(normalizeWorkstationNameSuggestion("  My-Host_01.local  ")).toBe("my-host-01-local");
    expect(normalizeWorkstationNameSuggestion("---")).toBe("");
    expect(normalizeWorkstationNameSuggestion("X".repeat(40))).toBe("x".repeat(32));
  });
});

describe("workstation identity resolution", () => {
  test("prefers WORKSTATION_NAME", () => {
    expect(resolveWorkstationIdentity({ WORKSTATION_NAME: "jonathan", AGENT_ID: "old" })).toEqual({
      name: "jonathan",
      source: "workstation_name",
      legacyAgentId: "old",
      conflict: true,
    });
  });

  test("falls back to legacy AGENT_ID", () => {
    expect(resolveWorkstationIdentity({ AGENT_ID: "jonathan-198-dev" })).toEqual({
      name: "jonathan-198-dev",
      source: "agent_id",
      legacyAgentId: "jonathan-198-dev",
      conflict: false,
    });
  });

  test("does not fall back to a hostname", () => {
    expect(resolveWorkstationIdentity({})).toEqual({
      name: null,
      source: "none",
      legacyAgentId: null,
      conflict: false,
    });
    expect(resolveWorkstationIdentity({ WORKSTATION_NAME: "  ", AGENT_ID: "" }).name).toBeNull();
  });

  test("trims values", () => {
    expect(resolveWorkstationName({ WORKSTATION_NAME: "  jonathan  " })).toBe("jonathan");
  });

  test("flags differing legacy value without letting it override the canonical name", () => {
    const identity = resolveWorkstationIdentity({ WORKSTATION_NAME: "jonathan", AGENT_ID: "jonathan-old" });
    expect(identity.name).toBe("jonathan");
    expect(identity.conflict).toBe(true);
    expect(identity.legacyAgentId).toBe("jonathan-old");
  });
});
