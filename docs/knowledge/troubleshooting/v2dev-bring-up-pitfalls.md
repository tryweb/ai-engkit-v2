# V2 Dev Bring-Up Pitfalls (v2dev stack)

> **Layout note (supersedes file-name claims below):** the dev compose is
> now `docker-compose.dev.yml` with env source `.env.dev`, and the Admin
> reads the unified `/opt/ai-engkit/.env` on dev too (no `.env.v2`).
> See `docs/knowledge/architecture/v2-env-file-routing.md`.

## Context

`docker-compose.v2.dev.yml` builds one image (`ai-engkit-ai-v2dev`, bakes
`src/admin/` → `/opt/admin/`) and runs `ai-engkit-v2dev` (8003) +
`ai-engkit-admin-v2dev` (8083). Verified 2026-10-28 while validating the
per-host glab fix (commit `a418eca`).

## Problem

Fresh `up -d` fails or loops in four independent ways:

1. **Missing `.env`** — Compose v5 errors out (`env file ... not found`)
   despite `required: false` on the service entries. Create a minimal
   gitignored `.env` (`ADMIN_PASSWORD=...`) before the first up.
2. **File bind becomes a directory on the host** — if the daemon-side host
   path for `./admin-data-v2/upgrade-base.yml` is absent, the daemon creates a
   **directory**, and the admin entrypoint dies with
   `cannot create .../compose-upgrade-base.yml: Is a directory`, restarting
   forever. Fix the host path (regular empty file), then also check the
   **named volume**: if the image seeds that path as a directory, remove it
   from the volume (`v2dev_admin-data-v2dev:/vol` probe + `rm -rf`), or the
   file bind keeps failing with `mount ... not a directory`.
3. **`openchamber serve` refuses LAN bind** — ai-dev entrypoint sets
   `OPENCHAMBER_HOST=0.0.0.0`, which exits(4) without UI auth. Set
   `OPENCHAMBER_UI_PASSWORD` (dev-only value in `.env`, never committed).
4. **Admin reads `.env.v2`, not `.env`** — in native V2 mode
   `resolveEnvPath()` → `/opt/ai-engkit/.env.v2`. The entrypoint only writes
   `.env`; if login says "Invalid password" despite correct
   `ADMIN_PASSWORD`, append it to `.env.v2` (or restart after fixing) —
   no image rebuild needed, the server reads the file per request.
5. **Missing `v2-b` buildx builder** — the V2 image build requires
   `--builder v2-b` (the default docker-driver worker fails its network
   prestart hook with a `libnftables.so.1` error), but the builder does
   not exist on a fresh host (`ERROR: no builder "v2-b" found`). Create it
   once with the docker-container driver:

   ```sh
   docker buildx create --name v2-b --driver docker-container --use
   ```

## Verification (DooD networking)

Sibling published ports are **not** reachable via `localhost` from inside
this container (`curl localhost:8083` → connection refused). Use the
compose network gateway instead:

```sh
NET=$(docker inspect ai-engkit-admin-v2dev \
  --format '{{range $k,$v := .NetworkSettings.Networks}}{{$k}}{{end}}' \
  | awk '{print $1}')
GW=$(docker network inspect "$NET" \
  --format '{{range .IPAM.Config}}{{.Gateway}}{{end}}')
curl -o /dev/null -w '%{http_code}\n' "http://$GW:8083/api/status" # 401, guard alive
```

Login (`POST /api/login` + `ADMIN_PASSWORD`) → `session` cookie → time
`GET /api/status`. With the planted empty-`gitlab.com` trigger, fixed
code answers 200 in ~0.5s; the old bare `glab auth status` hangs
(~30s on affected networks, fast 401 elsewhere — environment-dependent,
which is exactly why the empty host must never be probed).

## Redeploy-verify loop (used 2026-12-21 for the Google OAuth change)

Rebuilding/redeploying an already-running dev stack from inside the prod ai-dev container:

- The original bring-up used an extra compose override file (`/tmp/opencode/admin-bind-override.yml`, recorded in the admin container's `com.docker.compose.project.config_files` label) that is **not durable** across sessions — recreate it from the running container's actual mounts (`docker inspect` `.Mounts`) before re-running `up`, using `volumes: !override` with the volume + `./extensions` bind + socket exactly as currently mounted. A plain two-file `up` would also work when the host paths exist, but it silently changes the topology from the one that was proven.
- Tag the freshly built image to the dev image name (`docker tag <built> ai-engkit-ai-v2dev`) and `up -d` without `--build` to avoid the buildx `v2-b` builder requirement above; plain `docker build` from inside the container works via the DooD socket.
- Run compose with `env -u ADMIN_PASSWORD ...`: the ambient prod `ADMIN_PASSWORD` in the ai-dev shell wins interpolation over `--env-file .env.dev`, which breaks `test/test-compose-isolation.sh` locally (sentinel mismatch) and can leak the prod password into dev interpolation. CI runners have no ambient value, so this only bites in-container runs.
- The dev Admin's effective password comes from the persisted `/opt/ai-engkit/.env` inside the `admin-data-v2dev` volume (seeded at first bring-up; `testadmin123` on this instance), **not** from `.env.dev` — `lib/auth.ts` reads the env file per request and it takes precedence over process env. If login fails with the `.env.dev` value, read which password the volume file holds instead of debugging interpolation.
- Verify MCP registration from inside dev ai-dev with `docker exec -w /home/devuser/workspace ai-engkit-v2dev opencode mcp list` — project-scoped discovery (same quirk as the context7 entry); from `$HOME` it prints "No MCP servers configured".
- Networking: sibling ports are unreachable via `localhost` from the prod container; use the `v2dev_default` network gateway IP with the host-mapped port (8083), as in Verification above.

## Side Effects / Tradeoffs

- `.env` is gitignored — safe to keep for dev, never commit.
- The dev admin's `/opt/ai-engkit/.env.v2` appeared at runtime carrying a
  real `CENTER_URL` + `CENTER_TOKEN` + `AGENT_ID=jonathan-198-dev`
  (source undetermined — not from this repo, image, or compose file), and
  the dev agent completed handshake with the real center as `*-dev`.
  Harmless for validation, but if a phantom dev agent shows on the center
  dashboard, it is this stack — not a new incident. Do not reuse its
  token elsewhere; rotate if it leaks beyond this host.

## Related Files

- `docker-compose.v2.dev.yml`, `Dockerfile` (bakes `src/admin/` → `/opt/admin/`)
- `src/admin/lib/env.ts` (`resolveEnvPath`), `src/admin/lib/glab-auth.ts`
