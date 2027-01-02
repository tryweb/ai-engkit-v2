# Test entry points and evidence

Before using any entry point, read the current target selection, writes, cleanup,
and advertised skip conditions. Use the candidate-matched checkout. A zero exit
code with skips does not pass unexecuted checks.

| Entry point (repository root unless noted) | Use and limits |
| --- | --- |
| `test/test-v2.sh cell1`, `cell2`, `cell3` | Runtime baseline, config/permissions and diagnostics coverage. The script targets fixed `v2dev` container names and writes workspace fixtures. Run only in a dedicated test environment where those names map to disposable targets and the expected pins match the candidate. If unavailable, map named assertions to safe probes on the isolated target. Cells 4–7 are stubs, not coverage. |
| `test/test-v2-admin-integration.sh` | Checks Admin/OpenChamber readiness and authenticated metadata/catalog. On non-default stacks explicitly set `ADMIN_V2_URL` and `CHAMBER_V2_URL` with verified targets and pass `ADMIN_PASSWORD_TEST` from the target's private credential source; ambient `ADMIN_PASSWORD` is ignored. Review/redact failure bodies locally. No delegation, inference or browser coverage. |
| `e2e/README.md` and `e2e/*.spec.ts` | Reuse Admin browser specs only against a disposable target with the README's explicit inputs. Inventory current specs; add manual or automated cases for uncovered UI actions. Use a fresh browser profile, keep traces/screenshots out of the report until sanitized. The browser target and its `AI_DEV_CONTAINER` must refer to the same isolated stack. |
| `bun test --isolate src/` and Admin `bun run typecheck` in `src/admin` | Candidate-checkout regression and type coverage in the repo's isolated test environment with its dependencies. Neither demonstrates live behavior. |
| `test/test-openchamber-settings-seed.sh`, `test/test-openchamber-update-guard.sh` | Settings and update-guard fixture regressions. Use the guard harness and the current package's documented seam rather than invoking a real self-update. |
| `test/authority-guidance.test.sh`, `test/test-agent-model-policy.sh` | Guidance and model-policy harnesses. Do not treat them as proof of live tool permissions or model routing. |
| `test/test-release-gate-e2e.sh`, `test/test-upgrade-rollback-e2e.sh` | Release-gate fixtures and rollback contract against fake Docker. Supplement, not substitute for candidate deployment or a real controlled rollback. |

Do not run the legacy `test/test-leanctx-config-persistence.sh` on a shared
daemon: it writes to `ai-engkit-dev` by default and hardcodes Compose project
`dev` for restart/recreate, even when `LEANCTX_CONTAINER` is overridden.
Instead, compare the fixture config across recreation of the named isolated
candidate.

Use a temporary private artifact directory, per-run fixtures and account-scoped
credentials, with bounded probe and inference deadlines. Mark cases affected by
timeouts `FAIL` only when an assertion is demonstrably broken; otherwise mark
them `BLOCKED` and preserve the diagnostic reason. Before retrying an MCP call,
check whether its underlying process or artifact already completed; never
blindly replay a state-changing operation. Clean up only resources created for
the run and approved for removal.

## Knowledge to consult

- [V2 production three-way comparison](../../../../docs/knowledge/patterns/v2-post-upgrade-verification.md) — use for background, not authorization; this skill's audit mode prohibits its same-value write probes.
- [Subagent verification scope](../../../../docs/knowledge/troubleshooting/v2-agent-model-verification-scope.md) — readiness versus fresh inference; preserve normal routing by not overriding the model.
- [MCP session tool visibility](../../../../docs/knowledge/tooling/v2-code-mode-smoke.md) and [MCP timeout behavior](../../../../docs/knowledge/troubleshooting/mcp-tool-call-timeout-orphan-continuation.md).
- [LeanCTX explicit calls](../../../../docs/knowledge/tooling/v2-leanctx-explicit-call.md) and [routing retirement](../../../../docs/knowledge/maintenance/lean-ctx-auto-routing-retired.md).
- [OpenChamber integration](../../../../docs/knowledge/tooling/openchamber-upgrade-integration-verification.md) and [Admin false failures](../../../../docs/knowledge/troubleshooting/v2-admin-integration-false-failures.md) — use current V2 scripts and paths, not historical commands.

## Report

**Run:** UTC time, `audit`/`full`, branch/commit, upgrade path, backup ID,
expected release and actual versions/image identities for both services.

**Target and scope:** Compose project and services, isolated vs deployed, fixture
and integrations inventory, authorized live budget, intentionally disabled
features, and any excluded deployment path. Never include secrets or raw env.

| Case ID + item | Required? | Target / evidence layer | Expected | Observed / redacted artifact | Result / blocker |
| --- | --- | --- | --- | --- | --- |
| e.g. `AGT-02/<agent>` | Yes | Candidate / live delegated request | Child completes with in-chain model | Current child request reference and actual provider/model | `PASS` or documented gap |

- `PASS`: expected result observed at the required layer on the named target.
- `FAIL`: observed violation of an applicable assertion.
- `BLOCKED`: prerequisite unavailable or result inconclusive; name the unblock step.
- `NOT RUN`: applicable but not executed; give the reason and responsible next step.
- `N/A`: verified not applicable; include evidence and rationale.

**Summary:** Counts by result; verdict scoped to the tested target and mode;
regressions and residual gaps; remaining authorization or work; sanitized
artifacts and cleanup outcome. Never count historical, catalog-only, mocked,
or cross-environment evidence as passing a live case.
