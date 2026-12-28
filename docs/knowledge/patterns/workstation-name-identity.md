# Workstation Name Identity and SSH Key Naming

## Context

A workstation's identity is consumed by several systems at once: the Center
`agent_id` handshake, SSH public-key comment labels, external ai-nfs permission
mappings, and schedule-slot differentiation. The previous `AGENT_ID` fallback
used the container hostname (the Docker container ID), which changed on every
container recreate and left stale disconnected agents on the Center. SSH key
creation also defaulted every new key to `~/.ssh/id_ed25519` without an
existence check or comment.

## Problem

- A container hostname is ephemeral infrastructure metadata and must not be a
  workstation identity.
- Human-readable names are still the right choice: opaque generated IDs make
  Center lists, ai-nfs permission tables, and schedule mappings hard to manage.
- Reusing the default key name risks overwriting an existing key; `ssh-keygen`
  only offers an interactive overwrite prompt and exits 1 without a TTY.
- Existing SSH keys (for example an `id_rsa` bound to an ai-nfs proxy account's
  `authorized_keys` by fingerprint) must not be renamed or regenerated.

## Solution

- `WORKSTATION_NAME` is the single human-readable identity, stored in the host
  `.env` (bind-mounted as `/opt/ai-engkit/.env` and injected into ai-dev).
  Format: `^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$` (1–32 characters).
- Resolution precedence is `WORKSTATION_NAME` → legacy `AGENT_ID` → unset. The
  container hostname is never a fallback. Enabling `CENTER_URL` without a
  workstation name is rejected by the Admin API; the agent refuses to connect
  with a clear error.
- Legacy values migrate to `WORKSTATION_NAME` when the Center settings form is
  saved. The installer prompts once (`install-v2.sh`, suggesting a normalized
  legacy/host name) and persists the value; upgrades do not rename existing
  workstations.
- SSH keys: newly generated keys default to `WORKSTATION_NAME` (fallback
  `id_ed25519`), additional keys use a user-chosen purpose name, and the comment
  is `<name>@ai-engkit` (for example `jonathan@ai-engkit` or
  `jonathan-github@ai-engkit`). Creation checks both `<name>` and `<name>.pub`
  before running `ssh-keygen` and rejects duplicates with a `key_exists` error.
  Reserved SSH metadata names and `.pub` suffixes are rejected for create and
  delete.
- ai-nfs authorization remains bound to the public-key fingerprint in
  `authorized_keys`; the workstation name is only a label/mapping key there.
- Existing keys, including an NFS `id_rsa`, are left untouched.

## Why It Works

Persisting one name in the host `.env` survives container recreate and upgrade
while staying human-readable for every consumer. Pre-checking key files turns a
potential overwrite into an explicit 409/ack failure, and rejecting reserved
names prevents key management from touching `~/.ssh/config`, `known_hosts`, or
`agent.env`.

## Side Effects / Tradeoffs

- Workstation names are effectively immutable once used by Center, ai-nfs, and
  schedule mappings; a rename is a coordinated migration.
- `AGENT_ID` remains as a read-compatible alias until the form is saved and the
  value is migrated.
- The workstation name is not coupled to Git `user.name`/`user.email`.

## Evidence

- `src/admin/lib/workstation-name.test.ts` — format, normalization, precedence,
  and legacy alias tests.
- `src/admin/lib/ssh-keys.test.ts` — reserved names, comment builder, duplicate
  refusal (`key_exists`), and agent registration tests.
- `src/admin/routes/agent.test.ts` — validation, migration, missing-name
  rejection when Center is enabled, and UI rendering.
- `src/admin/routes/ssh-keys.test.ts` — default key name/comment and 409 mapping.
- `src/admin/agent/client.test.ts`, `commands.test.ts`, `integration.test.ts` —
  hello identity, legacy alias, no-hostname fallback, and `ssh.key.add` defaults.
- `bash test/test-password-and-health-gates.sh` — installer prompt precedence,
  normalization, existing value retention, and invalid-name rejection.
- `bun run --cwd src/admin typecheck` and `bun test --isolate` (1621 tests) pass.

## Related Files

- `src/admin/lib/workstation-name.ts`
- `src/admin/lib/ssh-keys.ts`
- `src/admin/agent/auth.ts`, `src/admin/agent/client.ts`, `src/admin/agent/commands.ts`
- `src/admin/routes/agent.ts`, `src/admin/routes/ssh-keys.ts`
- `src/admin/views/agent.tsx`, `src/admin/views/ssh-keys.tsx`
- `install-v2.sh`, `.env.example`
- `openspec/specs/center-protocol/spec.md`, `openspec/specs/agent-command/spec.md`

## Tags

`workstation` `identity` `agent_id` `ssh-keys` `naming` `installer` `security`
