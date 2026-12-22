#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
cd "$PROJECT_DIR"

fail() {
  printf 'compose isolation: FAIL %s\n' "$1" >&2
  exit 1
}

# Preflight: the guard itself depends on these tools.
command -v docker >/dev/null 2>&1 || fail "docker CLI is unavailable"
docker compose version >/dev/null 2>&1 || fail "docker compose plugin is unavailable"
command -v jq >/dev/null 2>&1 || fail "jq is unavailable"
command -v rg >/dev/null 2>&1 || fail "rg is unavailable"

# NOTE: this branch is V2-only. Production is docker-compose.yml (project
# `v2`) and dev is docker-compose.dev.yml (project `v2dev`); isolation is
# enforced between the two below, plus the dev env-source guard (.env.dev).

# Legacy hyphenated compose entry points are unscoped by construction.
if rg -n 'docker-compose (build|down|up|restart)' test/*.sh; then
  fail "an unscoped legacy 'docker-compose' command remains (use 'docker compose ...')"
fi

# Label discovery without the project label can resolve a production
# container when dev is stopped; every service-label fallback must also
# filter on 'label=com.docker.compose.project=dev'.
if rg -n 'label=com\.docker\.compose\.service=' \
  test/run-tests.sh test/test-full.sh test/leanctx-reliability-gate.sh \
  | rg -v 'label=com\.docker\.compose\.project=dev'; then
  fail "a service-label fallback omits 'label=com.docker.compose.project=dev'"
fi

# NOTE (2026-12-10): the V1 admin test scripts that the docker-port,
# published-port-fallback, and production-network guards policed
# (test-admin.sh, test-admin-ui.sh, test-memory-e2e.sh, test-agent-model-e2e.sh)
# were deleted as unreferenced V1 remnants. The guards were removed with them;
# do not reintroduce hardcoded container names, gateway URL building, or
# production network names in test scripts (see test-v2.sh cell1 + the v2
# admin integration script for the current gateway/base-URL pattern).

# --- V2 line isolation (prod: docker-compose.yml, dev: docker-compose.dev.yml) ---
# DECISIONS D2: the v2 line must share no mutable state between its own prod
# and dev stacks. Each V2 compose uses a distinct '<suffix>' named volume
# set, resolves to its own project, keeps OMO runtime residue out, and does
# not collide with the sibling V2 stack's volumes/ports.
# The dev stack requires .env.dev (ai-admin env_file, short syntax) and is
# always rendered with --env-file .env.dev so a production .env in the same
# directory cannot leak into dev interpolation; the example file is the only
# source carried by the branch.
[ -f .env.dev ] || fail "compose isolation guard needs .env.dev (run: cp .env.example .env.dev)"

check_v2_compose() { # $1 = file, $2 = expected project, $3 = volume suffix, $4 = forbidden-port regex
  local file="$1" project="$2" suffix="$3" ports_re="$4" json vols
  if [ "$file" = "docker-compose.dev.yml" ]; then
    json="$(docker compose --env-file .env.dev -f "$file" config --format json)"
  else
    json="$(docker compose -f "$file" config --format json)"
  fi
  if [ "$file" = "docker-compose.yml" ]; then
    [ "$(printf '%s' "$json" | jq -r '.services["ai-dev"].image')" = "ghcr.io/tryweb/ai-engkit-v2:${AI_ENGKIT_VERSION:-latest}" ] \
      || fail "V2 production image does not use the independent ai-engkit-v2 GHCR repository and stable latest default"
    [ "$(printf '%s' "$json" | jq -r '.services["ai-admin"].image')" = "ghcr.io/tryweb/ai-engkit-v2:${AI_ENGKIT_VERSION:-latest}" ] \
      || fail "V2 admin image does not use the independent ai-engkit-v2 GHCR repository and stable latest default"
  fi
  [ "$(printf '%s' "$json" | jq -r '.name')" = "$project" ] \
    || fail "$file resolves to project '$(printf '%s' "$json" | jq -r '.name')', expected '$project'"

  vols="$(printf '%s' "$json" | jq -r '[.services[].volumes[]? | select(.type == "volume") | .source] | unique[]')"
  while IFS= read -r vol; do
    [ -n "$vol" ] || continue
    case "$vol" in
      *-"$suffix") ;;
      *) fail "$file volume '$vol' is not '-$suffix' suffixed" ;;
    esac
  done <<< "$vols"

  if rg -n 'omo-config|ohmyopencode-cache|OH_MY_OPENAGENT_VERSION' "$file" | rg -v '^[0-9]+:[[:space:]]*#'; then
    fail "$file still references OMO runtime residue"
  fi

  while IFS= read -r port; do
    [ -n "$port" ] || continue
    if printf '%s' "$port" | grep -Eq "$ports_re"; then
      fail "$file published port $port collides with a prod/dev/V2 port"
    fi
  done <<< "$(printf '%s' "$json" | jq -r '[.services[] | .ports[]?.published] | unique[]')"
}

# The V2 prod and V2 dev stacks must not share a named volume (disjoint `-v2`
# / `-v2dev` sets).
prod_vols="$(
  docker compose -f docker-compose.yml config --format json \
    | jq -r '[.services[].volumes[]? | select(.type == "volume") | .source] | unique[]'
)"
dev_vols="$(
  docker compose --env-file .env.dev -f docker-compose.dev.yml config --format json \
    | jq -r '[.services[].volumes[]? | select(.type == "volume") | .source] | unique[]'
)"
while IFS= read -r vol; do
  [ -n "$vol" ] || continue
  if printf '%s\n' "$dev_vols" | grep -qxF "$vol"; then
    fail "V2 prod volume '$vol' collides with a V2 dev volume"
  fi
done <<< "$prod_vols"

# V2 prod (8002/8082) must avoid V2 dev (8003/8083).
check_v2_compose docker-compose.yml     v2     v2     '^(8003|8083)$'
# V2 dev (8003/8083) must avoid V2 prod (8002/8082).
check_v2_compose docker-compose.dev.yml v2dev  v2dev  '^(8002|8082)$'

# Dev env-source guard: with a production .env sitting beside the dev stack,
# rendering dev via --env-file .env.dev must not leak production values into
# dev interpolation (bare `docker compose -f docker-compose.dev.yml` would
# auto-load ./.env — see docker-compose.dev.yml header).
sentinel_dir="$(mktemp -d)"
trap 'rm -rf "$sentinel_dir"' EXIT
cp docker-compose.dev.yml "$sentinel_dir/"
printf 'ADMIN_PASSWORD=prod-isolation-sentinel\n' > "$sentinel_dir/.env"
printf 'ADMIN_PASSWORD=dev-isolation-value\n' > "$sentinel_dir/.env.dev"
sentinel_json="$(docker compose --project-directory "$sentinel_dir" \
  --env-file "$sentinel_dir/.env.dev" -f "$sentinel_dir/docker-compose.dev.yml" \
  config --format json)"
if printf '%s' "$sentinel_json" | grep -q 'prod-isolation-sentinel'; then
  fail "dev compose leaked the production .env ADMIN_PASSWORD"
fi
[ "$(printf '%s' "$sentinel_json" | jq -r '.services["ai-admin"].environment.ADMIN_PASSWORD')" = "dev-isolation-value" ] \
  || fail "dev compose did not interpolate ADMIN_PASSWORD from .env.dev"
rm -rf "$sentinel_dir"
trap - EXIT

# --- Docker socket mode (ai-dev only) ---
# Default mounts the host Docker socket into ai-dev (DooD). Setting
# AI_ENGKIT_DOCKER_SOCK_PATH=/dev/null in .env disables daemon access for
# the workspace container only; ai-admin keeps its management socket.
# The knob is interpolated in both compose files and survives upgrades
# because merge_env preserves existing .env values.
socket_source() { # $1 = rendered compose json, $2 = service
  printf '%s' "$1" | jq -r --arg svc "$2" '[.services[$svc].volumes[]? | select(.target == "/var/run/docker.sock") | .source] | first // empty'
}
prod_json="$(docker compose -f docker-compose.yml config --format json)"
[ "$(socket_source "$prod_json" ai-dev)" = "/var/run/docker.sock" ] \
  || fail "default ai-dev docker socket source is '$(socket_source "$prod_json" ai-dev)', expected /var/run/docker.sock"
nodocker_json="$(AI_ENGKIT_DOCKER_SOCK_PATH=/dev/null docker compose -f docker-compose.yml config --format json)"
[ "$(socket_source "$nodocker_json" ai-dev)" = "/dev/null" ] \
  || fail "AI_ENGKIT_DOCKER_SOCK_PATH=/dev/null did not disable the ai-dev docker socket (got '$(socket_source "$nodocker_json" ai-dev)')"
[ "$(socket_source "$nodocker_json" ai-admin)" = "/var/run/docker.sock" ] \
  || fail "ai-admin docker socket must stay mounted in nodocker mode (management plane)"
dev_nodocker_json="$(AI_ENGKIT_DOCKER_SOCK_PATH=/dev/null docker compose --env-file .env.dev -f docker-compose.dev.yml config --format json)"
[ "$(socket_source "$dev_nodocker_json" ai-dev)" = "/dev/null" ] \
  || fail "AI_ENGKIT_DOCKER_SOCK_PATH=/dev/null did not disable the dev ai-dev docker socket"

printf 'compose isolation: PASS\n'
