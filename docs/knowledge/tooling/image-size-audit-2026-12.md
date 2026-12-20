# Image Size Audit 2026-12: @opencode Stub Regression Fixed, Admin-Option Candidates Recorded

## Context

`docs/IMAGE_OPTIMIZATION.md` (2026-06-29 RFC) measured the image at ~3.64 GB
(uncompressed) and made removing the cross-platform opencode binaries its
Phase 1 quick win (~474 MB). A December 2026 re-audit found the image had
**grown back to 4.62 GB** uncompressed / 2.01 GB compressed
(`docker save | gzip -1`), and the Phase 1 removal had silently stopped
working. This entry records the measured breakdown, the regression cause,
the fix, and the remaining slimming candidates so a future evaluation can
compare against concrete numbers.

Measured breakdown of the released `ghcr.io/tryweb/ai-engkit-v2:latest`
(v2.2.5) before the fix:

| Component | Size | Note |
|---|---|---|
| `~/.bun/install/global/node_modules/@opencode` | 1.1 GB | only `cli/bin/opencode.exe` (258 MB) runs; three sibling platform packages = 773 MB of stubs |
| `@colbymchenry/codegraph-linux-x64` | 301 MB | single-variant native binary, all used |
| `@openchamber/web` | 169 MB | `build/` (66 MB) is the runtime server (`main`/`bin` point there); `dist/` (90 MB) is the frontend |
| `/ms-playwright` | 722 MB | full chromium 426 MB + headless shell 292 MB |
| dpkg total | 888 MB | libllvm20 140 MB (Playwright/mesa chain), gcc/g++ chain ~125 MB, fonts ~90 MB, mesa 43 MB |
| Homebrew framework | 228 MB | Cellar empty; `.git` 152 MB + Library 74 MB |
| `/usr/local/bin` | lean-ctx 103 MB, glab 57 MB, gh 40 MB, docker 34 MB, marksman 22 MB | static binaries |

## Problem

Three stacked failure modes made the June removal ineffective, each verified
empirically during the fix:

1. **Scoped rename broke the glob.** The cleanup removed
   `node_modules/opencode-linux-x64-*` (pre-2.6 top-level layout). Current
   `@opencode/cli` 2.6.x ships scoped siblings
   `@opencode/cli-linux-x64-{baseline,baseline-musl,musl}`, which the glob
   does not match. No gate asserted the removal (unlike the adjacent 7zip
   `test ! -e` gate), so the regression shipped silently.
2. **Bun restores deleted global optional deps.** Every later
   `bun install -g` re-resolves the whole global tree and reinstalls the
   os/cpu-restricted optional platform packages. Deleting the stubs in the
   opencode install layer was verified in a scratch container: one later
   `bun install -g playwright@… @playwright/mcp@…` brought all three back.
3. **Layer accounting.** Image size is the sum of layer tars. Deleting files
   in a later layer only adds whiteouts; the bytes remain in the installing
   layer. A cleanup build that only deleted at the end produced a clean
   filesystem on `docker run` but an identical 4.62 GB image.

A fourth trap: `@opencode/cli-linux-x64/bin/opencode` is a **hardlink** to
the kept `cli/bin/opencode.exe` (same inode), so a path-exclusion
`find -size +100M` gate false-positives on the kept binary.

## Solution

Two deletions, one gate, matching Docker/Bun semantics:

1. **Same-layer deletion at install time** (opencode global-install layer):
   remove both layouts in the same `RUN` that installs `@opencode/cli`, so
   the stubs are never committed to that layer.
2. **Same-layer deletion + fail-loud gate at the last global install**
   (playwright layer, the final `bun install -g` in the build): remove both
   layouts again (undoing Bun's restore within that same layer), then assert
   - the three scoped paths are absent (`test ! -e`, mirroring the 7zip gate), and
   - no file over 100 MB exists under `@opencode` whose inode differs from
     the kept `cli/bin/opencode.exe` (`find … -size +100M ! -inum "$KEPT_INODE"`).
     The inode form is rename-proof and hardlink-safe.

Result: **4.62 GB → 3.81 GB** uncompressed, **2.01 GB → 1.59 GB** compressed
(`docker save | gzip -1`); `@opencode` 1.1 GB → 273 MB in the final
filesystem; `opencode --version` and `openchamber --version` verified in the
new image.

General rule for future image slimming: deleting a package only shrinks the
image if the deletion is in the same layer as its installation, and any
later `bun install -g` (build or runtime `BUN_PACKAGES`) must be assumed to
restore Bun-managed optional platform packages.

## Remaining candidates (not yet acted on; for future comparison)

The Admin option mechanism already exists: `src/admin/lib/env-schema.ts`
exposes `APT_PACKAGES` / `BREW_PACKAGES` / `BUN_PACKAGES` text fields, and
`entrypoint.d/01-install-packages.sh` installs them at container startup.
Moving a baked component behind an option means a new env key (the schema
currently has no toggle/select type) plus an entrypoint gate, and any
config that assumes the component must follow the same gate.

| Candidate | Uncompressed | Shape of the option | Main tradeoff |
|---|---|---|---|
| Playwright full stack (browsers 722 MB + deps ~280 MB: libllvm20/mesa/fonts/xvfb) | ~1.0 GB | env flag → entrypoint runs `playwright install --with-deps`; pw-mcp MCP registration follows the same flag | First-start download ~200 MB+ and apt work; network-dependent; pw-mcp is currently default-enabled in the regenerated config |
| Playwright headless shell only | 292 MB | drop the shell; `pw-mcp` already prefers full chromium, e2e supports `PLAYWRIGHT_EXECUTABLE_PATH` → full chromium | Low risk quick win; must repoint e2e defaults |
| Homebrew framework | 228 MB | lazy-install brew in entrypoint only when `BREW_PACKAGES` is non-empty (default example sets `"go"`, so most installs still trigger it) | June RFC kept it baked for first-use latency — revisit explicitly before changing |
| build-essential chain (gcc/g++/cpp/binutils/libc-dev) | ~170 MB | drop from base; document via `APT_PACKAGES` | Runtime native-module installs (`BUN_PACKAGES`) would fail without it |
| comment-checker | 52 MB | none recommended | Prior keep decision (`trial/DECISIONS.md`, `docs/TOOLING.md`, tests assert the CLI); already slimmed upstream from 256 MB |
| marksman | 22 MB | none recommended | Retained for Versions-page probe and standalone CLI despite no V2 LSP registration |

Keep baked: opencode kept binary (258 MB), codegraph (301 MB, headline MCP
feature), OpenChamber web (build+dist both live), lean-ctx/docker/gh/glab
statics, the apt base layer. Sourcemaps in `@openchamber/web` total only
5.7 MB and `/test` fixtures 28 KB — not worth touching.

## Why It Works

- Same-layer deletion is the only form Docker accounts as a saving; pairing
  it with a last-install cleanup defeats Bun's tree re-resolution.
- The inode gate detects any future large sibling binary regardless of
  upstream renaming, while ignoring hardlinks to the kept binary — the two
  properties the previous glob lacked.
- Runtime `bun install -g` (via `BUN_PACKAGES`) can still restore stubs into
  the container's writable layer; that affects container disk, not image
  size, and is acceptable.

## Side Effects / Tradeoffs

- Removing the baseline binary assumes the build-time `postinstall.mjs`
  selection (already baked into `cli/bin/opencode.exe`) is what runs on any
  host; the sibling packages are never referenced at runtime in this image.
  Hosts too old for the baked binary were already unsupported by that
  binary, independent of the stubs.
- The 100 MB gate threshold is calibrated to today's 258 MB binaries; if
  upstream legitimately ships a second large binary under `@opencode`, the
  build fails loudly and the gate must be revisited deliberately.

## Evidence

- Before: `ghcr.io/tryweb/ai-engkit-v2:latest` = 4.62 GB; compressed
  (`docker save | gzip -1`) = 2,004,803,225 bytes. `@opencode` = 1.1 GB with
  `cli-linux-x64-baseline`, `cli-linux-x64-baseline-musl`, `cli-linux-x64-musl`
  at 257–258 MB each.
- Scratch-container experiments (image `latest`, entrypoint overridden):
  removing the three stubs → `opencode --version` still `v2.6.4`;
  then `bun install -g playwright@1.66.1 @playwright/mcp@0.0.88` → all three
  stubs restored, `@opencode` back to 1.1 GB.
- Gate logic double-checked in-container: before deletion the inode gate
  finds a stub (fails); after deletion it passes; a path-exclusion variant
  false-positived on the hardlinked `cli-linux-x64/bin/opencode`.
- Build sequence: (1) gate-only fix → clean fs but still 4.62 GB (layer
  accounting trap); (2) same-layer deletion in both install layers →
  `ai-engkit-v2:p0-verify` = 3.81 GB, compressed 1,590,687,052 bytes,
  `opencode v2.6.5`, `openchamber 2.11.0`, stubs absent, pw-mcp present.

## Related Files

- `Dockerfile` — early global-install layer (same-layer stub removal) and
  playwright layer (final removal + inode gate); the 7zip gate is the style
  precedent
- `docs/IMAGE_OPTIMIZATION.md` — June 2026 RFC; its Phase 1 removal is what
  regressed and was re-fixed here
- `scripts/patch-openchamber-update-guard.py` — precedent for patching the
  managed OpenChamber package at build time
- `entrypoint.d/01-install-packages.sh` — runtime `APT/BREW/BUN_PACKAGES`
  install; the mechanism an admin option would reuse
- `src/admin/lib/env-schema.ts` — Admin env editor schema (no toggle type yet)

## Tags

- dockerfile
- image-size
- bun
- opencode
- regression
- admin-options
