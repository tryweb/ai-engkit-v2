# lean-ctx Auto-Routing Retired (2026-12 Decision)

## Context

- Since the task-7 G0 verdict (2026-08-25, `disable-routing`), the V2 line has
  kept automatic Read/Search/Shell routing fail-closed: no runtime toggle, and
  re-enable was gated on a new isolated passing G0–G4 evaluation plus an
  explicit repository guidance decision. See
  `docs/knowledge/maintenance/lean-ctx-reliability-evaluation.md`.
- The 2026-12-04 re-evaluation (`lean-ctx-reliability-reevaluation-2026-12.md`)
  ran the real 40-record campaign: **0 incidents**, but the verdict stayed
  `disable-routing` for exactly one reason — `metricsComplete=false`
  (`live.ts runProfile` hardcodes `tokenMetrics: null`, no trusted verifier),
  so the ≥20% savings bar was UNEVALUABLE, not failed.
- The same re-evaluation recorded the structural blocker: even a future
  `retain` verdict changes nothing automatically, because OpenCode V2 has no
  auto-routing mechanism — lean-ctx hooks cover Claude/Cursor/Copilot/Codex/
  Vibe, not OpenCode, and `shadow_mode` reports `not active` on V2.

## Problem

The G0–G4 evaluation line has become a dead end for the routing decision:

1. Fixing the token-metrics verifier (real design work: daemon stats-delta per
   capture + independent verifier) would only make the savings bar evaluable.
   It would not create a routing path: V2 has no lean-ctx hooks to intercept
   native `read`/`grep`/`glob`/`bash`, so "routing" would still require
   building and maintaining a V2 interception mechanism (plugin/tool hooks or
   permission steering) in this repo.
2. The failure class the gates exist to catch is real and was observed live:
   `lean-ctx -c` surfaces a failing command's stderr on stdout while direct
   execution keeps it on stderr (equal exit codes). Routing buys convenience
   at the cost of exactly this divergence risk.
3. The marginal value has shrunk since the gate was designed: CodeGraph is
   the first authority for symbols/edges/flow, native tools stay authoritative
   for correctness claims, and OpenCode 2.6 truncates long tool output
   head+tail by default. V1's 109k-call lean-ctx volume came from prompt
   steering + direct MCP tools — both achievable without routing
   (see `docs/knowledge/tooling/v2-leanctx-prompt-steering-limits.md`).

Continuing to maintain the gate harness (5 of its 6 known defects are in the
stock script itself) therefore spends effort proving a precondition for a
mechanism nobody will build.

## Solution

- **Retire automatic routing permanently on the V2 line.** Native
  `read`/`search`/`shell` calls are never redirected, denied, or gated by
  lean-ctx steering. This is a repository guidance decision, not a failed
  evaluation: the 2026-12 campaign's 0-incident result stands as evidence,
  and the retirement is based on the missing V2 hook surface plus the
  risk/benefit shape above.
- **Stop maintaining the G0–G4 harness as a routing gate.** The script and
  fixtures stay in-tree as historical evidence; do not invest in fixing
  `live.ts` token metrics or the stock-script defects for routing purposes.
- **Keep lean-ctx as explicit-call tooling** under the existing explicit-call
  policy (`docs/knowledge/tooling/v2-leanctx-explicit-call.md`): steered
  exploration (`ctx_read`/`ctx_search`/`ctx_compose`/`ctx_shell` per-agent),
  session memory and knowledge tools, with native tools authoritative for
  diagnostics, tests, git, and writes.
- **Revisit only on upstream change**: if OpenCode ships a lean-ctx-supported
  hook surface for native-tool interception, routing becomes a new decision
  (new evaluation + guidance update), never an automatic toggle flip.

### What lean-ctx still earns its place with (explicit-call value review)

- `ctx_compose` task-ranked context packages and semantic/symbol search —
  complements CodeGraph (which remains the symbols/edges authority) rather
  than duplicating it.
- `ctx_shell` output compression patterns and the `lite` compression level
  for steered exploration calls, with secret-detection redaction pinned on.
- `ctx_session` / `ctx_knowledge` continuity across sessions (not in the
  default MCP profile on every agent; reachable via `ctx_call` on
  full-access agents).

Explicit steering adoption stays partial by design for correctness-flavoured
work; that is accepted, not a routing gap to close.

## Why It Works

- It removes a permanently-blocked decision path instead of letting
  "fail-closed pending re-evaluation" fossilize into accidental permanence.
  The evidence that motivated caution (stderr merging, unevaluable savings)
  is preserved and still governs any future upstream-triggered revisit.
- Explicit-call lean-ctx keeps the measured benefits (exploration steering
  achieved real `ctx_*` volume in V1 and partial adoption in V2) without
  putting a lossy transformation in the correctness path.

## Side Effects / Tradeoffs

- `test/leanctx-reliability-gate.sh` and `test/lib/leanctx-eval/` are no
  longer a release gate for routing; they remain runnable historical tooling
  with known defects (documented in the re-evaluation). Do not cite a future
  local harness pass as routing permission.
- `.opencode/AGENTS.md.default` authority lines were updated to the retired
  wording (guarded by `test/authority-guidance.test.sh`); running installs
  pick it up on image rebuild + recreate via the normal template sync.
- If upstream OpenCode gains lean-ctx hook support, this decision must be
  superseded explicitly — the retirement does not auto-expire.

## Evidence

- `docs/knowledge/maintenance/lean-ctx-reliability-reevaluation-2026-12.md`
  (40 records, 0 incidents, `metricsComplete=false`; stock-script defects
  1–6; "even a future `retain` changes nothing automatically").
- `docs/knowledge/maintenance/lean-ctx-reliability-evaluation.md` (2026-08-25
  G0 `disable-routing` origin).
- `docs/knowledge/tooling/v2-leanctx-prompt-steering-limits.md` (V1 109,246
  calls via steering/direct tools; V2 partial adoption; `shadow_mode` state).
- Upstream lean-ctx OpenCode guide: OpenCode has no lean-ctx hooks, native
  tools are not intercepted; `hook_mode = "replace"` only sets native tools
  to `ask` (and is a no-op under headless `--auto`).
  https://github.com/yvgude/lean-ctx/blob/main/docs/guides/opencode.md
- OpenCode 2.6.4 changelog: long tool outputs truncate from the middle
  (head+tail kept) by default across tools and Code Mode.
  https://opencode.ai/changelog

## Related Files

- `.opencode/AGENTS.md.default` (Tool Authority routing lines)
- `test/authority-guidance.test.sh`
- `docs/knowledge/tooling/v2-leanctx-explicit-call.md`
- `docs/knowledge/tooling/v2-leanctx-prompt-steering-limits.md`
- `docker/lean-ctx/config.default.toml` (`shadow_mode = false` baseline)

## Tags

- lean-ctx
- routing
- disable-routing
- decision
- maintenance
