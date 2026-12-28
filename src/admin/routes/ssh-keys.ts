import { Hono } from "hono";
import { readEnvFile } from "../lib/env";
import { isValidWorkstationName, resolveWorkstationName } from "../lib/workstation-name";
import {
  addKey,
  buildSshKeyComment,
  deleteKey,
  getPublicKey,
  listKeys,
  suggestSshKeyName,
  type AddKeyOptions,
  type SshKey,
  type SshKeyAddResult,
} from "../lib/ssh-keys";
import { SshKeysPage } from "../views/ssh-keys";

export interface SshKeysRouteDeps {
  listKeys: () => Promise<SshKey[]>;
  addKey: (name: string, type: string, passphrase: string, options?: AddKeyOptions) => Promise<SshKeyAddResult>;
  deleteKey: (name: string) => Promise<{ ok: true } | { ok: false; error: string }>;
  getPublicKey: (name: string) => Promise<string>;
  readEnv: () => Record<string, string>;
}

const DEFAULT_DEPS: SshKeysRouteDeps = { listKeys, addKey, deleteKey, getPublicKey, readEnv: readEnvFile };

export function createSshKeyRoutes(deps: SshKeysRouteDeps = DEFAULT_DEPS): Hono {
  const sshKeys = new Hono();

  sshKeys.get("/api/ssh/keys", async (c) => {
    const keys = await deps.listKeys();
    return c.json(keys);
  });

  sshKeys.post("/api/ssh/keys", async (c) => {
    const raw: unknown = await c.req.json().catch(() => null);
    const body = typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
    const type = typeof body["type"] === "string" && body["type"] !== "" ? body["type"] : "ed25519";
    const passphrase = typeof body["passphrase"] === "string" ? body["passphrase"] : "";
    const workstationName = resolveWorkstationName(deps.readEnv());
    let name = typeof body["name"] === "string" ? body["name"].trim() : "";
    if (name === "") {
      const existing = await deps.listKeys();
      name = suggestSshKeyName(workstationName, existing.map((key) => key.name));
      if (name === "") {
        return c.json(
          { error: "Key name is required because the default name is already in use; choose a purpose name such as <workstation>-purpose" },
          400,
        );
      }
    }

    const comment = buildSshKeyComment(workstationName, name);
    const result = await deps.addKey(name, type, passphrase, { comment });
    if ("error" in result) {
      const status = result.code === "key_exists"
        ? 409
        : result.code === "invalid_name" || result.error.startsWith("Invalid key name")
          ? 400
          : 500;
      return c.json({ error: result.error }, status);
    }
    return c.json({ ok: true, name, comment: comment ?? "" });
  });

  sshKeys.delete("/api/ssh/keys/:name", async (c) => {
    const name = c.req.param("name");
    const result = await deps.deleteKey(name);
    if ("error" in result) {
      const status = result.error.startsWith("Invalid key name") ? 400 : 500;
      return c.json({ error: result.error }, status);
    }
    return c.json({ ok: true });
  });

  sshKeys.get("/api/ssh/keys/:name/pub", async (c) => {
    const name = c.req.param("name");
    const pub = await deps.getPublicKey(name);
    if (!pub) {
      return c.json({ error: "Key not found" }, 404);
    }
    return c.text(pub);
  });

  sshKeys.get("/ssh-keys", async (c) => {
    const keys = await deps.listKeys();
    const workstationName = resolveWorkstationName(deps.readEnv());
    const suggestedName = suggestSshKeyName(workstationName, keys.map((key) => key.name));
    const placeholder = workstationName !== null && isValidWorkstationName(workstationName)
      ? `${workstationName}-purpose`
      : "id_ed25519";
    return c.html(SshKeysPage(keys, { workstationName, suggestedName, keyNamePlaceholder: placeholder }));
  });

  return sshKeys;
}

const sshKeys = createSshKeyRoutes();

export default sshKeys;
