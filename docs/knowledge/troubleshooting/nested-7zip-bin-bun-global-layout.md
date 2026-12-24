# Nested 7zip-bin Layout Broke Exact-Path Cleanup (OpenChamber 2.12.0)

## Context

`Dockerfile` removes OpenChamber's `7zip-bin` package from the Linux image
because it ships Windows PE 7-Zip binaries that Grype scans. CI `scan-v2`
compares the candidate image against the published baseline with
`.github/scripts/grype-release-check.sh` and fails on any new Critical/High
finding. This surfaced during the OpenChamber 2.11.2 → 2.12.0 bump
(`d19fbe1`, 2026-12-24).

## Problem

- In OpenChamber 2.12.0, Bun installed `7zip-bin` nested under the package
  instead of hoisting it to the global root:
  `/home/devuser/.bun/install/global/node_modules/@openchamber/web/node_modules/7zip-bin`.
- The old cleanup only removed the hoisted path
  `~/.bun/install/global/node_modules/7zip-bin/win`, and its matching
  `test ! -e` passed because the top-level path no longer existed.
- Run `51602244894` job `159501542368` failed at `Gate V2 scan against baseline`
  with **14 new High findings** for `7-Zip@21.02`/`21.07` from
  `7zip-bin/win/{x64,ia32,arm64}/7za.exe` (code-scanning alert paths confirmed
  the nested `@openchamber/web/node_modules/7zip-bin/win/...` location).
- Exact-path cleanup is also fragile across layers: any later
  `bun install -g` re-resolves the global tree and can restore or relocate
  global packages.

## Solution

Remove every `7zip-bin` directory regardless of hoisted/nested layout, in both
global-install layers:

```dockerfile
find ~/.bun/install/global/node_modules -type d -name 7zip-bin -prune -exec rm -rf {} + && \
test -z "$(find ~/.bun/install/global/node_modules -type d -name 7zip-bin -print -quit)" && \
```

- The first global-install layer removes it after installing OpenChamber.
- The final `bun install -g playwright @playwright/mcp` layer repeats the same
  removal and gate, because that install is the last one in the build and can
  restore global packages.
- `test/test-v2.sh` cell1 asserts no `7zip-bin` directory remains anywhere
  under `/home/devuser/.bun/install/global/node_modules`.

Removing the whole package (not just `win`) is safe: OpenChamber only imports
`7zip-bin` inside `if (process.platform === 'win32' && archivePath.endsWith('.bz2'))`
in `build/server/lib/dictation/local/model-downloader.js`; Linux uses `tar`.

## Why It Works

- `find ... -name 7zip-bin` matches the package at any nesting depth, so a
  future hoist/layout change cannot silently bypass cleanup.
- Removing the whole directory drops all bundled platform 7-Zip executables
  (`linux/`, `mac/`, `win/`) that Grype fingerprints as 7-Zip.
- Repeating the removal and `test -z` gate after the final global install makes
  the final filesystem the authoritative check, matching the existing
  `@opencode` stub-removal pattern in `Dockerfile`.
- Failing closed at build time plus the `test-v2.sh` cell1 assertion prevents
  the exact-path blind spot from returning.

## Side Effects / Tradeoffs

- Windows-only `.bz2` extraction cannot work inside this Linux image; that path
  was already unreachable on Linux, so no supported behavior is lost.
- If OpenChamber ever starts importing `7zip-bin` on Linux, the cleanup must be
  revised to remove only Windows PE binaries and add a non-Grype alternative.
- The `find` calls traverse `node_modules`; the scan is cheap at build time.

## Evidence

- **Failing scan gate**: run `51602244894`, job `159501542368` step 9:
  `Candidate image introduces 14 new Critical/High finding(s)` — all
  `7-Zip@21.02` from the nested `win/{x64,ia32,arm64}/7za.exe` paths.
- **Image after fix `05876b41cf4a`**:
  `find / -xdev \( -iname '7za' -o -iname '7z' -o -iname '7za.exe' -o -iname '7z.exe' \) -print`
  returned no paths; `find .../global/node_modules -name 7zip-bin -print` returned
  nothing.
- **Local gates**: `test-v2.sh` cells 1–3 exit 0 (cell1 prints
  `PASS: unused 7zip-bin (Windows-only 7-Zip) excluded from Linux image`);
  `test-v2-admin-integration.sh` 11/11; image unit suite 1571 pass / 9 skip /
  0 fail; live Admin suite 1570 pass / 10 skip / 0 fail; typecheck and
  update-guard harness (22 passed) pass.
- **CI after fix**: run `51608204301` completed `success` across Build V2 Image,
  V2 Integration Tests, V2 Vulnerability Scan, Push V2 Image to GHCR, and
  Create V2 Release for tag `v2.2.11`.

## Related Files

- `Dockerfile` — both global `bun install -g` layers
- `test/test-v2.sh` — cell1 7zip-bin absence assertion
- `.github/scripts/grype-release-check.sh` — baseline diff gate
- `docs/knowledge/tooling/openchamber-upgrade-integration-verification.md` —
  OpenChamber 2.12.0 upgrade evidence

## Tags

`docker` `bun` `openchamber` `grype` `7zip` `ci` `image-hygiene`
