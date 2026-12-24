#!/usr/bin/env bash
# upgrade-v2.sh — upgrade an existing V2-line installation.
#
# It runs docker-compose.yml (production, pull; standard Compose name) with
# .env and disjoint `-v2` volumes, and shares NO mutable state with the dev
# stack (trial/DECISIONS.md D2).
#
# Legacy old-repository installs (docker-compose.v2.yml + .env.v2, image
# ghcr.io/tryweb/ai-engkit:<pin>) are converted in place: backed up first,
# renamed to the standard names, any AI_ENGKIT_VERSION pin migrated to
# latest, then upgraded as above. Fresh installs use install-v2.sh.
#
# Dual layout (V1 installs switched with upgrade.sh --to-v2): the same
# directory still carries the V1 docker-compose.yml/.env for rollback next
# to the V2 docker-compose.v2.yml/.env.v2 pair. That pair keeps its .v2
# names (they are the rollback contract with V1), so downloaded upstream
# bases are bind-transformed to the .v2 source names instead of renamed.
# The standard pair is identified as V1 (old image, no `name: v2`) and is
# never read or written by this script in that layout.
#
# Design (mirrors upgrade.sh's safety properties):
#   * non-interactive  * backup-first  * merge-only env  * explicit pull
#   * idempotent       * rollback instructions printed
set -euo pipefail

REPO_URL="https://raw.githubusercontent.com/tryweb/ai-engkit-v2/main"
COMPOSE_FILE="docker-compose.yml"
ENV_FILE=".env"
ENV_EXAMPLE=".env.example"
# Legacy V2 layout (pre-standard-names, old repository tryweb/ai-engkit):
# docker-compose.v2.yml + .env.v2, image ghcr.io/tryweb/ai-engkit:<pin>.
# detect_legacy_layout() points COMPOSE_FILE/ENV_FILE at these names until
# convert_legacy_layout() renames them to the standard names, so every
# existing function (backup, overlay staging, dc(), rollback) keeps working
# against whichever layout is currently on disk.
LEGACY_COMPOSE_FILE="docker-compose.v2.yml"
LEGACY_ENV_FILE=".env.v2"
UPSTREAM_COMPOSE_FILE="docker-compose.yml"
LEGACY_LAYOUT=0
LEGACY_IMAGE=0
LEGACY_CONVERTED=0
# Dual layout: V1 standard pair + V2 .v2 pair coexist (see header). Set by
# detect_legacy_layout(); the .v2 names stay and upstream bases are
# bind-transformed (transform_compose_binds_for_dual_layout) instead.
DUAL_LAYOUT=0
PROJECT="v2"
ADMIN_DATA_DIR="admin-data-v2"
BACKUP_PREFIX="backup_v2_"
# opencode.db lives on the opencode-data-v2 volume at this in-container path.
OPENCODE_DB_PATH="/home/devuser/.local/share/opencode/opencode.db"
SELF_NAME="upgrade-v2.sh"
TIMESTAMP=$(date +%Y%m%d_%H%M%S)

# --- Domain overlay state (set by detect_overlay_configuration) ---
# Mirrors the Admin resolver (src/admin/lib/compose-overlay.ts) and V1's
# upgrade.sh: exactly one overlay, extending ONLY the ai-dev service with
# environment/networks/volumes/labels/healthcheck. No image/ports/socket
# changes, no bind mounts, no extra services.
OVERLAY_ACTIVE=0
OVERLAY_REF=""
OVERLAY_HOST=""
OVERLAY_STAGING_BASE=""
OVERLAY_VALIDATION_ERROR=""
# Empty for base-only installs so dc() stays explicit; set to
# `--env-file <env> --project-directory <install> -f <staged base> -f <overlay>`
# for overlay runs.
COMPOSE_ARGS=()

# Single-overlay allowlist policy, mirrored from the Admin resolver. Named
# volumes are allowed; every bind mount is rejected, with the Docker socket
# keeping its own explicit message. Emits "ok" on success or a sanitized reason
# (never overlay values) on rejection.
OVERLAY_ALLOWLIST_JQ='
  if (type != "object") then "overlay config is not an object"
  else
    (["name","services","networks","volumes"]) as $top
    | (keys_unsorted - $top) as $bad
    | if ($bad | length) > 0 then "unsupported top-level key: \($bad[0])"
      elif ([.networks, .volumes] | map(select(. != null and (type != "object"))) | length) > 0 then "overlay network/volume declarations must be mappings"
      elif ((.services | type) != "object") then "overlay must declare a services mapping"
      else
        (.services | keys_unsorted) as $names
        | ($names - ["ai-dev"]) as $foreign
        | if ($foreign | length) > 0 then "overlay must not define service: \($foreign[0])"
          elif (($names | index("ai-dev")) == null) then "overlay must define the ai-dev service"
          elif ((.services["ai-dev"] | type) != "object") then "overlay ai-dev service must be a mapping"
          else
            ([.services["ai-dev"] | to_entries[] | . as $e
              | if (["environment","networks","volumes","labels","healthcheck"] | index($e.key)) then empty
                elif (($e.key == "command" or $e.key == "entrypoint") and ($e.value == null)) then empty
                else "unsupported ai-dev field: \($e.key)"
                end] | .[0] // "") as $svc
            | if $svc != "" then $svc
              elif ([.services["ai-dev"].volumes[]? | select((type == "object") and (.type == "bind") and ((.source | type) == "string") and (.source | endswith("/docker.sock")))] | length) > 0
                then "overlay must not mount the Docker socket"
              elif ([.services["ai-dev"].volumes[]? | select((type == "object") and (.type == "bind"))] | length) > 0
                then "overlay must not bind-mount host paths"
              else "ok"
              end
          end
      end
  end
'

if [ -t 1 ]; then
    RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'
    CYAN='\033[0;36m'; BOLD='\033[1m'; NC='\033[0m'
else
    RED=''; GREEN=''; YELLOW=''; CYAN=''; BOLD=''; NC=''
fi

info()  { echo -e "  ${CYAN}ℹ${NC}  $1"; }
ok()    { echo -e "  ${GREEN}✅${NC} $1"; }
warn()  { echo -e "  ${YELLOW}⚠️${NC}  $1"; }
fail()  { echo -e "  ${RED}❌${NC} $1"; exit 1; }
header() {
    echo
    echo -e "${BOLD}========================================${NC}"
    echo -e "${BOLD} $1${NC}"
    echo -e "${BOLD}========================================${NC}"
}

download() {
    local url="$1" dest="$2"
    if command -v curl &>/dev/null; then
        curl -fsSL "$url" -o "$dest"
    elif command -v wget &>/dev/null; then
        wget -qO "$dest" "$url"
    else
        return 1
    fi
}

# V2 Compose invocations always pin the compose file and env file explicitly:
# the names are the Compose defaults (docker-compose.yml/.env), and pinning
# keeps the host script, the Makefile, and the Admin recreate path identical.
# In overlay mode COMPOSE_ARGS carries the staged base + overlay instead of
# the static files below.
dc() {
    if [ "${#COMPOSE_ARGS[@]}" -gt 0 ]; then
        docker compose "${COMPOSE_ARGS[@]}" "$@"
    else
        docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" "$@"
    fi
}

# --- DooD contract -----------------------------------------------------------
# The V2 production stack keeps file-level host bind mounts that the Admin UI
# upgrade path requires (see the docker-compose.yml header). Those binds only
# resolve correctly when `docker compose` runs on the Docker host: a container
# cannot resolve this install directory's host sources, so the host daemon would
# auto-create empty directories and break ai-admin (EISDIR / HTTP 500). Refuse to
# run from inside a container unless explicitly overridden for testing.
inside_container() {
    [ -f /.dockerenv ] && return 0
    [ -f /run/.containerenv ] && return 0
    grep -qaE '(^|[^a-z])(docker|containerd|kubepods|lxc)([^a-z]|$)' /proc/1/cgroup 2>/dev/null && return 0
    return 1
}

require_host() {
    header "0. Verifying Execution Environment"
    if inside_container; then
        if [ "${AI_ENGKIT_SKIP_HOST_CHECK:-0}" = "1" ]; then
            warn "Inside a container with AI_ENGKIT_SKIP_HOST_CHECK=1 — file bind sources may resolve incorrectly under DooD; test use only"
            return 0
        fi
        fail "Running inside a container. Docker-out-of-Docker cannot resolve this install directory's host file bind mounts; Docker would auto-create empty directories and break ai-admin. Run this on the Docker HOST from the install directory: cd <host-install-dir> && ./$(basename "$0")"
    fi
    ok "Running on the Docker host"
}

# --- Lifecycle lock ---------------------------------------------------------
# Admin and ai-dev share ./admin-data-v2/lifecycle as /opt/ai-engkit/lifecycle;
# Admin and startup reconciliation hold a kernel flock on lifecycle.lock there.
# Take the same lock before any compose/file mutation so Admin operations and
# this host script cannot overlap. The kernel releases it if the script dies.
LIFECYCLE_LOCK_FILE=""
release_lifecycle_lock() {
    if [ -n "${LIFECYCLE_LOCK_FILE:-}" ]; then
        rm -f "${LIFECYCLE_LOCK_FILE}.owner" 2>/dev/null || true
        LIFECYCLE_LOCK_FILE=""
    fi
    exec 9<&- 2>/dev/null || true
}

acquire_lifecycle_lock() {
    local lock_file="./${ADMIN_DATA_DIR}/lifecycle/lifecycle.lock" owner=""
    command -v flock >/dev/null 2>&1 || fail "flock is required to serialize lifecycle operations"
    mkdir -p "./${ADMIN_DATA_DIR}/lifecycle" 2>/dev/null || true
    if [ ! -e "$lock_file" ]; then
        ( umask 022; : > "$lock_file" ) 2>/dev/null || true
    fi
    [ -r "$lock_file" ] || fail "Cannot read lifecycle lock file: $lock_file (check ./${ADMIN_DATA_DIR}/lifecycle permissions)"
    exec 9<"$lock_file" || fail "Cannot open lifecycle lock file: $lock_file"
    if ! flock -n 9; then
        if [ -r "${lock_file}.owner" ]; then
            owner="$(cat "${lock_file}.owner" 2>/dev/null || true)"
        fi
        if [ -n "$owner" ]; then
            fail "Lifecycle operation already in progress: $owner"
        fi
        fail "Lifecycle operation already in progress (host lifecycle lock)"
    fi
    LIFECYCLE_LOCK_FILE="$lock_file"
    printf '{"operation":"upgrade-v2.sh","pid":%d,"startedAt":"%s"}\n' "$$" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "${lock_file}.owner" 2>/dev/null || true
    trap release_lifecycle_lock EXIT
}

# File-level bind sources must be regular files on the Docker host. Docker
# auto-creates a missing source as an empty directory, which makes ai-admin read
# a directory at /opt/ai-engkit/.env and fail with EISDIR. Directory-level mounts
# (admin-data-v2/, backups-v2/, extensions/) are intentionally not checked: an
# empty auto-created directory there is harmless.
verify_bind_sources() { # $1 = 1 to also require each file to already exist
    local require_exist="${1:-0}" f
    # Directory traps are checked for both layouts (a legacy .env.v2 left as a
    # directory breaks the old Admin the same way); existence is only required
    # for the currently effective layout ($ENV_FILE/$COMPOSE_FILE), which
    # detect_legacy_layout() points at the legacy names before conversion.
    for f in "$ENV_FILE" "$COMPOSE_FILE" "$LEGACY_ENV_FILE" "$LEGACY_COMPOSE_FILE" "$ADMIN_DATA_DIR/upgrade-base.yml"; do
        if [ -d "$f" ]; then
            fail "$f is a DIRECTORY, not a file (a previous run let Docker auto-create it from a missing bind source). Remove it and re-run: rm -rf '$f'"
        fi
    done
    if [ "$require_exist" = "1" ]; then
        for f in "$ENV_FILE" "$COMPOSE_FILE" "$ADMIN_DATA_DIR/upgrade-base.yml"; do
            [ -e "$f" ] || fail "$f is missing; Docker would auto-create a directory there and break ai-admin (EISDIR). Run install-v2.sh or restore the file first."
            [ -f "$f" ] || fail "$f is not a regular file"
        done
    fi
}

check_system() {
    header "1. Checking System Hardware Specifications"
    [ "${SKIP_SYSTEM_CHECK:-0}" = "1" ] && { warn "SKIP_SYSTEM_CHECK=1, skipping"; return 0; }

    local RAM_KB="" cg_limit warnings=0
    CPU_CORES=$(nproc 2>/dev/null || echo 0)
    if [ -r /sys/fs/cgroup/memory.max ]; then
        cg_limit=$(cat /sys/fs/cgroup/memory.max 2>/dev/null || true)
        [[ "$cg_limit" =~ ^[0-9]+$ ]] && [ "$cg_limit" -lt $((1 << 40)) ] && RAM_KB=$((cg_limit / 1024))
    elif [ -r /sys/fs/cgroup/memory/memory.limit_in_bytes ]; then
        cg_limit=$(cat /sys/fs/cgroup/memory/memory.limit_in_bytes 2>/dev/null || true)
        [[ "$cg_limit" =~ ^[0-9]+$ ]] && [ "$cg_limit" -lt $((1 << 40)) ] && RAM_KB=$((cg_limit / 1024))
    fi
    { [ -z "$RAM_KB" ] || [ "$RAM_KB" -le 0 ]; } 2>/dev/null && RAM_KB=$(awk '/^MemTotal:/ {print $2}' /proc/meminfo 2>/dev/null || true)
    RAM_KB="${RAM_KB:-0}"
    DISK_KB=$(df -Pk / 2>/dev/null | tail -1 | awk '{print $4}')
    DISK_GB=$((DISK_KB / 1024 / 1024))
    RAM_GB_INT=$((RAM_KB / 1024 / 1024))
    echo "  CPU cores: $CPU_CORES  |  RAM: ${RAM_GB_INT} GB  |  Disk: ${DISK_GB} GB"

    [ "$CPU_CORES" -lt 2 ] && fail "Insufficient CPU cores (requires at least 2 cores)"
    [ "$RAM_GB_INT" -lt 2 ] && fail "Insufficient RAM (requires at least 2 GB; 4 GB recommended)"
    [ "$RAM_GB_INT" -lt 4 ] && { warn "RAM below recommended 4 GB — continuing"; warnings=1; }
    [ "$DISK_GB" -lt 5 ] && fail "Insufficient disk space (requires at least 5 GB)"

    [ "$warnings" -eq 1 ] && warn "System meets minimum requirements" || ok "System specifications meet requirements"
}

check_docker() {
    header "2. Checking Docker Environment"
    command -v docker &>/dev/null || fail "Docker not installed"
    docker compose version &>/dev/null || fail "Docker Compose V2 not installed"
    [ -S /var/run/docker.sock ] || fail "Docker socket does not exist"
    docker info &>/dev/null || fail "Cannot connect to Docker daemon"
    command -v curl &>/dev/null || command -v wget &>/dev/null || fail "Missing curl or wget"
    ok "Docker + Compose + daemon ready"
}

# DECISIONS D2: refuse to run outside a V2 install directory, and warn if
# legacy V1 volumes exist on the host (V2 must never read or clobber them).
guard_line() {
    # $1 = 1 to also require bind-source files to already exist (upgrade
    # path). Rollback passes 0: it restores the files from backup first and
    # verifies afterwards, so a broken current state must not fail the guard.
    local require_exist="${1:-1}"
    header "3. Verifying a V2 installation"
    if [ ! -f "$COMPOSE_FILE" ] && [ ! -f "$LEGACY_COMPOSE_FILE" ]; then
        fail "No $COMPOSE_FILE (or legacy $LEGACY_COMPOSE_FILE) in $(pwd). Run this from a V2 install directory, or use install-v2.sh for a fresh install."
    fi
    local v1_vols
    v1_vols=$(docker volume ls --format '{{.Name}}' 2>/dev/null \
        | grep -E '(^|_)(workspace|opencode-data|opencode-config|openchamber-data)$' || true)
    if [ -n "$v1_vols" ]; then
        warn "V1 volumes detected on this host; the V2 line uses disjoint -v2 volumes and never shares state with V1."
    fi
    ok "V2 installation detected ($COMPOSE_FILE)"
    verify_bind_sources "$require_exist"
}

# --- Legacy layout (old repository tryweb/ai-engkit V2) ---------------------
# Old-repo V2 installs use docker-compose.v2.yml + .env.v2 and the image
# ghcr.io/tryweb/ai-engkit:<pin> (e.g. :v2 or :v2.1.1). This script upgrades
# such an install in place: the effective filenames point at the legacy names
# until backup_files() has preserved them, then convert_legacy_layout()
# renames them to the standard names and the normal flow (staging / compose
# download / version migration / merge / recreate) takes over. An install
# that already uses the new repository image is never treated as legacy
# image-wise, so its explicit version pin is preserved as before.
#
# Dual layout exception: a V1 install switched by upgrade.sh --to-v2 keeps
# the V1 standard pair (docker-compose.yml + .env, old image, no project
# name) for rollback next to the V2 .v2 pair. That combination is
# unambiguous (the standard file is V1's, identified by content), so it is
# accepted as-is: COMPOSE_FILE/ENV_FILE point at the .v2 pair, no rename
# conversion runs, and downloaded bases are bind-transformed to the .v2
# source names. Any other standard+legacy combination still refuses.

# True when compose file $1 uses the old repository image (the trailing
# colon deliberately excludes ghcr.io/tryweb/ai-engkit-v2:).
compose_uses_old_image() {
    [ -f "$1" ] && grep -Eq '^[[:space:]]*image:[[:space:]]*"?ghcr\.io/tryweb/ai-engkit:' "$1"
}
# True when compose file $1 pins the Compose project name to v2.
compose_is_v2_project() {
    [ -f "$1" ] && grep -Eq '^[[:space:]]*name:[[:space:]]*"?v2"?[[:space:]]*$' "$1"
}
# True when compose file $1 references either ai-engkit image repository.
compose_mentions_ai_engkit_image() {
    [ -f "$1" ] && grep -Eq '^[[:space:]]*image:[[:space:]]*"?ghcr\.io/tryweb/ai-engkit(-v2)?:' "$1"
}
# True when the standard pair present in this directory is a V1 install:
# old-repository image and no v2 project name. Such files are the V1
# rollback contract in a dual-layout directory and must never be touched.
standard_pair_is_v1() {
    [ -f "$UPSTREAM_COMPOSE_FILE" ] && [ -f ".env" ] \
        && compose_uses_old_image "$UPSTREAM_COMPOSE_FILE" \
        && ! compose_is_v2_project "$UPSTREAM_COMPOSE_FILE"
}
# Rewrite the bind/env sources of an upstream (standard-name) compose base
# in place ($1) to the legacy .v2 source names, for dual-layout installs
# whose on-disk V2 pair keeps those names. The in-container targets
# (/opt/ai-engkit/.env, /opt/ai-engkit/compose.yml) stay exactly as upstream
# defines them, so the Admin mounts line up. Two details keep Admin-initiated
# recreates (which run Compose from inside ai-admin against
# /opt/ai-engkit/compose.yml) from losing ai-dev's env_file:
#   * the env bind is duplicated at the .env.v2 target, because the rewritten
#     env_file path (.env.v2) resolves against /opt/ai-engkit there, where
#     only the .env target existed before; the .env target stays because the
#     Admin code hardcodes /opt/ai-engkit/.env.
#   * env_file becomes required: true (dual detection already guarantees
#     .env.v2 exists on the host), so a missing in-container file fails the
#     recreate loudly instead of silently dropping every env_file variable
#     and crash-looping ai-dev without OPENCHAMBER_UI_PASSWORD.
transform_compose_binds_for_dual_layout() {
    # Returns non-zero on failure so callers can refuse with their own
    # cleanup (e.g. removing a partially staged overlay base).
    local target="$1" tmp
    tmp=$(mktemp) || return 1
    if sed \
        -e 's|^\([[:space:]]*- path:[[:space:]]*\)\.env$|\1.env.v2|' \
        -e 's|^\([[:space:]]*required:[[:space:]]*\)false$|\1true|' \
        -e 's|^\([[:space:]]*- \)\./\.env:/opt/ai-engkit/\.env:\(.*\)$|\1./.env.v2:/opt/ai-engkit/.env:\2\n\1./.env.v2:/opt/ai-engkit/.env.v2:\2|' \
        -e 's|^\([[:space:]]*- \)\./docker-compose\.yml:/opt/ai-engkit/compose\.yml:|\1./docker-compose.v2.yml:/opt/ai-engkit/compose.yml:|' \
        "$target" > "$tmp" && cat "$tmp" > "$target"; then
        rm -f "$tmp"
        return 0
    fi
    rm -f "$tmp"
    return 1
}
detect_legacy_layout() {
    LEGACY_LAYOUT=0
    LEGACY_IMAGE=0
    LEGACY_CONVERTED=0
    DUAL_LAYOUT=0
    local has_std_c=0 has_leg_c=0 has_std_e=0 has_leg_e=0 f
    [ -f "$UPSTREAM_COMPOSE_FILE" ] && has_std_c=1
    [ -f "$LEGACY_COMPOSE_FILE" ] && has_leg_c=1
    [ -f ".env" ] && has_std_e=1
    [ -f "$LEGACY_ENV_FILE" ] && has_leg_e=1
    if [ "$has_leg_c" = "1" ] && [ "$has_leg_e" = "1" ] \
        && [ "$has_std_c" = "1" ] && [ "$has_std_e" = "1" ] \
        && standard_pair_is_v1 \
        && { compose_is_v2_project "$LEGACY_COMPOSE_FILE" || compose_mentions_ai_engkit_image "$LEGACY_COMPOSE_FILE"; }; then
        DUAL_LAYOUT=1
        COMPOSE_FILE="$LEGACY_COMPOSE_FILE"
        ENV_FILE="$LEGACY_ENV_FILE"
        info "Dual layout detected: V1 standard pair ($UPSTREAM_COMPOSE_FILE/.env, kept untouched for rollback) + V2 legacy pair ($LEGACY_COMPOSE_FILE/$LEGACY_ENV_FILE); upgrading the .v2 pair in place under its existing names"
    elif [ "$has_leg_c" = "1" ] || [ "$has_leg_e" = "1" ]; then
        if [ "$has_std_c" = "1" ] || [ "$has_std_e" = "1" ]; then
            fail "Both standard ($UPSTREAM_COMPOSE_FILE/.env) and legacy ($LEGACY_COMPOSE_FILE/$LEGACY_ENV_FILE) layouts are present; refusing to guess which is authoritative. Keep only the layout the running containers were created from (see the com.docker.compose.project.config_files label) and re-run. No files were changed."
        fi
        if [ "$has_leg_c" != "1" ] || [ "$has_leg_e" != "1" ]; then
            fail "Incomplete legacy layout: $LEGACY_COMPOSE_FILE and $LEGACY_ENV_FILE must both exist (found compose=$has_leg_c env=$has_leg_e). Restore the missing file from your backup and re-run. No files were changed."
        fi
        LEGACY_LAYOUT=1
        COMPOSE_FILE="$LEGACY_COMPOSE_FILE"
        ENV_FILE="$LEGACY_ENV_FILE"
        info "Legacy V2 layout detected ($LEGACY_COMPOSE_FILE + $LEGACY_ENV_FILE); it will be backed up, converted to $UPSTREAM_COMPOSE_FILE + .env, and upgraded"
    fi
    # Old-image scan: in a dual layout the standard file is V1's and always
    # matches the old-image pattern, so only the V2 pair (and the staged
    # base) may contribute. Everywhere else the standard file counts too.
    if [ "$DUAL_LAYOUT" = "1" ]; then
        for f in "$LEGACY_COMPOSE_FILE" "./$ADMIN_DATA_DIR/upgrade-base.yml"; do
            if compose_uses_old_image "$f"; then LEGACY_IMAGE=1; fi
        done
    elif [ "$has_leg_c" = "1" ]; then
        for f in "$LEGACY_COMPOSE_FILE" "./$ADMIN_DATA_DIR/upgrade-base.yml"; do
            if compose_uses_old_image "$f"; then LEGACY_IMAGE=1; fi
        done
    else
        for f in "$UPSTREAM_COMPOSE_FILE" "$LEGACY_COMPOSE_FILE" "./$ADMIN_DATA_DIR/upgrade-base.yml"; do
            if compose_uses_old_image "$f"; then LEGACY_IMAGE=1; fi
        done
    fi
    if [ "$LEGACY_IMAGE" = "1" ]; then
        info "Old-repository image ghcr.io/tryweb/ai-engkit detected; AI_ENGKIT_VERSION will be migrated to latest"
    fi
}

convert_legacy_layout() { # $1 = backup dir created by backup_files()
    local backup_dir="$1"
    [ "$LEGACY_LAYOUT" = "1" ] || return 0
    header "Converting legacy layout to standard names"
    # Manifest in the backup: rollback uses it (or the legacy filenames in the
    # backup) to restore the old filenames for an old-image recreate.
    {
        printf 'legacy_compose=%s\n' "$LEGACY_COMPOSE_FILE"
        printf 'legacy_env=%s\n' "$LEGACY_ENV_FILE"
        printf 'standard_compose=%s\n' "$UPSTREAM_COMPOSE_FILE"
        printf 'standard_env=%s\n' ".env"
        printf 'legacy_image=%s\n' "$LEGACY_IMAGE"
    } > "${backup_dir}/legacy-layout.txt"
    chmod 600 "${backup_dir}/legacy-layout.txt"
    local tmp
    tmp="${LEGACY_COMPOSE_FILE}.legacy-tmp.$$"
    if ! cp "$LEGACY_COMPOSE_FILE" "$tmp" || ! cmp -s "$LEGACY_COMPOSE_FILE" "$tmp"; then
        rm -f "$tmp"
        fail "Cannot stage $LEGACY_COMPOSE_FILE for conversion. Restore it from ${backup_dir}/${LEGACY_COMPOSE_FILE} and re-run; no services were changed."
    fi
    chmod 644 "$tmp"; chown 1000:1000 "$tmp" 2>/dev/null || true
    mv "$tmp" "./$UPSTREAM_COMPOSE_FILE" || fail "Cannot install $UPSTREAM_COMPOSE_FILE. Restore: cp ${backup_dir}/${LEGACY_COMPOSE_FILE} ${LEGACY_COMPOSE_FILE}"
    tmp="${LEGACY_ENV_FILE}.legacy-tmp.$$"
    if ! cp "$LEGACY_ENV_FILE" "$tmp" || ! cmp -s "$LEGACY_ENV_FILE" "$tmp"; then
        rm -f "$tmp"
        fail "Cannot stage $LEGACY_ENV_FILE for conversion. Restore it from ${backup_dir}/${LEGACY_ENV_FILE} and re-run; no services were changed."
    fi
    chmod 600 "$tmp"; chown 1000:1000 "$tmp" 2>/dev/null || true
    mv "$tmp" "./.env" || fail "Cannot install .env. Restore: cp ${backup_dir}/${LEGACY_ENV_FILE} ${LEGACY_ENV_FILE}"
    rm -f "$LEGACY_COMPOSE_FILE" "$LEGACY_ENV_FILE"
    COMPOSE_FILE="$UPSTREAM_COMPOSE_FILE"
    ENV_FILE=".env"
    LEGACY_LAYOUT=0
    LEGACY_CONVERTED=1
    ok "Legacy layout converted to $UPSTREAM_COMPOSE_FILE + .env (originals preserved in ${backup_dir})"
}

refresh_compose_from_staged() {
    # Overlay-mode legacy conversion: the staged (new) base replaces the
    # converted legacy compose so no old-repository image reference remains
    # in an active host file. Dual layout: the staged base (already
    # bind-transformed at download) refreshes the .v2 host file instead;
    # the V1 standard file is never the target. Non-legacy overlay runs
    # never call this.
    if [ "$DUAL_LAYOUT" = "1" ]; then
        cp "./$ADMIN_DATA_DIR/upgrade-base.yml" "./$LEGACY_COMPOSE_FILE" \
            || fail "Cannot refresh $LEGACY_COMPOSE_FILE from the staged base in the dual layout; the staged base remains authoritative for this upgrade"
        chmod 644 "./$LEGACY_COMPOSE_FILE"
        chown 1000:1000 "./$LEGACY_COMPOSE_FILE" 2>/dev/null || true
        ok "$LEGACY_COMPOSE_FILE refreshed from the staged new-repository base (dual layout)"
        return 0
    fi
    cp "./$ADMIN_DATA_DIR/upgrade-base.yml" "./$UPSTREAM_COMPOSE_FILE" \
        || fail "Cannot refresh $UPSTREAM_COMPOSE_FILE from the staged base; the staged base remains authoritative for this upgrade"
    chmod 644 "./$UPSTREAM_COMPOSE_FILE"
    chown 1000:1000 "./$UPSTREAM_COMPOSE_FILE" 2>/dev/null || true
    ok "$UPSTREAM_COMPOSE_FILE refreshed from the staged new-repository base"
}

# --- Domain overlay: detect, resolve, validate, stage, switch ---
# Mirrors V1's upgrade.sh host flow and the Admin resolver
# (src/admin/lib/compose-overlay.ts). Detects AI_ENGKIT_COMPOSE_OVERLAY in
# $ENV_FILE; refuse-before-change on every failure (bad ref, missing jq,
# unparseable overlay, allowlist violation, unrenderable merge, missing
# Admin mounts in the target base).

detect_overlay_configuration() {
    OVERLAY_ACTIVE=0
    OVERLAY_REF=""
    [ -f "$ENV_FILE" ] || return 0
    local line value
    while IFS= read -r line || [ -n "$line" ]; do
        line="${line#"${line%%[![:space:]]*}"}"
        case "$line" in
            AI_ENGKIT_COMPOSE_OVERLAY=*) value="${line#AI_ENGKIT_COMPOSE_OVERLAY=}" ;;
            "export "*AI_ENGKIT_COMPOSE_OVERLAY=*)
                value="${line#export }"
                value="${value#AI_ENGKIT_COMPOSE_OVERLAY=}"
                ;;
            *) continue ;;
        esac
        case "$value" in
            \"*\") value="${value#\"}"; value="${value%\"}" ;;
            \'*\') value="${value#\'}"; value="${value%\'}" ;;
        esac
        value="${value#"${value%%[![:space:]]*}"}"
        value="${value%"${value##*[![:space:]]}"}"
        if [ -n "$value" ]; then
            OVERLAY_ACTIVE=1
            OVERLAY_REF="$value"
        fi
    done < "$ENV_FILE"
}

require_jq_for_overlay() {
    [ "$OVERLAY_ACTIVE" = "1" ] || return 0
    if ! command -v jq >/dev/null 2>&1; then
        fail "jq is required to validate the domain Compose overlay declared by AI_ENGKIT_COMPOSE_OVERLAY.
   Install jq on the host (for example: apt-get install jq) and re-run upgrade-v2.sh.
   No files were changed."
    fi
}

canonicalize_path() {
    local path="$1"
    if command -v realpath >/dev/null 2>&1; then
        realpath "$path" 2>/dev/null && return 0
    fi
    if readlink -f "$path" >/dev/null 2>&1; then
        readlink -f "$path" && return 0
    fi
    local dir base dir_real
    dir="$(dirname "$path")"
    base="$(basename "$path")"
    dir_real="$(cd "$dir" 2>/dev/null && pwd -P)" || return 1
    printf '%s/%s\n' "$dir_real" "$base"
}

overlay_resolve_host_path() {
    local ref="$OVERLAY_REF" candidate
    case "$ref" in
        /opt/ai-engkit/extensions/*) candidate="./extensions/${ref#/opt/ai-engkit/extensions/}" ;;
        /*) fail "AI_ENGKIT_COMPOSE_OVERLAY must resolve beneath ./extensions (got ${ref})" ;;
        *) candidate="./extensions/${ref}" ;;
    esac

    [ -d "./extensions" ] || fail "./extensions is missing; create it and place the overlay before upgrading"

    local canonical extensions_real
    canonical="$(canonicalize_path "$candidate")" \
        || fail "AI_ENGKIT_COMPOSE_OVERLAY could not be resolved (got ${ref})"
    extensions_real="$(canonicalize_path "./extensions")" \
        || fail "./extensions could not be resolved"

    case "$canonical" in
        "${extensions_real}"/*) : ;;
        *) fail "AI_ENGKIT_COMPOSE_OVERLAY must resolve beneath ./extensions (got ${ref})" ;;
    esac

    [ -f "$canonical" ] || fail "AI_ENGKIT_COMPOSE_OVERLAY is not a regular file: ${ref}"
    [ -r "$canonical" ] || fail "AI_ENGKIT_COMPOSE_OVERLAY is not readable: ${ref}"
    OVERLAY_HOST="$canonical"
}

overlay_assert_allowlist() {
    local json="$1" result
    result="$(printf '%s' "$json" | jq -r "$OVERLAY_ALLOWLIST_JQ" 2>/dev/null)" || result=""
    if [ "$result" != "ok" ]; then
        OVERLAY_VALIDATION_ERROR="${result:-overlay config could not be parsed}"
        return 1
    fi
    return 0
}

overlay_staging_fail() {
    [ -n "$OVERLAY_STAGING_BASE" ] && rm -f "$OVERLAY_STAGING_BASE"
    fail "$1"
}

overlay_download_staging() {
    header "4. Staging Overlay-Aware Upgrade"

    mkdir -p "./$ADMIN_DATA_DIR"
    OVERLAY_STAGING_BASE="./${ADMIN_DATA_DIR}/upgrade-base.yml.staging"
    echo "  Downloading upstream base to ${OVERLAY_STAGING_BASE}..."
    if ! download "$REPO_URL/$UPSTREAM_COMPOSE_FILE" "$OVERLAY_STAGING_BASE" || [ ! -s "$OVERLAY_STAGING_BASE" ]; then
        overlay_staging_fail "Failed to download $UPSTREAM_COMPOSE_FILE, please check network connection"
    fi
    # Dual layout: the staged base must keep the .v2 bind sources, because
    # its relative binds resolve against this directory, where ./.env and
    # ./docker-compose.yml belong to the V1 install, not to V2.
    if [ "$DUAL_LAYOUT" = "1" ]; then
        if ! transform_compose_binds_for_dual_layout "$OVERLAY_STAGING_BASE"; then
            overlay_staging_fail "Failed to transform downloaded base binds for the dual layout"
        fi
    fi

    local project_dir
    project_dir="$(pwd)"

    echo "  Validating overlay-only configuration..."
    local overlay_json
    if ! overlay_json="$(docker compose --project-directory "$project_dir" -f "$OVERLAY_HOST" config --no-consistency --format json 2>/dev/null)"; then
        overlay_staging_fail "Overlay validation failed: docker compose could not render ${OVERLAY_REF}"
    fi
    if ! overlay_assert_allowlist "$overlay_json"; then
        overlay_staging_fail "Overlay validation failed: ${OVERLAY_VALIDATION_ERROR}"
    fi

    echo "  Validating effective base+overlay configuration..."
    local merged_json
    if ! merged_json="$(docker compose --project-directory "$project_dir" -f "$OVERLAY_STAGING_BASE" -f "$OVERLAY_HOST" config --format json 2>/dev/null)"; then
        overlay_staging_fail "Effective base+overlay validation failed: docker compose could not render the merged configuration"
    fi
    printf '%s' "$merged_json" | jq -e '.services["ai-dev"] != null' >/dev/null 2>&1 \
        || overlay_staging_fail "Effective base+overlay configuration has no ai-dev service"

    # The new base must carry the Admin mounts that make the overlay visible to
    # a future Admin-managed upgrade; otherwise this bootstrap would not stick.
    printf '%s' "$merged_json" | jq -e '[.services["ai-admin"].volumes[]?.target] | index("/opt/ai-engkit/extensions") != null' >/dev/null 2>&1 \
        || overlay_staging_fail "Target base is missing the ai-admin ./extensions mount required for overlay-aware upgrades"
    printf '%s' "$merged_json" | jq -e '[.services["ai-admin"].volumes[]?.target] | index("/opt/ai-engkit/compose-upgrade-base.yml") != null' >/dev/null 2>&1 \
        || overlay_staging_fail "Target base is missing the ai-admin ./admin-data-v2/upgrade-base.yml mount required for overlay-aware upgrades"

    ok "Overlay ${OVERLAY_REF} validated and target base mounts verified"
}

overlay_switch_base() {
    mv "$OVERLAY_STAGING_BASE" "./${ADMIN_DATA_DIR}/upgrade-base.yml"
    chmod 600 "./${ADMIN_DATA_DIR}/upgrade-base.yml"
    chown 1000:1000 "./${ADMIN_DATA_DIR}/upgrade-base.yml" 2>/dev/null || true
    COMPOSE_ARGS=(--env-file "$ENV_FILE" --project-directory "$(pwd)" -f "./${ADMIN_DATA_DIR}/upgrade-base.yml" -f "$OVERLAY_HOST")
    ok "Effective base switched to ./${ADMIN_DATA_DIR}/upgrade-base.yml + ${OVERLAY_REF}"
}

backup_files() {
    header "4. Backing Up Configuration"
    local backup_dir="${BACKUP_PREFIX}${TIMESTAMP}"
    mkdir -p "$backup_dir"; chmod 700 "$backup_dir"
    for f in "$COMPOSE_FILE" "$ENV_FILE"; do
        if [ -f "$f" ]; then
            cp "$f" "${backup_dir}/${f}"; chmod 600 "${backup_dir}/${f}"
            ok "${f} → ${backup_dir}/${f}"
        else
            info "${f} does not exist, skipping"
        fi
    done
    if [ -s "./${ADMIN_DATA_DIR}/upgrade-base.yml" ]; then
        cp "./${ADMIN_DATA_DIR}/upgrade-base.yml" "${backup_dir}/compose-upgrade-base.yml"; chmod 600 "${backup_dir}/compose-upgrade-base.yml"
        ok "compose-upgrade-base.yml backed up"
    fi
    if [ "$OVERLAY_ACTIVE" = "1" ]; then
        if [ -n "$OVERLAY_HOST" ] && [ -f "$OVERLAY_HOST" ]; then
            local overlay_dir="${backup_dir}/overlay" overlay_name
            overlay_name="$(basename "$OVERLAY_HOST")"
            mkdir -p "$overlay_dir"
            chmod 700 "$overlay_dir"
            cp "$OVERLAY_HOST" "${overlay_dir}/${overlay_name}"
            chmod 600 "${overlay_dir}/${overlay_name}"
            printf '%s\n%s\n' "$OVERLAY_REF" "$OVERLAY_HOST" > "${backup_dir}/overlay-reference.txt"
            chmod 600 "${backup_dir}/overlay-reference.txt"
            ok "overlay ${OVERLAY_REF} → ${backup_dir}/overlay/"
        fi
    fi
    local dev_ref
    dev_ref=$(dc ps -q ai-dev 2>/dev/null | head -1 || true)
    if [ -n "$dev_ref" ] && docker cp "${dev_ref}:/home/devuser/.config/openchamber/settings.json" "${backup_dir}/openchamber-settings.json" 2>/dev/null; then
        ok "OpenChamber settings backed up"
    fi
    # Snapshot opencode.db with an online backup (WAL-safe): a raw cp of the
    # live main file while opencode writes would be inconsistent, and a V2
    # binary may migrate the schema in place — without this snapshot a
    # rollback could boot an old binary on a migrated database.
    local db_tmp="opencode.db.backup.${TIMESTAMP}"
    if [ -n "$dev_ref" ] \
        && docker exec "$dev_ref" test -f "$OPENCODE_DB_PATH" >/dev/null 2>&1 \
        && docker exec "$dev_ref" sqlite3 "$OPENCODE_DB_PATH" ".backup '/tmp/${db_tmp}'" >/dev/null 2>&1 \
        && docker cp "${dev_ref}:/tmp/${db_tmp}" "${backup_dir}/opencode.db" >/dev/null 2>&1; then
        chmod 600 "${backup_dir}/opencode.db"
        ok "opencode.db backed up (online snapshot)"
    else
        info "opencode.db snapshot skipped (ai-dev not running or sqlite3 unavailable)"
    fi
    docker exec "$dev_ref" rm -f "/tmp/${db_tmp}" >/dev/null 2>&1 || true
    echo "$backup_dir"
}

update_compose() {
    header "5. Updating $COMPOSE_FILE"
    echo "  Downloading latest $UPSTREAM_COMPOSE_FILE..."
    if download "$REPO_URL/$UPSTREAM_COMPOSE_FILE" "${COMPOSE_FILE}.new" && [ -s "${COMPOSE_FILE}.new" ]; then
        # Dual layout: the downloaded standard-name base must bind the .v2
        # pair, not the V1 standard pair sharing this directory.
        if [ "$DUAL_LAYOUT" = "1" ] && ! transform_compose_binds_for_dual_layout "${COMPOSE_FILE}.new"; then
            rm -f "${COMPOSE_FILE}.new"
            fail "Failed to transform downloaded compose binds for the dual layout; $COMPOSE_FILE unchanged"
        fi
        mv "${COMPOSE_FILE}.new" "$COMPOSE_FILE"
        ok "$COMPOSE_FILE updated"
    else
        rm -f "${COMPOSE_FILE}.new"
        fail "Failed to download $COMPOSE_FILE, please check network connection"
    fi
}

VERSION_MIGRATE=0
LEGACY_IMAGE=0
preflight_version_migration() {
    local file="$ENV_FILE" line raw value key count=0
    VERSION_MIGRATE=0
    if [ "${AI_ENGKIT_VERSION+x}" = x ]; then
        fail "AI_ENGKIT_VERSION is exported in the shell and overrides $ENV_FILE; unset it before upgrading (current value is not changed)"
    fi
    [ -f "$file" ] || return 0
    while IFS= read -r line || [ -n "$line" ]; do
        line="${line#"${line%%[![:space:]]*}"}"
        case "$line" in \#*|'') continue ;; esac
        case "$line" in export[[:space:]]*) line="${line#export}"; line="${line#"${line%%[![:space:]]*}"}" ;; esac
        key="${line%%=*}"
        key="${key%"${key##*[![:space:]]}"}"
        if [ "$key" = "AI_ENGKIT_VERSION" ]; then
            raw="${line#*=}"
            raw="${raw#"${raw%%[![:space:]]*}"}"
            # Inline comments are only unambiguous when whitespace separates
            # the comment; quoted values are handled as a whole.
            case "$raw" in
                \"*\"|\'*\') ;;
                *[[:space:]]\#*) raw="${raw%%[[:space:]]\#*}"; raw="${raw%"${raw##*[![:space:]]}"}" ;;
                *[\$\`\\]*) fail "Interpolated AI_ENGKIT_VERSION in $file is ambiguous; resolve it to a literal tag before upgrading" ;;
            esac
            raw="${raw%"${raw##*[![:space:]]}"}"
            case "$raw" in
                \"*\") value="${raw:1:${#raw}-2}" ;;
                \'*\') value="${raw:1:${#raw}-2}" ;;
                \"*|\'*) fail "Ambiguous AI_ENGKIT_VERSION assignment in $file; refusing upgrade" ;;
                *[[:space:]]*) fail "Ambiguous AI_ENGKIT_VERSION assignment in $file; refusing upgrade" ;;
                *) value="$raw" ;;
            esac
            count=$((count + 1))
            [ "$count" -eq 1 ] || fail "Multiple AI_ENGKIT_VERSION assignments in $file; refusing upgrade"
            case "$value" in *[\$\`\{\}\\]*) fail "Interpolated AI_ENGKIT_VERSION in $file is ambiguous; resolve it to a literal tag before upgrading" ;; esac
            # Legacy channel (v2) always migrates. An old-repository image
            # (LEGACY_IMAGE=1) migrates any explicit pin (e.g. v2.1.1) too,
            # because the new repository does not publish the old pin series
            # under the old name; a new-repository explicit pin is preserved.
            if [ "$value" = "v2" ] || [ "${LEGACY_IMAGE:-0}" = "1" ]; then VERSION_MIGRATE=1; fi
        fi
    done < "$file"
}

apply_version_migration() {
    [ "$VERSION_MIGRATE" = "1" ] || return 0
    local file="$ENV_FILE" tmp
    tmp=$(mktemp "${file}.XXXXXX") || fail "Cannot stage $file version migration"
    chmod 600 "$tmp"
    awk '
      /^[[:space:]]*(export[[:space:]]+)?AI_ENGKIT_VERSION[[:space:]]*=/ {
        prefix=$0
        sub(/^[[:space:]]*/, "", prefix)
        if (prefix ~ /^export[[:space:]]+/) prefix="export "
        else prefix=""
        key=$0
        sub(/^[[:space:]]*/, "", key)
        sub(/^export[[:space:]]+/, "", key)
        sub(/[[:space:]]*=.*/, "", key)
        if (key != "AI_ENGKIT_VERSION") { print; next }
        count++
        print prefix "AI_ENGKIT_VERSION=latest"
        next
      }
      { print }
      END { if (count != 1) exit 42 }
    ' "$file" > "$tmp" || { rm -f "$tmp"; fail "Cannot prepare $file version migration"; }
    if ! cat "$tmp" > "$file"; then
        rm -f "$tmp"
        local restore_src="${1:-}/$ENV_FILE"
        [ -f "$restore_src" ] || restore_src="${1:-}/${LEGACY_ENV_FILE:-.env.v2}"
        if [ -n "${1:-}" ] && [ -f "$restore_src" ] && cat "$restore_src" > "$file"; then
            fail "Cannot write $file version migration; restored the original from $1"
        fi
        fail "Cannot write $file version migration or restore its backup; restore ${1:-backup}/$ENV_FILE (or ${LEGACY_ENV_FILE:-.env.v2} for a legacy backup) before continuing"
    fi
    rm -f "$tmp"
    ok "Migrated AI_ENGKIT_VERSION to latest in $file"
}

merge_env() {
    header "6. Merging $ENV_FILE Settings"
    if [ ! -f "$ENV_FILE" ]; then
        warn "$ENV_FILE does not exist, downloading from upstream"
        download "$REPO_URL/$ENV_EXAMPLE" "$ENV_FILE" || { rm -f "$ENV_FILE"; fail "Failed to download $ENV_EXAMPLE"; }
        ok "$ENV_FILE created from $ENV_EXAMPLE — edit it to set passwords"
        chmod 600 "$ENV_FILE"
        return 0
    fi
    local tmp_example added=0 line key
    tmp_example=$(mktemp)
    if ! download "$REPO_URL/$ENV_EXAMPLE" "$tmp_example"; then
        rm -f "$tmp_example"; warn "Failed to download $ENV_EXAMPLE, skipping env merge"; return 0
    fi
    while IFS= read -r line; do
        case "$line" in ''|\#*) continue ;; esac
        key="${line%%=*}"
        [ -z "$key" ] && continue
        if ! grep -qE "^(export[[:space:]]+)?${key}=" "$ENV_FILE" 2>/dev/null; then
            echo "$line" >> "$ENV_FILE"
            ok "➕ ${key} added to $ENV_FILE"
            added=$((added + 1))
        fi
    done < "$tmp_example"
    rm -f "$tmp_example"
    [ "$added" -gt 0 ] && ok "Merged $added new settings" || ok "$ENV_FILE already has all settings"
}

# Loud (but non-blocking) warning when a password in $ENV_FILE is still the
# known .env.example default. Existing installs keep their .env across
# upgrades (merge-only), so nothing else would ever surface this.
warn_default_passwords() {
    local key value
    for key in OPENCODE_SERVER_PASSWORD OPENCHAMBER_UI_PASSWORD; do
        value=$(grep -E "^${key}=" "$ENV_FILE" 2>/dev/null | tail -1 | cut -d= -f2- || true)
        case "$value" in
            \"*\") value="${value:1:${#value}-2}" ;;
            \'*\') value="${value:1:${#value}-2}" ;;
        esac
        case "$key:$value" in
            OPENCODE_SERVER_PASSWORD:devonly|OPENCHAMBER_UI_PASSWORD:chamber)
                warn "${key} is still the known example default in ${ENV_FILE}; change it before exposing the services (edit ${ENV_FILE} and recreate)" ;;
        esac
    done
}

# Poll both services until their Compose healthchecks report healthy (a
# running process is not proof OpenChamber/Admin finished starting).
# ai-dev's start_period (180s) covers entrypoint package installs that run
# before OpenChamber listens, so the budget is 150 tries x 2s. Timeout warns
# instead of failing, matching the previous running-count behavior. A
# service with no healthcheck at all (rollback to a compose that predates
# it, or an overlay disabling it) falls back to "running" for that service
# instead of polling to timeout.
wait_healthy() {
    local i svc ref status all_healthy found
    local tries=150
    for i in $(seq 1 "$tries"); do
        all_healthy=1; found=0
        for svc in ai-dev ai-admin; do
            ref=$(dc ps -q "$svc" 2>/dev/null | head -1 || true)
            [ -n "$ref" ] || { all_healthy=0; continue; }
            found=1
            status=$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}no-healthcheck{{end}}' "$ref" 2>/dev/null || true)
            case "$status" in
                healthy) ;;
                no-healthcheck)
                    [ "$(docker inspect -f '{{.State.Status}}' "$ref" 2>/dev/null || true)" = "running" ] || all_healthy=0 ;;
                *) all_healthy=0 ;;
            esac
        done
        if [ "$found" = 1 ] && [ "$all_healthy" = 1 ]; then
            ok "V2 services healthy"; return 0
        fi
        [ "$i" -lt "$tries" ] && sleep 2
    done
    warn "Services did not report healthy within $((tries * 2))s; check 'docker compose ps'"
}

apply() {
    header "7. Pulling and Recreating"
    if [ "$OVERLAY_ACTIVE" = "1" ]; then
        echo "  docker compose (base + ${OVERLAY_REF}) pull"
    else
        echo "  docker compose --env-file $ENV_FILE -f $COMPOSE_FILE pull"
    fi
    dc pull || fail "docker compose pull failed"
    if [ "$OVERLAY_ACTIVE" = "1" ]; then
        # Service-scoped recreate: the overlay may only extend ai-dev, so only
        # ai-admin + ai-dev are recreated (never start extra services).
        echo "  docker compose (base + ${OVERLAY_REF}) up -d --force-recreate ai-admin ai-dev"
        dc up -d --force-recreate ai-admin ai-dev || fail "Container startup failed; check 'docker compose ps'"
    else
        echo "  docker compose ... up -d --force-recreate"
        dc up -d --force-recreate || fail "Container startup failed; check 'docker compose ps'"
    fi

    wait_healthy
}

# One-click rollback to a previous backup (created by backup_files).
# Snapshots the current (possibly broken) state first, so rollback never
# destroys evidence. Usage: upgrade-v2.sh --rollback [backup-dir]
# (backup-dir defaults to the latest backup_v2_* directory).
rollback() {
    header "4. Restoring Backup"
    local backup_dir="${1:-}"
    if [ -z "$backup_dir" ]; then
        backup_dir=$(find . -maxdepth 1 -type d -name "${BACKUP_PREFIX}*" 2>/dev/null | sort | tail -1 || true)
        [ -n "$backup_dir" ] || fail "No ${BACKUP_PREFIX}* backup directory found; pass one explicitly: $0 --rollback <backup-dir>"
        info "Using latest backup: $backup_dir"
    fi
    [ -d "$backup_dir" ] || fail "Backup directory not found: $backup_dir"

    # Snapshot current state before touching anything (best-effort overlay
    # awareness: a broken overlay ref must not block the rollback itself).
    detect_overlay_configuration
    if [ "$OVERLAY_ACTIVE" = "1" ]; then
        # Probe in a subshell: overlay_resolve_host_path exits the script on
        # failure, which must not block the rollback itself.
        if (overlay_resolve_host_path) 2>/dev/null; then
            overlay_resolve_host_path 2>/dev/null
        else
            info "Current overlay ref did not resolve; snapshotting base files only"
            OVERLAY_ACTIVE=0
            OVERLAY_REF=""
        fi
    fi
    local snap
    snap=$(backup_files | tail -1)
    info "Pre-rollback snapshot: $snap"
    # The backup being restored determines the overlay state from here on.
    OVERLAY_ACTIVE=0
    OVERLAY_REF=""
    OVERLAY_HOST=""

    # Legacy backup (originals stored under the old filenames): restore those
    # names — the old image's Admin bind mounts expect .env.v2 /
    # docker-compose.v2.yml — and remove the standard-name files the
    # conversion created, so no ambiguous standard+legacy pair remains. The
    # generic restore below then copies backup/<legacy> onto the legacy names.
    # Dual-layout exception: when the standard pair still present belongs to
    # a coexisting V1 install (old image, no v2 project name), those files
    # are V1's rollback contract, NOT conversion output — leave them alone.
    if [ -f "${backup_dir}/${LEGACY_ENV_FILE}" ] && [ -f "${backup_dir}/${LEGACY_COMPOSE_FILE}" ]; then
        info "Legacy-layout backup detected; restoring $LEGACY_COMPOSE_FILE/$LEGACY_ENV_FILE names"
        if standard_pair_is_v1 && { compose_is_v2_project "${backup_dir}/${LEGACY_COMPOSE_FILE}" || compose_mentions_ai_engkit_image "${backup_dir}/${LEGACY_COMPOSE_FILE}"; }; then
            DUAL_LAYOUT=1
            info "Dual layout: keeping V1 standard pair ($UPSTREAM_COMPOSE_FILE/.env) untouched for V1 rollback"
        else
            if [ "$COMPOSE_FILE" != "$LEGACY_COMPOSE_FILE" ]; then rm -f "$COMPOSE_FILE"; fi
            if [ "$ENV_FILE" != "$LEGACY_ENV_FILE" ]; then rm -f "$ENV_FILE"; fi
        fi
        COMPOSE_FILE="$LEGACY_COMPOSE_FILE"
        ENV_FILE="$LEGACY_ENV_FILE"
        LEGACY_LAYOUT=1
    fi

    local restored=0
    if [ -f "${backup_dir}/${COMPOSE_FILE}" ]; then
        cp "${backup_dir}/${COMPOSE_FILE}" "$COMPOSE_FILE"
        ok "${backup_dir}/${COMPOSE_FILE} → ${COMPOSE_FILE}"
        restored=$((restored + 1))
    else
        warn "Backup has no ${COMPOSE_FILE}; keeping current file"
    fi
    if [ -f "${backup_dir}/${ENV_FILE}" ]; then
        cp "${backup_dir}/${ENV_FILE}" "$ENV_FILE"; chmod 600 "$ENV_FILE"
        ok "${backup_dir}/${ENV_FILE} → ${ENV_FILE}"
        restored=$((restored + 1))
    else
        warn "Backup has no ${ENV_FILE}; keeping current file"
    fi
    if [ -f "${backup_dir}/compose-upgrade-base.yml" ]; then
        mkdir -p "$ADMIN_DATA_DIR"
        cp "${backup_dir}/compose-upgrade-base.yml" "./${ADMIN_DATA_DIR}/upgrade-base.yml"
        ok "compose-upgrade-base.yml → ./${ADMIN_DATA_DIR}/upgrade-base.yml"
        restored=$((restored + 1))
    fi
    # Overlay installs: restore the overlay file to its recorded host path so
    # the effective base+overlay configuration comes back as a whole.
    if [ -f "${backup_dir}/overlay-reference.txt" ]; then
        local ref_path host_path overlay_name
        ref_path="$(sed -n '1p' "${backup_dir}/overlay-reference.txt")"
        host_path="$(sed -n '2p' "${backup_dir}/overlay-reference.txt")"
        overlay_name="$(basename "$host_path")"
        if [ -f "${backup_dir}/overlay/${overlay_name}" ] && [ -n "$host_path" ]; then
            mkdir -p "$(dirname "$host_path")"
            cp "${backup_dir}/overlay/${overlay_name}" "$host_path"
            chmod 600 "$host_path"
            ok "overlay ${ref_path} → ${host_path}"
            restored=$((restored + 1))
            OVERLAY_ACTIVE=1
            OVERLAY_REF="$ref_path"
            OVERLAY_HOST="$host_path"
        else
            warn "Backup references overlay ${ref_path} but the file is missing; restoring base only"
        fi
    fi
    [ "$restored" -gt 0 ] || fail "Backup $backup_dir holds nothing restorable"
    verify_bind_sources 1

    if [ "$OVERLAY_ACTIVE" = "1" ]; then
        COMPOSE_ARGS=(--env-file "$ENV_FILE" --project-directory "$(pwd)" -f "./${ADMIN_DATA_DIR}/upgrade-base.yml" -f "$OVERLAY_HOST")
        info "Recreating with base + overlay ${OVERLAY_REF}"
    fi

    # Restore the database snapshot: the new image may have migrated the
    # schema in place, and the restored (old) binary must boot the schema it
    # understands. ai-dev is stopped so there is no writer; the helper
    # container shares ai-dev's volumes, so no host bind mounts are needed.
    # The file is swapped atomically (cp + mv) and stale WAL/SHM sidecars
    # are removed so they can never shadow the restored main file.
    if [ -f "${backup_dir}/opencode.db" ]; then
        local rb_ref rb_vol rb_img
        rb_ref=$(dc ps -q ai-dev 2>/dev/null | head -1 || true)
        if [ -z "$rb_ref" ]; then
            warn "ai-dev container not found; skipping opencode.db restore (volume data left untouched)"
        else
            dc stop ai-dev >/dev/null 2>&1 || true
            rb_img=$(docker inspect -f '{{.Config.Image}}' "$rb_ref" 2>/dev/null || true)
            rb_vol=$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/home/devuser/.local/share/opencode"}}{{.Name}}{{end}}{{end}}' "$rb_ref" 2>/dev/null || true)
            if [ -z "$rb_img" ] || [ -z "$rb_vol" ]; then
                warn "opencode.db volume or image not resolvable; skipping db restore (volume data left untouched)"
            elif docker run --rm --volumes-from "$rb_ref" -v "$(pwd)/${backup_dir}:/backup:ro" "$rb_img" \
                sh -c 'cp /backup/opencode.db /home/devuser/.local/share/opencode/opencode.db.new && mv /home/devuser/.local/share/opencode/opencode.db.new /home/devuser/.local/share/opencode/opencode.db && rm -f /home/devuser/.local/share/opencode/opencode.db-wal /home/devuser/.local/share/opencode/opencode.db-shm' >/dev/null 2>&1; then
                ok "opencode.db restored from backup (stale WAL/SHM cleared)"
            else
                fail "opencode.db restore failed; pre-rollback state is preserved in $snap"
            fi
        fi
    else
        info "No opencode.db in backup; volume database left untouched"
    fi

    header "5. Recreating Services From Backup"
    if [ "$OVERLAY_ACTIVE" = "1" ]; then
        dc up -d --force-recreate ai-admin ai-dev || fail "Container startup failed; pre-rollback state is preserved in $snap"
    else
        dc up -d --force-recreate || fail "Container startup failed; pre-rollback state is preserved in $snap"
    fi
    wait_healthy

    # Best-effort OpenChamber settings restore (read at container startup, so
    # the service restarts to pick the restored file up).
    local dev_ref
    dev_ref=$(dc ps -q ai-dev 2>/dev/null | head -1 || true)
    if [ -f "${backup_dir}/openchamber-settings.json" ] && [ -n "$dev_ref" ]; then
        if docker cp "${backup_dir}/openchamber-settings.json" "${dev_ref}:/home/devuser/.config/openchamber/settings.json" 2>/dev/null; then
            ok "OpenChamber settings restored; restarting ai-dev to apply"
            dc restart ai-dev 2>/dev/null || warn "ai-dev restart failed; restart it manually to apply restored settings"
        else
            warn "Could not restore OpenChamber settings into the container"
        fi
    fi

    retention "$snap"

    header "Rollback complete"
    echo -e "  Restored from: ${BOLD}${backup_dir}${NC}"
    echo -e "  Pre-rollback snapshot (previous state preserved): ${BOLD}${snap}${NC}"
}

retention() {
    local backup_dir="$1" retention
    retention=$(grep -E "^BACKUP_RETENTION=" "$ENV_FILE" 2>/dev/null | head -1 | cut -d= -f2 || true)
    retention="${retention:-5}"
    mapfile -t backups < <(find . -maxdepth 1 -type d -name "${BACKUP_PREFIX}*" 2>/dev/null | sort)
    local count=${#backups[@]}
    if [ "$count" -gt "$retention" ]; then
        local remove=$((count - retention)) i
        for ((i = 0; i < remove; i++)); do
            rm -rf "${backups[$i]}"
            info "Removed old backup ${backups[$i]}"
        done
    fi
}

self_update() {
    [ -n "${UPGRADE_SELF_UPDATED:-}" ] && return 0
    [ -f "$0" ] || return 0
    local tmp_file
    tmp_file=$(mktemp)
    if download "$REPO_URL/$SELF_NAME" "$tmp_file" 2>/dev/null && [ -s "$tmp_file" ]; then
        if ! cmp -s "$tmp_file" "$0"; then
            cp "$tmp_file" "$0"; chmod +x "$0"
            export UPGRADE_SELF_UPDATED=1
            ok "Self-updated $SELF_NAME; re-executing"
            exec "$0" "$@"
        fi
    fi
    rm -f "$tmp_file"
}

main() {
    case "${1:-}" in
        -h|--help)
            echo "Usage: $SELF_NAME [--rollback [backup-dir]]"
            echo
            echo "  (no args)            backup, update $COMPOSE_FILE, merge $ENV_FILE, recreate"
            echo "                       (overlay run when AI_ENGKIT_COMPOSE_OVERLAY is set:"
            echo "                       validate -> stage -> switch base -> recreate base+overlay)"
            echo "  --rollback [dir]     restore compose/env/upgrade-base (+overlay, +settings) from"
            echo "                       backup dir (default: latest ${BACKUP_PREFIX}*), recreate."
            echo "                       Snapshots current state first; never destroys evidence."
            return 0
            ;;
        --rollback)
            echo -e "${BOLD}AI-EngKit — V2 line rollback${NC}"
            require_host
            self_update "$@"
            acquire_lifecycle_lock
            check_system
            check_docker
            guard_line 0
            rollback "${2:-}"
            return 0
            ;;
    esac
    echo -e "${BOLD}AI-EngKit — V2 line upgrade${NC}"
    require_host
    detect_legacy_layout
    detect_overlay_configuration
    require_jq_for_overlay
    self_update "$@"
    acquire_lifecycle_lock
    check_system
    check_docker
    guard_line
    preflight_version_migration
    if [ "$OVERLAY_ACTIVE" = "1" ]; then
        info "Domain overlay configured: ${OVERLAY_REF}"
        overlay_resolve_host_path
    fi
    local backup_dir
    backup_dir=$(backup_files | tail -1)
    if [ "$OVERLAY_ACTIVE" = "1" ]; then
        overlay_download_staging
        convert_legacy_layout "$backup_dir"
        apply_version_migration "$backup_dir"
        merge_env
        warn_default_passwords
        overlay_switch_base
        if [ "$LEGACY_CONVERTED" = "1" ] || [ "$DUAL_LAYOUT" = "1" ]; then
            refresh_compose_from_staged
        fi
        apply
    else
        convert_legacy_layout "$backup_dir"
        update_compose
        apply_version_migration "$backup_dir"
        merge_env
        warn_default_passwords
        apply
    fi
    retention "$backup_dir"

    header "Upgrade complete"
    echo -e "  Backup directory: ${BOLD}${backup_dir}${NC}"
    echo
    if [ "$OVERLAY_ACTIVE" = "1" ]; then
        echo -e "  ${BOLD}Rollback:${NC} $0 --rollback ${backup_dir}  (or manually:)"
        echo "     cp ${backup_dir}/compose-upgrade-base.yml ./${ADMIN_DATA_DIR}/upgrade-base.yml"
        echo "     cp ${backup_dir}/${ENV_FILE} ${ENV_FILE}"
        echo "     cp -r ${backup_dir}/overlay/* ./extensions/"
        echo "     docker compose --env-file ${ENV_FILE} --project-directory \"\$(pwd)\" -f ./${ADMIN_DATA_DIR}/upgrade-base.yml -f <overlay> up -d"
        echo "     (opencode.db is restored automatically by --rollback; manual restore needs ai-dev stopped + WAL/SHM cleanup)"
    else
        echo -e "  ${BOLD}Rollback:${NC} $0 --rollback ${backup_dir}  (or manually:)"
        echo "     cp ${backup_dir}/${COMPOSE_FILE} ${COMPOSE_FILE}"
        echo "     cp ${backup_dir}/${ENV_FILE} ${ENV_FILE}"
        echo "     docker compose --env-file ${ENV_FILE} -f ${COMPOSE_FILE} up -d --force-recreate"
        echo "     (opencode.db is restored automatically by --rollback; manual restore needs ai-dev stopped + WAL/SHM cleanup)"
    fi
    echo
    info "The V2 line shares no state with the dev stack; a prod↔dev switch needs fresh volumes."
}

main "$@"
