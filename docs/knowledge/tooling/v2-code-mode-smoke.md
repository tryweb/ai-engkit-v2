# V2 Code Mode: Verify the Session Tool Surface

## Context

AI-EngKit V2 leaves Code Mode at its default for Context7, Playwright,
CodeGraph, and Google Docs. The generated MCP config keeps
`lean-ctx` on `codemode: false` for direct tool visibility. Neither choice
changes lean-ctx's explicit-call policy or enables automatic routing.

## Problem

`mcp list` confirms a connection, not discovery or a successful call in a
session. Raw `tools/list` schema size is not provider input-token usage.

## Solution

Check the tool catalog and a real call in each session type. Use the exact
advertised signature, looking up missing signatures with `search` in Code Mode.
Keep permissions and runtime settings unchanged for guidance-only comparisons.

## Why It Works

Catalog lookup verifies discovery; fixture output verifies execution rather
than trusting a successful process exit or a model's final answer.

## Side Effects / Tradeoffs

Batch short, deterministic operations; leave a model step when results require
judgment. A convenience hint adds prompt text and may not help if the model
already batches the calls.

## Evidence

- On OpenCode 2.6.7, the OpenChamber session resolved and queried Context7;
  the resolver returned a text list of candidates, not a structured ID.
  Playwright catalog lookup, navigation, and snapshot were verified with a
  synthetic `data:` page. In the managed backend trials, both variants captured
  the heading. Initial standalone trials encountered a shared browser-profile
  lock, so they are not a valid browser performance comparison.
- A separate standalone Playwright smoke passed with
  `PLAYWRIGHT_MCP_ISOLATED=true` set for that process only. Its first script
  incorrectly prepended `tools.` to an already qualified path; the corrected
  `execute` navigated and returned an accessibility snapshot with the heading.
- Context7-only guidance A/B: four fresh archived runs using
  `openai/gpt-6.2-sol` and the `sisyphus` agent. Both arms asked the same two
  questions for a known official library ID using separate tool queries.
  B added a hint to combine the independent queries in one `execute`.
  The managed arm used the OpenChamber-managed server via CLI, not the browser
  UI. All four verified both answers and batched both queries in one `execute`.
- Each run had four `step_finish` events. For A → B, CLI-reported `tokens.input`
  was 17,066 → 15,381 standalone and 24,169 → 21,032 managed; `cache.read` was
  41,689 → 41,779 and 58,928 → 59,026 respectively. Wall time was
  11.0 → 15.5 s and 10.3 → 12.5 s. One sample per arm does not establish token
  savings or a latency effect; the baseline already batched the calls.
- OpenCode 2.7.0 upgrade (2026-12-30): the standalone `webfetch` tool was
  removed; web fetch is `fetch()` inside Code Mode, still gated by the
  `webfetch` permission. `.opencode/agents/librarian.md` now names that form for
  a specific URL instead of the removed tool.

## Related Files

- [Librarian agent](../../../.opencode/agents/librarian.md)
- [Playwright MCP pattern](../patterns/playwright-mcp-bundled-browser.md)
- [Generated MCP configuration](../../../entrypoint.d/02-init-config.sh)

## Tags

`opencode-v2`, `code-mode`, `mcp`, `verification`
