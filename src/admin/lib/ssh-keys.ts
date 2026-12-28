import { execInAiDev, type ExecResult } from "./docker";
import { isValidWorkstationName } from "./workstation-name";

export type SshCommand = (command: string, timeoutMs: number) => Promise<ExecResult>;

export interface SshKey {
  name: string;
  fingerprint: string;
  type: string;
}

export interface AddKeyOptions {
  comment?: string;
}

export type SshKeyAddResult =
  | { ok: true }
  | { ok: false; error: string; code?: "invalid_name" | "key_exists" };

const RESERVED_KEY_NAMES = new Set([
  "config",
  "known_hosts",
  "known_hosts.old",
  "authorized_keys",
  "authorized_keys2",
  "agent.env",
]);

/** Allow only safe key file names: no path separators, traversal, or shell-active characters. */
export function isValidKeyName(name: string): boolean {
  if (/\.pub$/i.test(name)) return false;
  if (RESERVED_KEY_NAMES.has(name)) return false;
  return /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name);
}

/**
 * Suggest the default name for a newly generated key: the workstation name
 * first, then the OpenSSH default. Empty when the default is already taken
 * (the caller must ask for a purpose-specific name instead of overwriting).
 */
export function suggestSshKeyName(
  workstationName: string | null | undefined,
  existingNames: readonly string[],
): string {
  const taken = new Set(existingNames.map((name) => name.replace(/\.pub$/i, "")));
  const station = (workstationName ?? "").trim();
  if (station !== "" && isValidWorkstationName(station)) {
    return taken.has(station) ? "" : station;
  }
  return taken.has("id_ed25519") ? "" : "id_ed25519";
}

/** Deterministic default name used when an agent command omits `name`. */
export function defaultSshKeyName(workstationName: string | null | undefined): string {
  const station = (workstationName ?? "").trim();
  if (station !== "" && isValidWorkstationName(station)) return station;
  return "id_ed25519";
}

/**
 * Public-key comment label: `<workstation>@ai-engkit` for the primary key,
 * `<workstation>-<purpose>@ai-engkit` for additional keys.
 */
export function buildSshKeyComment(
  workstationName: string | null | undefined,
  keyName: string,
): string | undefined {
  const station = (workstationName ?? "").trim();
  if (station === "") return undefined;
  if (keyName === station) return `${station}@ai-engkit`;
  if (keyName.startsWith(`${station}-`)) return `${keyName}@ai-engkit`;
  return `${station}-${keyName}@ai-engkit`;
}

export async function listKeys(command: SshCommand = execInAiDev): Promise<SshKey[]> {
  const result = await command(
    "for f in ~/.ssh/*.pub; do [ -f \"$f\" ] && echo \"$(basename $f .pub)\t$(ssh-keygen -lf $f 2>/dev/null | head -1)\"; done",
    15_000,
  );
  const keys: SshKey[] = [];
  for (const line of result.stdout.split("\n")) {
    const parts = line.split("\t");
    if (parts.length >= 2) {
      const fingerprint = parts.slice(1).join(" ").trim();
      const type = fingerprint.includes("ED25519") ? "Ed25519" : fingerprint.includes("RSA") ? "RSA" : "unknown";
      keys.push({ name: parts[0], fingerprint, type });
    }
  }
  return keys;
}

export async function addKey(
  name: string,
  type: string,
  passphrase: string,
  options: AddKeyOptions = {},
  command: SshCommand = execInAiDev,
): Promise<SshKeyAddResult> {
  const safeName = name || "id_ed25519";
  if (!isValidKeyName(safeName)) {
    return {
      ok: false,
      error: "Invalid key name: use letters, digits, dots, underscores and dashes only (reserved SSH files are not allowed)",
      code: "invalid_name",
    };
  }

  const quotedName = JSON.stringify(safeName);
  const comment = (options.comment ?? "").trim();
  const commentFlag = comment === "" ? "" : ` -C ${JSON.stringify(comment)}`;
  // Fail closed before ssh-keygen: its interactive overwrite prompt is not a
  // safe or usable guard in non-interactive exec calls. Both files must be
  // absent; never overwrite an existing key pair.
  const existenceCheck =
    `if [ -e ~/.ssh/${quotedName} ] || [ -e ~/.ssh/${quotedName}.pub ]; then ` +
    `echo __AI_ENGKIT_KEY_EXISTS__; exit 3; fi; `;

  let cmd: string;
  if (type === "rsa") {
    cmd = `${existenceCheck}ssh-keygen -t rsa -b 4096 -f ~/.ssh/${quotedName} -N ${JSON.stringify(passphrase)} -q${commentFlag}`;
  } else {
    cmd = `${existenceCheck}ssh-keygen -t ed25519 -f ~/.ssh/${quotedName} -N ${JSON.stringify(passphrase)} -q${commentFlag}`;
  }

  const result = await command(cmd, 30_000);
  if (result.exitCode === 3 || result.stdout.includes("__AI_ENGKIT_KEY_EXISTS__")) {
    return {
      ok: false,
      error: `SSH key ${safeName} already exists; choose another name or delete it first`,
      code: "key_exists",
    };
  }
  if (result.exitCode !== 0) {
    return { ok: false, error: result.stderr || "Failed to generate key" };
  }
  // Auto-register key with SSH agent so it's immediately available
  await command(`. ~/.ssh/agent.env 2>/dev/null && ssh-add ~/.ssh/${quotedName} 2>/dev/null || true`, 5_000);
  return { ok: true };
}

export async function deleteKey(
  name: string,
  command: SshCommand = execInAiDev,
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!isValidKeyName(name)) {
    return {
      ok: false,
      error: "Invalid key name: use letters, digits, dots, underscores and dashes only (reserved SSH files are not allowed)",
    };
  }
  const result = await command(
    `ssh-add -d ~/.ssh/${JSON.stringify(name)} 2>/dev/null; rm -f ~/.ssh/${JSON.stringify(name)} ~/.ssh/${JSON.stringify(name)}.pub; echo ok`,
    15_000,
  );
  if (result.exitCode !== 0) {
    return { ok: false, error: result.stderr || "Failed to delete key" };
  }
  return { ok: true };
}

export async function getPublicKey(name: string, command: SshCommand = execInAiDev): Promise<string> {
  if (!isValidKeyName(name)) return "";
  const result = await command(`cat ~/.ssh/${JSON.stringify(name)}.pub 2>/dev/null || true`, 10_000);
  return result.stdout;
}
