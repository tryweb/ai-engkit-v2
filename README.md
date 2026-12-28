# AI-EngKit

> **A reproducible, self-hosted AI engineering workspace for developers and small teams — OpenCode 2 + OpenChamber 2.**

AI-EngKit packages [OpenCode](https://opencode.ai), [OpenChamber](https://openchamber.dev/), MCP tooling, browser automation, Git workflows, and common build tools into a persistent Ubuntu 24.04 Docker environment.

It is for people who want a ready-to-run AI coding workspace without assembling and maintaining the toolchain by hand. It is **not** a hosted AI service and is designed for trusted development environments.

This repository (`tryweb/ai-engkit-v2`) is the independent V2 project on `main`: native OpenCode 2 agent runtime with **no `oh-my-openagent`** and fully disjoint `-v2` volumes. The separate [`tryweb/ai-engkit`](https://github.com/tryweb/ai-engkit) repository is the legacy V1 project (OpenCode 1.x + `oh-my-openagent`); its `main` branch and `:latest` image channel remain V1. V2 releases use versioned `v2.*` tags and the stable `ghcr.io/tryweb/ai-engkit-v2:latest` image channel, updated only by promotion.

[![CI](https://github.com/tryweb/ai-engkit-v2/actions/workflows/ci.yml/badge.svg)](https://github.com/tryweb/ai-engkit-v2/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)
[![Ubuntu](https://img.shields.io/badge/Ubuntu-24.04-orange?logo=ubuntu&logoColor=white)](https://ubuntu.com/)

## Why AI-EngKit?

- **Browser-based AI workspace** — OpenChamber provides a full-featured web UI; the OpenCode CLI runs inside the container for advanced users who `docker exec` in.
- **Pre-wired engineering tools** — CodeGraph, lean-ctx, Playwright, GitHub/GitLab CLI, Docker, and everyday build utilities are included.
- **Persistent by default** — configuration, sessions, caches, credentials, workspace files, and knowledge data live in separate Docker volumes.
- **Operationally manageable** — the Admin Dashboard handles environment settings, authentication, project initialization, version inspection, and upgrades; optional center-agent connection enables remote management of multiple instances.
- **Extensible without rebuilding** — add apt, Homebrew, or bun packages through environment variables at startup.

## Requirements and security boundary

Before installing, have:

- Linux x86-64 host with Bash, curl, Docker Engine and the Docker Compose plugin
- At least 2 CPU cores, 2 GB RAM (4 GB recommended), and 30 GB free disk space (5 GB minimum for upgrades)
- Install and upgrade scripts do not require AVX or AVX2. Basic startup and an OpenCode session were observed on a host reporting 0.195 CPU capacity without AVX2; full compatibility coverage on non-AVX2 hosts has not been established.

> **Security warning:** AI-EngKit mounts the Docker socket so agents and the Admin Dashboard can manage sibling containers. This is a high-trust capability, not a security sandbox. Keep the dashboard and services on a trusted network, change all passwords, and read [SECURITY.md](./SECURITY.md) before exposing anything beyond localhost.

## Quick start

For a fresh standalone install, choose a directory separate from any V1 install. The installer writes its files in the **current directory**:

```bash
mkdir -p /opt/ai-engkit
cd /opt/ai-engkit
curl -fsSL https://raw.githubusercontent.com/tryweb/ai-engkit-v2/main/install-v2.sh | bash
```

On Alpine Linux, install missing prerequisites first with `apk add bash curl`; `make` enables the maintenance shortcuts below, and `jq` is needed for overlay upgrades. The installer checks system requirements, downloads the Compose file, env example, `upgrade-v2.sh`, and host `Makefile`, and starts the services; Docker creates the declared persistent volumes on first start.

**Set all three passwords:** the example already sets `OPENCHAMBER_UI_PASSWORD=chamber` and `OPENCODE_SERVER_PASSWORD=devonly`, so a fresh install normally prompts only for `ADMIN_PASSWORD`. The installer also prompts for `OPENCHAMBER_UI_PASSWORD` if it is unset. Before exposing the services, change the example passwords in `.env` and run `make up` (or `docker compose --env-file .env -f docker-compose.yml up -d --force-recreate`). The prompt reads from `/dev/tty`, so an interactive terminal is required when a password is missing.

After installation:

- OpenChamber: [http://localhost:8002](http://localhost:8002)
- Admin Dashboard: [http://localhost:8082](http://localhost:8082)

For a remote host, replace `localhost` with the host's IP address. The installer reports success when containers are running, which can precede service readiness; allow extra time for first-start package installation and check container health before connecting.

The installer-generated `.env` is the source of truth for your ports and credentials (note the leading dot — use `ls -la` to see it).

Port map across lines (V2 coexists on one host with V1):

| Service | V1 prod | V1 dev | V2 prod | V2 dev |
|---|---|---|---|---|
| OpenChamber | 8000 | 8001 | **8002** | 8003 |
| Admin | 8080 | 8081 | **8082** | 8083 |

## What is included?

### Core workspace

- OpenCode 2.x AI agent (native, backend) with OpenChamber 2.x web UI (frontend); the CLI is available inside the container via `docker exec`
- No `oh-my-openagent` runtime: the opencode `plugin` list is empty by design; routing/fallback (`b1-routing`) and enforcement (`m3-enforcer`) plugins load baked from the image
- CodeGraph, lean-ctx, and Playwright MCP integrations
- OpenSpec, Superpowers, and baked skills
- `git`, `gh`, `glab`, Docker Compose, Buildx, Homebrew, bun, Python, ripgrep, jq, tmux, SSH, rsync, and common build tools
- Bundled Playwright Chromium, resolved at runtime through the `pw-mcp` wrapper

### Admin Dashboard

The `ai-admin` service (container `ai-engkit-admin-v2`) runs as a separate service from the main `ai-dev` service (container `ai-engkit-v2`), using the same image and shared operational volumes. No separate Admin image is required.

It provides:

- Version and container health overview
- Masked environment-variable editing
- Backup-aware image upgrades with health polling
- Workspace project initialization
- GitHub and GitLab device-code authentication
- Git identity, credentials, and SSH public-key management

<p align="center">
  <img src="./docs/images/admin-dashboard.png" width="900" alt="AI-EngKit Admin Dashboard overview">
</p>

See the [architecture guide](./docs/ARCHITECTURE.md) for the service and storage model.

## Upgrade and rollback

Upgrade with the same script the installer fetched (or pipe it directly):

```bash
./upgrade-v2.sh
# or: curl -fsSL https://raw.githubusercontent.com/tryweb/ai-engkit-v2/main/upgrade-v2.sh | bash
```

The upgrade script backs up the Compose file and `.env` into `backup_v2_<timestamp>/`, downloads the latest Compose configuration, merges newly introduced variables without overwriting custom values, pulls the image, recreates the services, waits for their health checks to report healthy (falling back to running where a service defines no healthcheck), and prunes old backups beyond `BACKUP_RETENTION` (default 5). The V2 line never shares state with V1 or the dev stack — the upgrade refuses to run outside a V2 install directory and warns on legacy V1 volumes.

An explicit legacy `AI_ENGKIT_VERSION=v2` pin in `.env` is changed to `latest` after backup; an unset value follows the `:latest` default. Explicit release pins for the new image repository are preserved; pins for the old image repository are migrated to `latest`. A pin must exist in the image repository or the pull will fail. To avoid a shell variable overriding the saved setting, unset an exported `AI_ENGKIT_VERSION` before running the upgrade. Interpolated or duplicate version assignments are refused and must be resolved manually. Back up important volumes and verify the database snapshot independently before upgrading: the script may skip the snapshot if it cannot create it.

**Upgrading an old-repository install — fetch the script from THIS repository first.** An install created before the split (`docker-compose.v2.yml` + `.env.v2`, image `ghcr.io/tryweb/ai-engkit:<pin>`) cannot cross repositories on its own: the on-host old `./upgrade-v2.sh` self-updates only within the old repository, and the old Admin image's UI upgrade only fetches old-line assets. Run the `curl .../ai-engkit-v2/main/upgrade-v2.sh | bash` form above once; the new script backs up the legacy pair, converts it to the standard names, migrates any old-series pin to `latest`, and pulls `ghcr.io/tryweb/ai-engkit-v2:latest`. After that, `./upgrade-v2.sh` and the (new) Admin UI upgrade stay on this repository. A directory previously switched from V1 with the V1 repository's `upgrade.sh --to-v2` uses a dual layout: V1's `docker-compose.yml` + `.env` are kept for rollback beside the V2 `.v2` pair. The V2 pair is upgraded in place under its `.v2` names; the V1 pair is not modified.

The old new-repository `:v2` tag is not updated by future promotions; do not rely on it for updates. The separate V1 image repository is unaffected.

One-click rollback to any backup (snapshots the current, possibly broken state first, so nothing is lost):

```bash
./upgrade-v2.sh --rollback                 # latest backup_v2_* directory
./upgrade-v2.sh --rollback backup_v2_20261201_000000
```

Rollback restores the saved Compose and environment files, but a moving image tag can resolve to a different digest; it does not guarantee recovery of the previous image. Preserve and verify the previous version tag or digest and database backup separately. For the shared stable channel, an operator can re-promote a known-good version tag.

### Domain overlay (optional)

One local overlay extending only the `ai-dev` service (environment, networks,
named volumes, labels, healthcheck) from `./extensions/`:

```bash
echo "AI_ENGKIT_COMPOSE_OVERLAY=ep-design.yml" >> .env
./upgrade-v2.sh   # validates, stages, and switches to base+overlay
```

The upgrade validates the overlay against the same allowlist as the Admin
(no image/ports/socket changes, no bind mounts, no extra services) and refuses
before changing anything on any failure — there is no silent base-only
fallback. `make up`/`make ps` track the overlay automatically once staged.
See [Domain Compose Overlay](./docs/DOMAIN_COMPOSE_OVERLAY.md).

## Host maintenance

The install directory ships a `Makefile` that wraps the Compose invocations with explicit `--env-file .env -f docker-compose.yml` flags (the same form `upgrade-v2.sh` uses) and tracks domain-overlay mode automatically. The names are the Compose defaults, so a bare `docker compose ...` in this directory works too:

```bash
cd /opt/ai-engkit
make            # list all maintenance targets
make ps         # container status
make status     # chamber + admin health on default ports 8002/8082
make logs SVC=ai-admin   # follow logs (SVC=ai-dev for the workspace container)
make up         # recreate after editing .env (restart alone does NOT re-read env)
make upgrade    # formal upgrade (same as ./upgrade-v2.sh)
make rollback   # one-click rollback to the latest backup
```

Requires GNU `make` on the host (`apk add make` on Alpine, `apt-get install -y make` on Debian/Ubuntu); the installer warns when it is missing.

## V1 and migration

V1 is maintained in the separate [`tryweb/ai-engkit`](https://github.com/tryweb/ai-engkit) repository (OpenCode 1.x + `oh-my-openagent`, `:latest` channel). This repository is V2-only; `main` here is not the V1 branch. V1 and V2 use separate env files, ports, and Docker volumes; a dual-layout installation can retain both sets of Compose/env files in one directory.

V2 does not reuse or migrate V1 data volumes. For a clean migration, install V2 separately, then migrate project files and intentionally reconfigure credentials/providers; keep the V1 installation until you have verified your V2 data and workflows.

There is also a supported **installation-layout conversion**: the V1 repository's `upgrade.sh --to-v2` (not shipped here) adds a separate V2 Compose/env pair (`docker-compose.v2.yml` + `.env.v2`) alongside the V1 pair. The V2 `upgrade-v2.sh` can then upgrade that V2 pair in place. Alternatively, older pre-split V2 installs can be converted to this repository's standard filenames and image by following the instructions in [Upgrade and rollback](#upgrade-and-rollback). Neither path points V2 at V1 volumes or automatically migrates project files. The V1 conversion may copy or migrate selected provider credentials and settings; verify the resulting V2 state before removing V1.

## Configuration

Copy `.env.example` to `.env` when configuring a checkout manually for production. The installer normally creates it for you. For the development stack, copy it to `.env.dev` instead and always pass `--env-file .env.dev` (see [Development and testing](#development-and-testing)) — dev must never read production's `.env`.

| Variable | Default / behavior | Purpose |
|----------|--------------------|---------|
| `CHAMBER_V2_PORT` | `8002` | Host port for OpenChamber |
| `ADMIN_V2_PORT` | `8082` | Host port for the Admin Dashboard |
| `AI_ENGKIT_VERSION` | unset (`latest`) | Optional image/release tag to pin |
| `OPENCODE_SERVER_PASSWORD` | `devonly` in example | OpenCode API password; replace it |
| `OPENCHAMBER_UI_PASSWORD` | `chamber` in example | OpenChamber password; replace the example value |
| `OPENCHAMBER_HOST` | `0.0.0.0` | Bind address for OpenChamber |
| `ADMIN_PASSWORD` | **required** | Admin Dashboard password; installer prompts for it |
| `AI_ENGKIT_DOCKER_SOCK_PATH` | `/var/run/docker.sock` | Host Docker socket mounted into `ai-dev`. Set to `/dev/null` to run the workspace container without Docker daemon access (recreate required); `ai-admin` keeps its management socket either way |
| `OPENCODE_PROVIDER` | unset | Custom provider JSON injected into `opencode.json` |
| `WORKSPACE_PATH` | named volume | Set an absolute host path for a bind-mounted workspace |
| `BACKUP_RETENTION` | `5` | Number of upgrade backups to retain |
| `APT_PACKAGES` | unset | Extra apt packages installed at startup |
| `BREW_PACKAGES` | `"go"` in example | Extra Homebrew packages installed at startup |
| `BUN_PACKAGES` | `pyright @biomejs/biome @biomejs/cli-linux-x64 typescript@5.8.3` in example | Extra global bun packages installed at startup |
| `WORKSTATION_NAME` | unset (installer prompts; required when Center is enabled) | Unique human-readable workstation name — Center `agent_id`, SSH key comment label and external ai-nfs/schedule key (`lowercase letters, digits and hyphens`, 1–32 chars) |
| `AGENT_ID` | unset | Legacy alias for `WORKSTATION_NAME`; migrated when Center settings are saved |
| `CENTER_URL` | unset | WebSocket URL for center-agent remote management |
| `CENTER_TOKEN` | unset | Registration token for center authentication |

### Workspace and persistent data

By default, the workspace uses the named `workspace-v2` volume. To edit files directly with a host IDE:

```bash
echo "WORKSPACE_PATH=/home/user/projects" >> .env
docker compose --env-file .env -f docker-compose.yml up -d --force-recreate
```

> **Docker-out-of-Docker (DooD) note:** Use an absolute host path, not `./workspace`. Relative paths resolve from the admin container's Compose directory (`/opt/ai-engkit`), which can mount the wrong host directory during upgrades.

Important persistent volumes include (all `-v2` suffixed, never shared with V1):

| Volume | Container path | Contents |
|--------|----------------|----------|
| `workspace-v2` | `/home/devuser/workspace` | Projects and source files |
| `opencode-config-v2` | `/home/devuser/.config/opencode` | OpenCode settings, agents |
| `opencode-data-v2` | `/home/devuser/.local/share/opencode` | Sessions and conversations |
| `openchamber-data-v2` | `/home/devuser/.config/openchamber` | OpenChamber settings and themes |
| `git-config-v2` / `ssh-keys-v2` | Git and SSH config paths | Git identity, credentials, keys |
| `gh-config-v2` / `glab-config-v2` | GitHub/GitLab CLI paths | CLI authentication state |
| `google-config-v2` | `/home/devuser/.config/google` | Google OAuth token for Docs/Sheets access |

For HTTPS, SSH, multiple accounts, and credential isolation, see [Git authentication](./docs/GIT_AUTHENTICATION.md). For connecting your own Google account in Admin so sessions can read/write Google Docs and Sheets, see [Google authentication](./docs/GOOGLE_AUTHENTICATION.md).

### Providers

The Admin Dashboard **Providers** page (`/providers`) edits `OPENCODE_PROVIDER` through structured cards with a raw-JSON fallback per provider, and manages API keys for key-managed providers through the key registry (`admin-data-v2/provider-keys.json`, `0600`, never in `.env` so keys never leak through `docker inspect`).

- The active key for a key-managed provider is written to the opencode auth store (`~/.local/share/opencode/auth.json`) and applied by restarting the ai-dev container; the page shows a restart-required state.
- A fresh install with no provider keys shows an empty model catalog by design (`catalogAvailable: false`); configure at least one key to enable the live catalog.

### Docker image maintenance

The Admin Dashboard **Host Maintenance** page (`/host-maintenance`) sees the
entire Docker daemon shared by AI-EngKit and all projects on the host. Its
automatic maintenance handles eligible dangling images and build cache only;
manual cleanup of tagged images requires explicit selection and confirmation. Images referenced by
running or stopped containers and images with a protected tag are excluded.
The ai-engkit version-retention setting applies only to ai-engkit images, not
every project. Images with multiple tags are shown as excluded rather than
force-deleted. Removing a project's image can require rebuilding or pulling it
again, and may remove an offline rollback option.

Docker-reported reclaimable space is an approximation, not a guarantee of what
the selected operation will free: image layers may be shared and build-cache
cleanup keeps the configured amount. Volumes and containers are not deleted by
Host Maintenance. Inventory checks and deletion are not atomic; avoid changing
image tags or container references while cleanup is running.

## Ports

| Container port | Default host mapping | Purpose |
|----------------|----------------------|---------|
| `3000` | `${CHAMBER_V2_PORT:-8002}` | OpenChamber Web UI |
| `3000` | `${CHAMBER_V2DEV_PORT:-8003}` | OpenChamber Web UI in development |
| dynamically assigned | internal | OpenChamber-managed OpenCode API; an overlay can explicitly select a port |
| `8080` | `${ADMIN_V2_PORT:-8082}` | Admin Dashboard |
| `8080` | `${ADMIN_V2DEV_PORT:-8083}` | Admin Dashboard in development |

## Documentation

- [Architecture](./docs/ARCHITECTURE.md) — services, data flow, storage, and startup behavior
- [Tooling](./docs/TOOLING.md) — MCP servers, CLI tools, package managers, and extension points
- [Security policy](./SECURITY.md) — threat model, trust assumptions, and reporting
- [Troubleshooting](./docs/TROUBLESHOOTING.md) — known issues and fixes
- [Git authentication](./docs/GIT_AUTHENTICATION.md) — HTTPS, SSH, `gh`, and `glab`
- [Google authentication](./docs/GOOGLE_AUTHENTICATION.md) — Google Docs/Sheets OAuth via Admin, including remote/manual completion
- [Changelog](./docs/CHANGELOG.md) — release history

Traditional Chinese guides are available for [contributing](./docs/CONTRIBUTING_zh-TW.md) and [security](./docs/SECURITY_zh-TW.md).

## Development and testing

Build and run the V2 development stack (builds the image locally, ports 8003/8083). Dev uses its own env source — always pass `--env-file .env.dev`; a bare `docker compose -f docker-compose.dev.yml ...` would auto-load a production `.env` for variable substitution:

```bash
cp .env.example .env.dev
docker compose --env-file .env.dev -f docker-compose.dev.yml build --no-cache
docker compose --env-file .env.dev -f docker-compose.dev.yml up -d
```

Run the available checks:

```bash
./test/test-full.sh                  # full build, test, and cleanup cycle
./test/test-v2.sh [cell]             # isolated V2 cells against the dev stack
./test/test-v2-admin-integration.sh  # Admin Dashboard integration tests
./test/run-tests.sh                  # tests against a running container
```

See [CONTRIBUTING.md](./CONTRIBUTING.md) before submitting changes.

## License

ai-engkit's own code is MIT-licensed. See [LICENSE](./LICENSE). Third-party
components that are bundled, vendored, or derived from in this project remain
under their own licenses and are not relicensed by it — see
[THIRD-PARTY-NOTICES.md](./THIRD-PARTY-NOTICES.md).
