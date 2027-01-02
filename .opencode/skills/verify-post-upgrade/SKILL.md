---
name: verify-post-upgrade
description: Verify AI-EngKit V2 after an upgrade, including subagent model routing, MCP, lean-ctx, OpenChamber, and Admin UI. Use for post-upgrade audits and full regression verification on an isolated candidate.
---

# Verify an AI-EngKit V2 Upgrade

Use after `check-updates` or `evaluate-core-upgrade`, or to audit an already
upgraded installation. This skill does not change pins, deploy, remediate, or release.

## Select the mode

- **`audit` (default):** Inspect an explicitly identified deployment. Allow
  read-only probes, authenticated browser checks, and disposable login/logout
  sessions. Do not write config (even with the same value), trigger inference,
  change credentials, sync projects, create workspace sessions, or restart.
- **`full`:** Requires explicit authorization and an isolated candidate on the
  same image digest as the release under review. Before running, show the
  target, fixtures, required gates, side effects, and cleanup plan. Live model
  and external integrations additionally require approval of the account or
  credential source, permitted operations, and request/timeout budget. Do not
  exercise writes or lifecycle actions on production or the current session stack.

## Run

1. **Identify the target.** Record expected version, commit or release, image
   digest, upgrade path, pre-upgrade backup, and upgrade time. Resolve both
   Compose services by labels and verify container identities, mounts, and
   endpoints before probes. Under Docker-out-of-Docker (DooD), use proven
   published/bridge connectivity or execute inside the target container.
   If the target is ambiguous, stop rather than fall back to a default.
2. **Inventory coverage.** Read [the matrix](references/matrix.md) and
   [runbook](references/runbook.md). Build a ledger from the target's effective
   agents, MCP servers, enabled integrations, Admin routes and UI controls,
   available OpenChamber surfaces, and release changes. Expand cases per
   feature/agent/server as specified. Record why anything is not applicable;
   static, fixture and live evidence are not interchangeable.
3. **Start with reads, then run isolated checks.** In `full`, test the applicable
   deployment path, including upgrade of seeded prior-version state (not just
   a fresh boot). Verify isolated project/container names, ports, networks,
   workspace, config, volumes and backups before any write; never mount a
   production volume. Use sanitized fixtures. Run independent read probes
   in parallel when useful; serialize shared state and lifecycle tests. Check
   timed-out operations for completion or surviving processes before any retry.
4. **Record observed results.** Use the [report template](references/runbook.md#report).
   Keep only redacted evidence; never print credentials, cookie jars, raw env,
   auth stores, or unreviewed traces. Compare secrets locally and record only a
   match/mismatch. Use native command, browser, or target API evidence for
   correctness claims; do not treat lean-ctx summaries or agent text as proof.
5. **Give a bounded verdict.** Any required `FAIL` means regression observed;
   any required `BLOCKED` or `NOT RUN` means incomplete. All applicable
   required cases must pass for **full verification passed**. `audit` can only
   pass audit scope; candidate evidence never proves production behavior.
   Report artifact locations, cleanup, residual risk, and the next needed action.
