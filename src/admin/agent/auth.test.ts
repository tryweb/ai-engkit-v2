import { describe, expect, it } from "bun:test";
import { redactTokenForLogging, resolveAgentId, resolveRegistrationToken } from "./auth";

describe("agent authentication", () => {
  it("prefers the URL registration token over the environment", () => {
    const token = resolveRegistrationToken("wss://center.example.com/ws?token=url-token", {
      CENTER_TOKEN: "environment-token",
    });

    expect(token).toBe("url-token");
  });

  it("falls back to the environment registration token", () => {
    const token = resolveRegistrationToken("wss://center.example.com/ws", {
      CENTER_TOKEN: "environment-token",
    });

    expect(token).toBe("environment-token");
  });

  it("returns null when no registration token is available", () => {
    expect(resolveRegistrationToken("not a url", {})).toBeNull();
  });

  it("uses WORKSTATION_NAME as the agent id", () => {
    expect(resolveAgentId({ WORKSTATION_NAME: "jonathan" })).toBe("jonathan");
  });

  it("accepts legacy AGENT_ID when WORKSTATION_NAME is absent", () => {
    expect(resolveAgentId({ AGENT_ID: "agent-12" })).toBe("agent-12");
  });

  it("prefers WORKSTATION_NAME over legacy AGENT_ID", () => {
    expect(resolveAgentId({ WORKSTATION_NAME: "jonathan", AGENT_ID: "agent-12" })).toBe("jonathan");
  });

  it("does not fall back to the hostname for an absent or empty identity", () => {
    expect(resolveAgentId({})).toBeNull();
    expect(resolveAgentId({ AGENT_ID: "", WORKSTATION_NAME: "" })).toBeNull();
  });

  it("redacts registration tokens for logging", () => {
    expect(redactTokenForLogging(null)).toBe("(none)");
    expect(redactTokenForLogging("secret-token")).toBe("sec…");
    expect(redactTokenForLogging("ab")).toBe("ab…");
  });
});
