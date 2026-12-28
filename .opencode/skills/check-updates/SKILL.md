---
name: check-updates
description: Check upstream versions, update Dockerfile pins, build, test, and commit changes
---

# Check & Update Versions Skill

One-shot workflow: check pinned versions against upstream, apply updates to Dockerfile,
rebuild the image, run integration tests, and commit.

For impact analysis or compatibility assessment of core dependencies such as
OpenCode, OpenChamber, or lean-ctx, use `evaluate-core-upgrade` first. Its
research, isolated dev-validation, and implementation authorization gates apply
before handing an approved upgrade to this workflow.

## Triggers

- "Check for upstream updates"
- "Update Dockerfile versions"
- "Bump pinned dependencies"
- "Upgrade Docker/OpenCode/Playwright/..."
- "檢查上游版本"
- "更新相依套件版本"

---

## Workflow

### 1. Check Current Status

This is a V2-only repository. Always prefix every checker invocation with
`CHECK_V2_LINE=1`; otherwise the checker uses legacy defaults. V2 pin sources
are the Dockerfile ARG defaults plus any explicit build args in
`docker-compose.dev.yml`; OMO is not part of the V2 runtime.

Run the version check script to see which pins are outdated:

```bash
CHECK_V2_LINE=1 .opencode/scripts/check-versions.sh outdated
```

- **exit 0** → nothing outdated. Inform the user and stop.
- **exit 1** → at least one pin has a newer upstream. Proceed.

If exit 1, also run the full table for the user to review:

```bash
CHECK_V2_LINE=1 .opencode/scripts/check-versions.sh check
```

### 2. Present Updates to User

Show the user which packages have newer versions available. Ask:

> "Found N outdated packages. Update all, pick specific ones, or cancel?"

If they want to pick specific ones, let them name which ones (e.g., "just OpenCode and Docker").

### 3. Apply Updates to Dockerfile

For each package to update, use `sed` to replace the ARG line:

```bash
# Format:
sed -i "s/^ARG <NAME>=.*/ARG <NAME>=<NEW_VERSION>/" Dockerfile

# Example:
sed -i "s/^ARG OPENCODE_CLI_VERSION=.*/ARG OPENCODE_CLI_VERSION=2.6.4/" Dockerfile
```

Use `check-versions.sh json` to fetch the Dockerfile-ready value for each ARG.
Each row carries `latest` (bare comparison value) and `update` (the exact value
to write — e.g. `GIT_GRAPH_VERSION` keeps its `v` prefix):

```bash
# Get the update value for a specific ARG (from the json output)
LATEST=$(CHECK_V2_LINE=1 bash .opencode/scripts/check-versions.sh json | python3 -c "
import json,sys
d=json.load(sys.stdin)
name='OPENCODE_CLI_VERSION'
if name in d and d[name]['status'] == 'outdated':
    print(d[name]['update'])
")
```

The scheduled workflow consumes the same checker (`CHECK_V2_LINE=1
.opencode/scripts/check-versions.sh json --ci`); there is no separate pin
registry to keep in sync.

Then apply:

```bash
if [ -n "$LATEST" ]; then
  sed -i "s/^ARG OPENCODE_CLI_VERSION=.*/ARG OPENCODE_CLI_VERSION=${LATEST}/" Dockerfile
  echo "Updated OPENCODE_CLI_VERSION to ${LATEST}"
fi
```

**Repeat for each outdated package** the user chose to update, with
`CHECK_V2_LINE=1` on every checker call.

**Derived pin: `BUN_VERSION`.** This pin is not compared against Bun's own
latest release. `check-versions.sh` reports its target as the Bun release the
pinned `OPENCHAMBER_VERSION` requires: the `packageManager` field
(`"bun@X.Y.Z"`) of `package.json` at that OpenChamber git tag, fetched from
`github.com/openchamber/openchamber` (source label
`github:openchamber/openchamber`). Drift is exact-equality: pinned ahead OR
behind the required version both report `outdated`, because the image must
ship the Bun version OpenChamber declares.

Ordering matters when `OPENCHAMBER_VERSION` is also outdated: update it first,
then re-run `check-versions.sh json`. The Bun target derives from the
`OPENCHAMBER_VERSION` pinned in the Dockerfile, so the recheck reads the new
OpenChamber tag and reports the correct `BUN_VERSION` target. If it drifted,
apply the same `sed` flow. (CI already derives the Bun target from the
candidate OpenChamber version when both pins update in the same run.)

**Playwright pair: `PLAYWRIGHT_VERSION` + `PLAYWRIGHT_MCP_VERSION`.** These are
independent pins. `PLAYWRIGHT_MCP_VERSION` depends on an *alpha* playwright
(always ahead of npm stable), while `PLAYWRIGHT_VERSION` pins npm stable; the
two tracks never align, so do not try to sync their version numbers. The
bundled Chromium revision is controlled solely by `PLAYWRIGHT_VERSION`.
Compatibility between the MCP driver and that Chromium is verified ONLY by the
integration tests (headless Chromium launch must pass) — do not skip them after
any bump of either pin.

V2 has no OMO runtime or schema to update. The dev Compose file forwards bare
build-arg keys, so the Dockerfile defaults apply unless the host environment
explicitly overrides them. Check for unintended overrides before building.

After changing `OPENCHAMBER_VERSION`, re-run the JSON checker in V2 mode:
`CHECK_V2_LINE=1 .opencode/scripts/check-versions.sh json`. Its Bun target
derives from that OpenChamber tag. Cross-check the new release's required
OpenCode CLI floor before applying the update.

### 4. Build the Dev Image

```bash
docker compose --env-file .env.dev -f docker-compose.dev.yml build ai-dev
```

If the default builder fails with the documented `libnftables.so.1` prestart
error, see [V2 dev bring-up pitfalls](../../../docs/knowledge/troubleshooting/v2dev-bring-up-pitfalls.md)
for the environment-specific `v2-b` builder workaround. Do not assume every
host needs it. If the build still fails, report the error and stop.

### 5. Run Integration Tests

**Use only a disposable V2 dev stack and workspace.** `test/test-v2.sh cell1`
deletes and reseeds `/home/devuser/workspace/.opencode/agents` in the dev
workspace volume. Do not run it against a workspace containing changes you
need to keep; back them up and switch to a disposable environment first.

Start the dev containers and wait for both service endpoints before running
tests. Published ports can be reached via localhost on the Docker host or the
Compose bridge gateway from a DooD sibling container:

```bash
docker compose --env-file .env.dev -f docker-compose.dev.yml up -d

# Wait for both containers to be running.
for i in $(seq 1 30); do
  DEV_STATUS=$(docker inspect ai-engkit-v2dev --format='{{.State.Status}}' 2>/dev/null || true)
  ADMIN_STATUS=$(docker inspect ai-engkit-admin-v2dev --format='{{.State.Status}}' 2>/dev/null || true)
  [ "$DEV_STATUS" = "running" ] && [ "$ADMIN_STATUS" = "running" ] && break
  [ "$i" -eq 30 ] && echo "ERROR: V2 dev containers failed to start" && exit 1
  sleep 2
done

# Check each endpoint independently; custom host ports must match .env.dev.
CHAMBER_PORT="${CHAMBER_V2DEV_PORT:-8003}"
ADMIN_PORT="${ADMIN_V2DEV_PORT:-8083}"
GW=$(docker inspect ai-engkit-v2dev \
  --format '{{range .NetworkSettings.Networks}}{{.Gateway}}{{end}}' 2>/dev/null || true)
for endpoint in "${CHAMBER_PORT}:/" "${ADMIN_PORT}:/healthz"; do
  PORT="${endpoint%%:*}"
  PATHNAME="${endpoint#*:}"
  READY=0
  for i in $(seq 1 60); do
    if curl -sf -m 2 -o /dev/null "http://localhost:${PORT}${PATHNAME}" ||
       { [ -n "$GW" ] && curl -sf -m 2 -o /dev/null "http://${GW}:${PORT}${PATHNAME}"; }; then
      READY=1
      break
    fi
    sleep 2
  done
  [ "$READY" -eq 1 ] || { echo "ERROR: service on port $PORT is not ready"; exit 1; }
done

# Run tests
./test/test-v2.sh
./test/test-v2-admin-integration.sh
bun test --isolate src/
# After Playwright pin updates, also verify headless Chromium through the dev
# container's pw-mcp path.
```

If any test fails, report and stop. Do not commit.

### 5.5. Reconcile Deferred Vulnerability Register

Check whether the updates just applied resolve any rows in the deferred
vulnerability register (`docs/DEFERRED_VULNERABILITIES.md`). Rows there track
upstream-blocked alerts dismissed as `won't fix`; a dependency bump or a
bundled-runtime repackage can satisfy their resolution condition.

```bash
# For each Active row whose package was just updated, verify directly.
# Example — codegraph rows resolve when the bundled node is patched:
~/.bun/install/global/node_modules/@colbymchenry/codegraph-linux-x64/node --version
# >= 24.18.1 → resolved, move the row from Active to Resolved

# Alert state check (CI must rebuild for this to flip; local check may lag):
gh api repos/tryweb/ai-engkit-v2/code-scanning/alerts/<ALERT_NUMBER> --jq '.state'
# fixed → resolved; dismissed → still waiting on upstream
```

If any rows resolved, include the register update in the commit:

```bash
git add Dockerfile docs/DEFERRED_VULNERABILITIES.md
git commit -m "feat: bump <pkg> <old> → <new>, resolve deferred <CVE>"
```

Do not drop rows silently — always move resolved rows to the Resolved section
to preserve the audit trail.

### 6. Commit (Ask First)

If build + tests passed, offer to commit:

```
Build and tests passed. All N updated packages verified.
Commit these changes? (yes/no)
```

If confirmed:

```bash
# Build a commit message listing what was updated
# Example: "feat: bump OpenCode 1.18.3 → 1.18.4, glab 1.108.0 → 1.109.0"
# V2 line: version pins live only in the Dockerfile; stage it (compose file
# needs no version edits — its build args are bare passthrough keys).
git add Dockerfile
git commit -m "feat: <summary of what was updated>"
```

Tell the user they can now run `/release` to tag and publish.

---

## Rules

- Always show the user what's outdated before making changes
- Always ask before updating (unless they said "update all")
- Never skip the build step
- Never skip the test step
- Never commit without user confirmation
- If build or tests fail, stop — do not proceed to commit
- Use the exact `sed` patterns from the CI workflow for consistency
