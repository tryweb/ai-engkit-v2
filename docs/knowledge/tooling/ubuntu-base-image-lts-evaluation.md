# Ubuntu Base Image: Stay on 24.04 LTS, 26.04 LTS Is the Next Hop

## Context

The `Dockerfile` starts from `ubuntu:24.04` (`FROM ubuntu:24.04`, line 1). The
base version is not a Dockerfile `ARG` pin like the other toolchain versions;
it is a literal repeated in several places (see Related Files). This entry
records the December 2026 evaluation of whether to move the base to a newer
Ubuntu, so a future re-evaluation can compare against the same facts instead
of redoing the research.

Project attributes that shape the decision:

- **Reproducible, fully pinned image.** Every toolchain version is an `ARG`
  pinned in the `Dockerfile`; builds run `apt-get upgrade` when
  `UPGRADE_PACKAGES=true`. Conservative, long-lived bases are the norm.
- **Image-swap upgrade model.** An OS base change is a new image; the
  `-v2` named volumes (workspace, config, sessions, credentials) are untouched,
  and rollback means re-pinning the previous image tag/digest. Base-OS risk is
  therefore contained to "does the new image work", not data migration.
- **Docker-out-of-Docker.** The container talks to the host Docker daemon and
  uses the host kernel. Kernel, systemd, GNOME, and netplan changes between
  Ubuntu releases are irrelevant inside this image (PID 1 is `tini`).
- **x86_64 only.** Several downloads are hardcoded `linux-amd64`/`x86_64`
  binaries regardless of base OS version.
- **Container scripts assume GNU coreutils.** `entrypoint.d/*` and
  `scripts/*` were written against GNU semantics (see
  `host-script-alpine-compatibility.md`); any base where coreutils is replaced
  is a compatibility risk to test, not assume.

## Problem

Ubuntu 26.04 LTS (Resolute Raccoon) shipped in April 2026, so "update the
base" went from hypothetical to available. The decision point: is there a
deadline or benefit forcing a move off 24.04 now, and what would a move
actually break?

## Comparison (Canonical lifecycle, checked 2026-12)

| Release | Released | Standard security maintenance | ESM (Ubuntu Pro) | Fit for this project |
|---|---|---|---|---|
| 24.04 LTS (current) | Apr 2024 | **May 2029** | May 2034 | Fully supported; no security deadline |
| 26.04 LTS | Apr 2026 (23 Apr); 26.04.1 on 27 Aug 2026 | May 2031 | May 2036 | Only candidate for the next hop; `.1` point release already out, Docker `ubuntu:26.04` tag serves 26.04.1 |
| 26.10 (interim) | Oct 2026 | Jul 2027 (9 months) | Not applicable | **Never.** Nine-month support contradicts the long-lived, pinned-image model |

Canonical also held the LTS-to-LTS upgrade prompt until 29 Sep 2026, i.e.
26.04 was past its "wait for .1" maturity gate by the time of this evaluation.

Relevant 24.04 → 26.04 changes for this image (from the official 26.04 LTS
release-notes summary):

- Python 3.12 → **3.14**, GCC 14 → 15.2 (C23 by default), glibc 2.39 → 2.43,
  OpenSSL 3.0 → 3.5, OpenSSH 9.6 → 10.2, APT 2.7 → 3.x.
- **sudo-rs is the default `sudo`/`visudo`** (classic sudo renamed `sudo.ws`).
- **rust-coreutils (uutils) is the default coreutils** for most commands
  (`ls`, `sort`, `stat`, `date`, `mktemp`, …); `cp`/`mv`/`rm`/`df` stay GNU in
  26.04. `find`/`grep` remain their separate GNU packages.
- `amd64v3` architecture variants exist but are **opt-in**; the default Docker
  image remains baseline amd64, so non-AVX2 hosts are unaffected.
- Kernel 7.0, systemd 259, GNOME 50, netplan, Dracut: irrelevant in-container.

## Solution (decision, December 2026)

1. **Stay on `ubuntu:24.04` for now.** It remains in standard security
   maintenance until May 2029 and in ESM until May 2034, and the build already
   applies `apt-get upgrade` plus Grype scanning. There is no security or
   support cliff forcing a move.
2. **When the base moves, move LTS → LTS (24.04 → 26.04), never to an interim
   release.** Bundle the hop with the next major version bump and run it
   through the normal pipeline: change base → build dev image → full
   `test/run-tests.sh` → Grype comparison → release.
3. **Keep the literal tag pattern.** Do not promote the base to a Dockerfile
   `ARG` without also registering it in both version checkers, per the
   dual-registration rule in `version-management-pipeline.md`.

### Re-evaluation triggers

Re-open this decision when any of these occur; otherwise re-check at the
26.04.2 point release (expected Feb 2027) and no later than ~2028, well
before the May 2029 standard-support end:

- An upstream tool drops Ubuntu 24.04 support (e.g. Playwright `--with-deps`,
  Bun, Homebrew requiring newer glibc) or a needed package version stops
  being published for noble.
- The deferred-vulnerability list for 24.04 packages grows beyond what
  `DEFERRED_VULNERABILITIES.md` accepts.
- A major-version release bundles the hop opportunistically (per Solution 2).

### If upgrading: files that hardcode `24.04`

A base bump is not a one-line change. Update every occurrence:

- `Dockerfile` line 1 (`FROM`)
- `.opencode/scripts/check-versions.sh` (`--apt` check, two spots)
- `.github/workflows/dependency-update.yml` (apt check step)
- `.opencode/skills/vuln-scan/SKILL.md`
- `README.md` (badge + "Ubuntu 24.04 Docker environment" text)
- `docs/SECURITY_zh-TW.md`
- `docs/DEFERRED_VULNERABILITIES.md` (regenerate from a Grype scan of the new
  base; package versions differ)

Historical knowledge entries mentioning 24.04 as the then-current base stay
as-is; they describe their own evaluation time.

## Why It Works

- **No deadline, no churn.** Security maintenance for 24.04 runs to May 2029
  (ESM to 2034), so staying put costs nothing until a trigger fires.
- **Risk is already bounded by the upgrade model.** Because volumes are
  disjoint from the image, a failed trial costs one discarded image build;
  a failed release rolls back by tag.
- **The real risks are userspace swaps, not the version number.** sudo-rs and
  uutils change command semantics under the entrypoint scripts. Both were
  probe-tested against this project's exact usage (below) and passed, which
  converts unknown risk into a checklist for the trial build.

## Side Effects / Tradeoffs

- Staying on 24.04 forgoes newer system packages (Python 3.14, GCC 15,
  OpenSSL 3.5) until the hop; acceptable because user-facing toolchains
  (Bun-managed Node tools, Homebrew, static binaries) are versioned
  independently of the base.
- The deferred CVE list is anchored to 24.04 package versions; a hop requires
  regenerating it, and some deferred entries (e.g. the xvfb/xserver-common
  pair from Playwright `--with-deps`) may change identity.
- uutils is measurably slower to fork per invocation than GNU coreutils, and
  has known edge differences (e.g. `timeout -s KILL` exit code 124 vs 137,
  `ls` hidden-file sorting, `comm` locale handling). The entrypoint scripts
  avoid those paths today; a future script must not assume GNU semantics
  blindly after a hop.
- Static binaries in the image (Docker CLI, compose, buildx, gh, glab,
  lean-ctx musl) are forward-compatible with glibc 2.43; no action needed.

## Evidence

Probed empirically on 2026-12-20 by pulling `ubuntu:26.04` (serves 26.04.1;
`VERSION="26.04.1 LTS (Resolute Raccoon)"`) via the DooD host daemon:

- Default coreutils is **uutils 0.10.0**; glibc is **2.43**.
- `sort -z -V -r` (the exact `pw-mcp.sh` pipeline) works under uutils.
- `stat -c '%a'`, `stat -c '%g'`, and `mktemp /tmp/x.tmp.XXXXXX` work.
- All spot-checked Dockerfile apt packages exist in resolute: `sudo`,
  `python3` (3.14.4), `python3-pip`, `python3-venv`, `python3-yaml` (6.0.3),
  `libssl-dev`, `build-essential`, `pkg-config`, `sqlite3`, `tmux`,
  `openssh-client`.
- **sudo-rs** (`sudo-rs 0.2.13-0ubuntu1.3`, classic sudo as `sudo.ws`):
  `visudo -cf` on this project's exact line `devuser ALL=(ALL) NOPASSWD:ALL`
  → `parsed OK`; `sudo -n true` OK; the entrypoint pattern
  `sudo -n -u devuser env SSH_AUTH_SOCK=/tmp/x <cmd>` OK; `sudo apt-get`
  works (APT 3.2.1). Known sudo-rs limits that would break (`logfile`,
  `requiretty`, line-continuation bug) are not used by this project.

Not yet verified (trial-build gates, do not assume):

- Full image build on 26.04, especially Playwright 1.66.1 `install
  --with-deps chromium` (official Playwright docs now list Ubuntu 26.04 as
  supported, but older versions emitted a fallback warning — playwright#40117).
- Homebrew installer behavior on 26.04.
- Any native-module compilation under GCC 15 / Python 3.14 during
  `bun install -g` steps (current pins ship mostly prebuilt binaries).
- Full `test/run-tests.sh` suite under uutils + sudo-rs.

Source references:

- Canonical lifecycle table: https://ubuntu.com/about/release-cycle
- 26.04 LTS release-notes summary (sudo-rs, rust-coreutils, toolchain bumps):
  https://documentation.ubuntu.com/release-notes/26.04/summary-for-lts-users
- Playwright supported OS list: https://playwright.dev/docs/intro

## Related Files

- `Dockerfile` — line 1 is the base pin; all other versions are `ARG`s
- `docs/knowledge/patterns/version-management-pipeline.md` — dual-registration
  rule for any new versioned `ARG`, and the `--apt` check that hardcodes the base
- `docs/knowledge/tooling/host-script-alpine-compatibility.md` — GNU-coreutils
  assumption for container-side scripts
- `docs/knowledge/patterns/playwright-mcp-bundled-browser.md` — `pw-mcp.sh`
  `sort -z -V -r` usage probed above
- `scripts/pw-mcp.sh`, `entrypoint.d/00-fix-perms.sh`,
  `entrypoint.d/01-install-packages.sh`, `entrypoint.d/04-init-git-ssh.sh` —
  sudo/coreutils usage surface tested by the probes

## Tags

- ubuntu
- base-image
- lts
- dockerfile
- upgrade-evaluation
