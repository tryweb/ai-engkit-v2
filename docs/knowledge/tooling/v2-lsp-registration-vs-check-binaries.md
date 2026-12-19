# V2 has no LSP runtime — but check-tool binaries like `pyright-langserver` exist

## Context

`~/.config/opencode/AGENTS.md` (generated from `.opencode/AGENTS.md.default`)
carries the V2 Diagnostics Policy that tells agents how to verify code without a
language server. The V2 line ships diagnostics *packages* (`BUN_PACKAGES`) that
provide executables whose names look like language servers. Anyone reading the
policy or inspecting `~/.bun/bin` can reach the wrong conclusion about what is
registered and what runs.

## Problem

The old policy bullet read:

> V2 environments run no LSP runtime (`opencode.json:lsp` is marksman-only).
> `gopls`, `typescript-language-server`, `pyright-langserver` etc. **do not
> exist there** and MUST NOT be installed …

The "no LSP runtime" half is correct, but "`pyright-langserver` … does not
exist" is **false**: `pyright-langserver` and `tsserver` are present in
`~/.bun/bin`. The doc conflated two different things — "is a registered/
running LSP server" vs "binary exists on PATH" — so a correct environment read
looked like a contradiction, and a session could wrongly conclude an LSP was
available.

## Solution

Split the two claims in the policy (applied to both the repo template and the
live user file):

- Upstream V2 starts no language server, and AI-EngKit no longer generates an
  `lsp` block at all (Admin LSP management removed 2026-12-19 — see Update below).
- The binaries `pyright`/`pyright-langserver`, `tsc`/`tsserver`, `biome` **do**
  exist (from `BUN_PACKAGES`) but are check-command tools, not registered LSPs.
- Everything else (`gopls`, `rust-analyzer`, `clangd`,
  `typescript-language-server`, `yaml-language-server`,
  `vscode-json-language-server`, `bash-language-server`, `pylsp`, …) is absent
  and MUST NOT be installed.

Rule of thumb: **existence on PATH ≠ a working LSP.** Judge LSP availability by
`jq '.lsp' ~/.config/opencode/opencode.json`, not by `command -v`.

## Why It Works

Registration and installation are independent axes:

- `entrypoint.d/02-init-config.sh` now emits a plugin-free `opencode.json`
  with **no `lsp` key**. The `marksman` binary is still installed by the
  `Dockerfile` (Versions-page probe + standalone CLI) but is registered nowhere.
- `BUN_PACKAGES` (`.env.example`: `pyright @biomejs/biome typescript@5.8.3`)
  installs `~/.bun/bin` executables used by the per-language check commands
  (`pyright`, `bunx tsc --noEmit`, `biome check`). `pyright` and `typescript`
  happen to ship `*-langserver`/`tsserver` entry points, but nothing registers
  them as LSPs.
- The former LSP catalog (`entrypoint.d/02-init-config.sh` LSP_CATALOG_JSON +
  `src/admin/lib/lsp-catalog.ts`, kept in sync by a dedicated test) was deleted
  with the Admin LSP page on 2026-12-19. Servers such as
  `typescript-language-server` and `yaml-language-server` were never installed
  by default and are no longer installable from the Admin either.

## Side Effects / Tradeoffs

- The Admin LSP catalog/reconciler that could once point at
  `pyright-langserver` was removed; the binary stays unregistered, so agent
  guidance must not treat it as usable.
- Existing installs: a stale `lsp-managed.env` in the opencode-config volume
  is no longer read by either entrypoint script, and pre-existing project
  `.opencode/lsp.json` files are no longer seeded/merged (inert on V2 anyway).
  `BUN_PACKAGES` is unaffected — `.env`/compose remains the source.
- The template edit only reaches a running install after image rebuild +
  container recreate (or a manual edit of `~/.config/opencode/AGENTS.md`); see
  `agents-md-default-sentinel-deadlock.md` for the propagation path.

## Evidence

- `jq '.lsp // null' ~/.config/opencode/opencode.json` → `null` (key absent)
  since the 2026-12-19 removal; before that it held only `marksman`.
- `test/test-v2.sh` cell2 asserts `.lsp // null == null` and comments that
  upstream V2 accepts `lsp` but runs none (updated from the previous
  `["marksman"]` assertion in the same removal).
- `command -v`: `pyright-langserver`, `tsserver`, `pyright`, `tsc`, `biome`,
  `marksman` present; `gopls`, `rust-analyzer`, `clangd`, `typescript-language-server`,
  `yaml-language-server`, `vscode-json-language-server`, `bash-language-server`,
  `pylsp` absent (2026-10-15 inspection of the ai-engkit v2 container).
- `ls -l ~/.bun/bin` confirms `pyright-langserver -> ../install/global/node_modules/pyright/langserver.index.js`
  and `tsserver -> ../install/global/node_modules/typescript/bin/tsserver`.
- `test/authority-guidance.test.sh` does not assert the Diagnostics Policy text
  (only the `@ai-engkit` authority block), so the wording fix is safe.

## Related Files

- `.opencode/AGENTS.md.default` (template, V2 Diagnostics Policy)
- `~/.config/opencode/AGENTS.md` (live injected file)
- `entrypoint.d/02-init-config.sh` (emits no `lsp` block; project `lsp.json`
  seeding removed)
- `Dockerfile` (marksman binary retained; `lsp.json.default` and the baked
  `lsp` block removed)
- `.env.example` (`BUN_PACKAGES` — check tools, unchanged)
- `test/test-v2.sh` (cell2 no-`lsp`-block assertion)
- `docs/knowledge/tooling/opencode-v2-migration-watch.md` (V2 accepts `lsp`, runs none)

## Update 2026-12-19 — Admin LSP management removed

Decision: on the V2 native-only line the Admin LSP page was dead weight — its
write paths already returned 409 and every control was disabled, yet it still
rendered the V1 catalog, probed npm versions, and showed "Built-in / In sync"
for binaries that are only `BUN_PACKAGES` check tools. Removed end to end:
`/lsp` page + `/api/lsp*` routes, `lsp-catalog`/`lsp-config`/`lsp-reconciler`
(+ `npm-versions`, whose only consumer was the LSP route), Dashboard LSP pill
and probe, nav item, entrypoint `lsp` block generation and project `lsp.json`
seeding, `lsp-managed.env` reads in both entrypoint scripts, `Dockerfile`
`lsp.json.default`, and their tests/e2e. `BUN_PACKAGES`
(`pyright @biomejs/biome typescript@5.8.3`) and the `marksman` binary are
intentionally kept. If upstream V2 ever runs language servers again, restore
from git history rather than re-deriving the catalog.

## Tags

- lsp
- v2
- diagnostics
- agents-md
- pyright
- environment
