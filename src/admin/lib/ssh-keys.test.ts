import { describe, expect, test } from "bun:test";
import type { ExecResult } from "./docker";
import {
  addKey,
  buildSshKeyComment,
  defaultSshKeyName,
  deleteKey,
  isValidKeyName,
  listKeys,
  suggestSshKeyName,
} from "./ssh-keys";

function fakeCommand(handler: (command: string) => Partial<ExecResult>): (command: string, timeoutMs: number) => Promise<ExecResult> {
  return async (command) => ({ stdout: "", stderr: "", exitCode: 0, ...handler(command) });
}

describe("ssh key name validation", () => {
  test("accepts safe names and rejects traversal and shell characters", () => {
    expect(isValidKeyName("id_ed25519")).toBe(true);
    expect(isValidKeyName("jonathan-github")).toBe(true);
    expect(isValidKeyName("deploy-key.1")).toBe(true);
    expect(isValidKeyName("../../tmp/evil")).toBe(false);
    expect(isValidKeyName("a;rm")).toBe(false);
    expect(isValidKeyName("a b")).toBe(false);
    expect(isValidKeyName("..")).toBe(false);
    expect(isValidKeyName("/etc/passwd")).toBe(false);
  });

  test("rejects reserved ssh metadata names and .pub names", () => {
    for (const name of ["config", "known_hosts", "known_hosts.old", "authorized_keys", "authorized_keys2", "agent.env"]) {
      expect(isValidKeyName(name)).toBe(false);
    }
    expect(isValidKeyName("deploy.pub")).toBe(false);
    expect(isValidKeyName("deploy.PUB")).toBe(false);
  });
});

describe("ssh key naming helpers", () => {
  test("suggests the workstation name first, then id_ed25519, and empty when taken", () => {
    expect(suggestSshKeyName("jonathan", [])).toBe("jonathan");
    expect(suggestSshKeyName("jonathan", ["jonathan"])).toBe("");
    expect(suggestSshKeyName(null, [])).toBe("id_ed25519");
    expect(suggestSshKeyName(null, ["id_ed25519"])).toBe("");
    expect(suggestSshKeyName("Jonathan_1", [])).toBe("id_ed25519");
    expect(suggestSshKeyName("jonathan", ["other"])).toBe("jonathan");
  });

  test("uses the workstation name as default only when it is a valid key name", () => {
    expect(defaultSshKeyName("jonathan")).toBe("jonathan");
    expect(defaultSshKeyName("jonathan-198")).toBe("jonathan-198");
    expect(defaultSshKeyName("")).toBe("id_ed25519");
    expect(defaultSshKeyName("Bad Name")).toBe("id_ed25519");
  });

  test("builds the public key comment from the workstation name and key name", () => {
    expect(buildSshKeyComment("jonathan", "jonathan")).toBe("jonathan@ai-engkit");
    expect(buildSshKeyComment("jonathan", "jonathan-github")).toBe("jonathan-github@ai-engkit");
    expect(buildSshKeyComment("jonathan", "github")).toBe("jonathan-github@ai-engkit");
    expect(buildSshKeyComment(null, "github")).toBeUndefined();
    expect(buildSshKeyComment("", "github")).toBeUndefined();
  });
});

describe("ssh key commands", () => {
  test("addKey rejects an unsafe name before running any command", async () => {
    let ran = false;
    const result = await addKey("../../tmp/evil", "ed25519", "", {}, fakeCommand(() => { ran = true; return {}; }));
    expect(result).toMatchObject({ ok: false, code: "invalid_name" });
    expect(ran).toBe(false);
  });

  test("addKey rejects reserved ssh metadata names", async () => {
    let ran = false;
    for (const name of ["config", "known_hosts", "authorized_keys", "agent.env", "deploy.pub"]) {
      const result = await addKey(name, "ed25519", "", {}, fakeCommand(() => { ran = true; return {}; }));
      expect(result).toMatchObject({ ok: false, code: "invalid_name" });
    }
    expect(ran).toBe(false);
  });

  test("addKey generates an ed25519 key and registers it with the ssh agent", async () => {
    const commands: string[] = [];
    const result = await addKey("deploy", "ed25519", "pass", {}, fakeCommand((command) => {
      commands.push(command);
      return {};
    }));
    expect(result).toEqual({ ok: true });
    expect(commands).toHaveLength(2);
    expect(commands[0]).toContain("ssh-keygen -t ed25519 -f ~/.ssh/\"deploy\"");
    expect(commands[1]).toContain("ssh-add");
  });

  test("addKey includes a -C comment when provided", async () => {
    const commands: string[] = [];
    await addKey("jonathan-github", "ed25519", "", { comment: "jonathan-github@ai-engkit" }, fakeCommand((command) => {
      commands.push(command);
      return {};
    }));
    expect(commands[0]).toContain(`-C "jonathan-github@ai-engkit"`);
  });

  test("addKey refuses to overwrite an existing key pair", async () => {
    const commands: string[] = [];
    const result = await addKey("jonathan", "ed25519", "", {}, fakeCommand((command) => {
      commands.push(command);
      if (command.includes("ssh-keygen")) {
        return { exitCode: 3, stdout: "__AI_ENGKIT_KEY_EXISTS__\n" };
      }
      return {};
    }));
    expect(result).toMatchObject({ ok: false, code: "key_exists" });
    expect(result.ok === false ? result.error : "").toContain("already exists");
    expect(commands).toHaveLength(1);
    expect(commands[0]).toContain("ssh-keygen");
  });

  test("addKey uses rsa 4096 when requested", async () => {
    const commands: string[] = [];
    await addKey("rsa-key", "rsa", "", {}, fakeCommand((command) => {
      commands.push(command);
      return {};
    }));
    expect(commands[0]).toContain("ssh-keygen -t rsa -b 4096");
  });

  test("addKey reports generation failure", async () => {
    const result = await addKey("deploy", "ed25519", "", {}, fakeCommand(() => ({ exitCode: 1, stderr: "boom" })));
    expect(result).toEqual({ ok: false, error: "boom" });
  });

  test("deleteKey removes the key pair and drops it from the agent", async () => {
    const commands: string[] = [];
    const result = await deleteKey("deploy", fakeCommand((command) => {
      commands.push(command);
      return {};
    }));
    expect(result).toEqual({ ok: true });
    expect(commands[0]).toContain("ssh-add -d");
    expect(commands[0]).toContain("rm -f");
  });

  test("deleteKey rejects reserved names", async () => {
    let ran = false;
    for (const name of ["config", "known_hosts", "authorized_keys", "agent.env"]) {
      const result = await deleteKey(name, fakeCommand(() => { ran = true; return {}; }));
      expect(result.ok).toBe(false);
    }
    expect(ran).toBe(false);
  });

  test("listKeys parses fingerprints and types", async () => {
    const result = await listKeys(fakeCommand(() => ({
      stdout: "id_ed25519\t256 SHA256:abcXYZ comment (ED25519)\ndeploy\t4096 SHA256:def comment (RSA)\n",
    })));
    expect(result).toEqual([
      { name: "id_ed25519", fingerprint: "256 SHA256:abcXYZ comment (ED25519)", type: "Ed25519" },
      { name: "deploy", fingerprint: "4096 SHA256:def comment (RSA)", type: "RSA" },
    ]);
  });
});
