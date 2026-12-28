import { describe, expect, test } from "bun:test";
import { createSshKeyRoutes, type SshKeysRouteDeps } from "./ssh-keys";
import type { AddKeyOptions, SshKey, SshKeyAddResult } from "../lib/ssh-keys";

interface RecordedAdd {
  name: string;
  type: string;
  passphrase: string;
  options?: AddKeyOptions;
}

function createDeps(
  existing: SshKey[] = [],
  options: {
    env?: Record<string, string>;
    addResult?: SshKeyAddResult;
  } = {},
): { deps: SshKeysRouteDeps; adds: RecordedAdd[] } {
  const adds: RecordedAdd[] = [];
  const deps: SshKeysRouteDeps = {
    listKeys: async () => existing,
    addKey: async (name, type, passphrase, addOptions) => {
      adds.push({ name, type, passphrase, options: addOptions });
      return options.addResult ?? { ok: true };
    },
    deleteKey: async () => ({ ok: true }),
    getPublicKey: async () => "",
    readEnv: () => options.env ?? {},
  };
  return { deps, adds };
}

describe("ssh key routes", () => {
  test("POST uses the workstation name as the default key name and comment", async () => {
    const { deps, adds } = createDeps([], { env: { WORKSTATION_NAME: "jonathan" } });
    const app = createSshKeyRouteApp(deps);
    const res = await app.request("http://localhost/api/ssh/keys", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "ed25519" }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, name: "jonathan", comment: "jonathan@ai-engkit" });
    expect(adds).toEqual([{
      name: "jonathan",
      type: "ed25519",
      passphrase: "",
      options: { comment: "jonathan@ai-engkit" },
    }]);
  });

  test("POST builds a purpose comment for an additional key", async () => {
    const { deps, adds } = createDeps([{ name: "jonathan", fingerprint: "SHA256:x", type: "Ed25519" }], {
      env: { WORKSTATION_NAME: "jonathan" },
    });
    const app = createSshKeyRouteApp(deps);
    const res = await app.request("http://localhost/api/ssh/keys", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "github", type: "ed25519" }),
    });
    expect(res.status).toBe(200);
    expect(adds[0]?.options).toEqual({ comment: "jonathan-github@ai-engkit" });
  });

  test("POST requires an explicit name when the default workstation key already exists", async () => {
    const { deps, adds } = createDeps([{ name: "jonathan", fingerprint: "SHA256:x", type: "Ed25519" }], {
      env: { WORKSTATION_NAME: "jonathan" },
    });
    const app = createSshKeyRouteApp(deps);
    const res = await app.request("http://localhost/api/ssh/keys", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "ed25519" }),
    });
    expect(res.status).toBe(400);
    expect(adds).toEqual([]);
  });

  test("POST maps a key_exists result to 409 without overwriting", async () => {
    const { deps } = createDeps([], {
      env: { WORKSTATION_NAME: "jonathan" },
      addResult: { ok: false, error: "SSH key jonathan already exists; choose another name or delete it first", code: "key_exists" },
    });
    const app = createSshKeyRouteApp(deps);
    const res = await app.request("http://localhost/api/ssh/keys", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "jonathan" }),
    });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toContain("already exists");
  });

  test("POST maps an invalid name result to 400", async () => {
    const { deps } = createDeps([], {
      addResult: { ok: false, error: "Invalid key name", code: "invalid_name" },
    });
    const app = createSshKeyRouteApp(deps);
    const res = await app.request("http://localhost/api/ssh/keys", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "config" }),
    });
    expect(res.status).toBe(400);
  });

  test("GET /ssh-keys pre-fills the workstation name when it is available", async () => {
    const { deps } = createDeps([{ name: "id_rsa", fingerprint: "3072 SHA256:x devuser@host (RSA)", type: "RSA" }], {
      env: { WORKSTATION_NAME: "jonathan" },
    });
    const app = createSshKeyRouteApp(deps);
    const res = await app.request("http://localhost/ssh-keys");
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('id="key-name" value="jonathan"');
    expect(html).toContain("jonathan@ai-engkit");
  });

  test("GET /ssh-keys leaves the default blank when the workstation key already exists", async () => {
    const { deps } = createDeps([{ name: "jonathan", fingerprint: "256 SHA256:x jonathan@ai-engkit (ED25519)", type: "Ed25519" }], {
      env: { WORKSTATION_NAME: "jonathan" },
    });
    const app = createSshKeyRouteApp(deps);
    const res = await app.request("http://localhost/ssh-keys");
    const html = await res.text();
    expect(html).toContain('id="key-name" value=""');
    expect(html).toContain('placeholder="jonathan-purpose"');
  });
});

function createSshKeyRouteApp(deps: SshKeysRouteDeps) {
  return createSshKeyRoutes(deps);
}
