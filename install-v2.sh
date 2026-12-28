#!/usr/bin/env bash
# install-v2.sh — first-time install of the V2 line.
#
# Installs the V2 production stack (docker-compose.yml, .env — standard
# Compose names) into the current directory: disjoint `-v2` volumes, no
# shared mutable state with the dev stack (trial/DECISIONS.md D2).
# Coexists on one host with the V2 dev stack: V2 prod 8002/8082 · V2 dev 8003/8083.
set -euo pipefail

REPO_URL="https://raw.githubusercontent.com/tryweb/ai-engkit-v2/main"
COMPOSE_FILE="docker-compose.yml"
ENV_FILE=".env"
ENV_EXAMPLE=".env.example"
ADMIN_DATA_DIR="admin-data-v2"
BACKUP_DIR="backups-v2"

if [ -t 1 ]; then
    RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'
    CYAN='\033[0;36m'; BOLD='\033[1m'; NC='\033[0m'
else
    RED=''; GREEN=''; YELLOW=''; CYAN=''; BOLD=''; NC=''
fi
info() { echo -e "  ${CYAN}ℹ${NC}  $1"; }
ok()   { echo -e "  ${GREEN}✅${NC} $1"; }
warn() { echo -e "  ${YELLOW}⚠️${NC}  $1"; }
fail() { echo -e "  ${RED}❌${NC} $1"; exit 1; }
header() { echo; echo -e "${BOLD}==============================${NC}"; echo -e "${BOLD} $1${NC}"; echo -e "${BOLD}==============================${NC}"; }

download() {
    local url="$1" dest="$2"
    if command -v curl &>/dev/null; then curl -fsSL "$url" -o "$dest"
    elif command -v wget &>/dev/null; then wget -qO "$dest" "$url"
    else return 1; fi
}

set_env_value() { # $1 key, $2 value — replace or append in $ENV_FILE
    local key="$1" val="$2" tmp
    if grep -qE "^${key}=" "$ENV_FILE" 2>/dev/null; then
        tmp=$(mktemp)
        awk -v k="$key" -v v="$val" 'BEGIN{FS=OFS="="} $1==k{print k"="v; next} {print}' "$ENV_FILE" > "$tmp" && mv "$tmp" "$ENV_FILE"
    else
        printf '%s=%s\n' "$key" "$val" >> "$ENV_FILE"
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

# File-level bind sources must be regular files on the Docker host. Docker
# auto-creates a missing source as an empty directory, which makes ai-admin read
# a directory at /opt/ai-engkit/.env and fail with EISDIR. Directory-level mounts
# (admin-data-v2/, backups-v2/, extensions/) are intentionally not checked: an
# empty auto-created directory there is harmless.
verify_bind_sources() { # $1 = 1 to also require each file to already exist
    local require_exist="${1:-0}" f
    for f in "$ENV_FILE" "$COMPOSE_FILE" "$ADMIN_DATA_DIR/upgrade-base.yml"; do
        if [ -d "$f" ]; then
            fail "$f is a DIRECTORY, not a file (a previous run let Docker auto-create it from a missing bind source). Remove it and re-run: rm -rf '$f'"
        fi
        if [ "$require_exist" = "1" ]; then
            [ -e "$f" ] || fail "$f is missing; Docker would auto-create a directory there and break ai-admin (EISDIR). Run install-v2.sh or restore the file first."
            [ -f "$f" ] || fail "$f is not a regular file"
        fi
    done
}

check_system() {
    header "1. Checking System Specifications"
    [ "${SKIP_SYSTEM_CHECK:-0}" = "1" ] && { warn "SKIP_SYSTEM_CHECK=1, skipping"; return 0; }
    local RAM_KB="" cg_limit
    CPU_CORES=$(nproc 2>/dev/null || echo 0)
    if [ -r /sys/fs/cgroup/memory.max ]; then
        cg_limit=$(cat /sys/fs/cgroup/memory.max 2>/dev/null || true)
        [[ "$cg_limit" =~ ^[0-9]+$ ]] && [ "$cg_limit" -lt $((1 << 40)) ] && RAM_KB=$((cg_limit / 1024))
    fi
    { [ -z "$RAM_KB" ] || [ "$RAM_KB" -le 0 ]; } 2>/dev/null && RAM_KB=$(awk '/^MemTotal:/ {print $2}' /proc/meminfo 2>/dev/null || true)
    RAM_KB="${RAM_KB:-0}"
    DISK_GB=$(( $(df -Pk / 2>/dev/null | tail -1 | awk '{print $4}') / 1024 / 1024 ))
    RAM_GB_INT=$((RAM_KB / 1024 / 1024))
    echo "  CPU cores: $CPU_CORES  |  RAM: ${RAM_GB_INT} GB  |  Disk: ${DISK_GB} GB"
    [ "$CPU_CORES" -lt 2 ] && fail "Requires at least 2 CPU cores"
    [ "$RAM_GB_INT" -lt 2 ] && fail "Requires at least 2 GB RAM (4 GB recommended)"
    [ "$DISK_GB" -lt 30 ] && warn "Less than 30 GB disk free (recommended)"
    ok "System specifications meet requirements"
}

check_docker() {
    header "2. Checking Docker Environment"
    command -v docker &>/dev/null || fail "Docker not installed"
    docker compose version &>/dev/null || fail "Docker Compose V2 not installed"
    [ -S /var/run/docker.sock ] || fail "Docker socket does not exist"
    docker info &>/dev/null || fail "Cannot connect to Docker daemon"
    command -v curl &>/dev/null || command -v wget &>/dev/null || fail "Missing curl or wget"
    ok "Docker + Compose + daemon ready"
    command -v jq >/dev/null 2>&1 \
        || warn "jq is not installed; overlay upgrades (AI_ENGKIT_COMPOSE_OVERLAY) will require it (Alpine: apk add jq, Debian/Ubuntu: apt-get install -y jq)"
}

fetch_assets() {
    header "3. Fetching Configuration"
    verify_bind_sources 0
    if [ ! -f "$COMPOSE_FILE" ]; then
        download "$REPO_URL/$COMPOSE_FILE" "$COMPOSE_FILE" || fail "Failed to download $COMPOSE_FILE"
        ok "$COMPOSE_FILE downloaded"
    else
        ok "$COMPOSE_FILE already exists"
    fi
    if [ ! -f "$ENV_FILE" ]; then
        download "$REPO_URL/$ENV_EXAMPLE" "$ENV_FILE" || fail "Failed to download $ENV_EXAMPLE"
        chmod 600 "$ENV_FILE"
        ok "$ENV_FILE created"
    else
        ok "$ENV_FILE already exists"
    fi
    echo "  Downloading latest upgrade-v2.sh..."
    download "$REPO_URL/upgrade-v2.sh" upgrade-v2.sh || fail "Failed to download upgrade-v2.sh"
    chmod +x upgrade-v2.sh
    ok "upgrade-v2.sh ready (run ./upgrade-v2.sh later to upgrade or roll back)"
    if [ ! -f "Makefile" ]; then
        if download "$REPO_URL/Makefile.v2" Makefile; then
            ok "Makefile ready (run make for host maintenance)"
        else
            warn "Failed to download Makefile.v2; host maintenance still works via ./upgrade-v2.sh"
        fi
    else
        ok "Makefile already exists"
    fi
    command -v make >/dev/null 2>&1 \
        || warn "make is not installed; the ./Makefile shortcuts need it (Alpine: apk add make, Debian/Ubuntu: apt-get install -y make)"
}

prompt_passwords() {
    header "4. Passwords"
    # Precedence: shell environment > existing $ENV_FILE > prompt. The file
    # fallback keeps re-runs from prompting for already-stored passwords.
    # Known example defaults (devonly/chamber from .env.example) are treated
    # as unset: fetch_assets() seeds a fresh .env from the example, so a
    # literal default there means "never chosen", not a real password, and
    # must not skip the prompt. Values from the shell environment are
    # persisted to $ENV_FILE so the container (which reads .env via
    # env_file) matches what the operator exported.
    prompt_password() { # $1 key, $2 label, $3 known example default (may be empty)
        local key="$1" label="$2" known_default="${3:-}" value="" file_value=""
        file_value=$(grep -E "^${key}=" "$ENV_FILE" 2>/dev/null | head -1 | cut -d= -f2- || true)
        case "$file_value" in
            \"*\") file_value="${file_value:1:${#file_value}-2}" ;;
            \'*\') file_value="${file_value:1:${#file_value}-2}" ;;
        esac
        value="${!key:-}"
        if [ -n "$value" ] && [ "$value" != "$known_default" ]; then
            [ "$file_value" != "$value" ] && set_env_value "$key" "$value"
            ok "${label} already set in environment"
        elif [ -n "$file_value" ] && [ "$file_value" != "$known_default" ]; then
            value="$file_value"
            ok "${label} already set"
        else
            read -s -p "  ${label}: " "$key" < /dev/tty || true
            echo
            value="${!key:-}"
            [ -z "$value" ] && fail "${label} cannot be empty (set ${key} in the environment or in ${ENV_FILE})"
            [ "$value" = "$known_default" ] && fail "${label} must not be the known example default; choose a different password"
            set_env_value "$key" "$value"
            ok "${label} set"
        fi
    }
    prompt_password "OPENCODE_SERVER_PASSWORD" "OpenCode server password" "devonly"
    prompt_password "OPENCHAMBER_UI_PASSWORD" "OpenChamber UI password" "chamber"
    prompt_password "ADMIN_PASSWORD" "Admin Dashboard password (required)" ""
}

WORKSTATION_NAME_RE='^[a-z0-9]([a-z0-9-]{0,30}[a-z0-9])?$'
normalize_workstation_name() {
    printf '%s' "$1" | tr '[:upper:]' '[:lower:]' \
        | sed -E 's/[^a-z0-9-]+/-/g; s/-+/-/g; s/^-+//; s/-+$//' \
        | cut -c1-32 | sed -E 's/-+$//'
}

prompt_workstation_name() {
    header "4b. Workstation Name"
    # Canonical human-readable identity for this workstation: Center agent_id,
    # SSH key comment labels, and external ai-nfs / schedule mappings.
    # Precedence: shell environment > existing $ENV_FILE > prompt suggestion.
    local value="${WORKSTATION_NAME:-}" file_value="" legacy_value="" suggestion=""
    file_value=$(grep -E '^WORKSTATION_NAME=' "$ENV_FILE" 2>/dev/null | head -1 | cut -d= -f2- || true)
    case "$file_value" in
        \"*\") file_value="${file_value:1:${#file_value}-2}" ;;
        \'*\") file_value="${file_value:1:${#file_value}-2}" ;;
    esac
    if [ -n "$value" ]; then
        [[ "$value" =~ $WORKSTATION_NAME_RE ]] \
            || fail "WORKSTATION_NAME must use lowercase letters, digits and hyphens (1-32 chars, no leading/trailing hyphen): got '$value'"
        set_env_value "WORKSTATION_NAME" "$value"
        ok "WORKSTATION_NAME set to $value"
        return 0
    fi
    if [ -n "$file_value" ] && [[ "$file_value" =~ $WORKSTATION_NAME_RE ]]; then
        ok "WORKSTATION_NAME already set ($file_value)"
        return 0
    fi
    if [ -n "$file_value" ]; then
        warn "Existing WORKSTATION_NAME '$file_value' does not match the naming rule; choose a new name"
    fi

    legacy_value="${AGENT_ID:-}"
    [ -z "$legacy_value" ] && legacy_value=$(grep -E '^AGENT_ID=' "$ENV_FILE" 2>/dev/null | head -1 | cut -d= -f2- || true)
    suggestion=$(normalize_workstation_name "${legacy_value:-$(hostname -s 2>/dev/null || hostname 2>/dev/null || printf '')}")
    [ -z "$suggestion" ] && suggestion="workstation"

    if ( : < /dev/tty ) 2>/dev/null; then
        read -r -p "  Workstation name [$suggestion]: " value < /dev/tty || true
        echo
    fi
    value="${value:-$suggestion}"
    [[ "$value" =~ $WORKSTATION_NAME_RE ]] \
        || fail "WORKSTATION_NAME must use lowercase letters, digits and hyphens (1-32 chars, no leading/trailing hyphen): got '$value'"
    set_env_value "WORKSTATION_NAME" "$value"
    ok "WORKSTATION_NAME set to $value"
}

prepare_volumes() {
    header "5. Preparing Host Directories"
    mkdir -p "./$BACKUP_DIR"; chmod 700 "./$BACKUP_DIR"; chown 1000:1000 "./$BACKUP_DIR" 2>/dev/null || true
    ok "./$BACKUP_DIR ready"
    mkdir -p "./$ADMIN_DATA_DIR"
    [ -f "./$ADMIN_DATA_DIR/upgrade-base.yml" ] || : > "./$ADMIN_DATA_DIR/upgrade-base.yml"
    [ -f "./$ADMIN_DATA_DIR/provider-keys.json" ] || printf '{"providers":{}}\n' > "./$ADMIN_DATA_DIR/provider-keys.json"
    chown 1000:1000 "./$ADMIN_DATA_DIR" "./$ADMIN_DATA_DIR/upgrade-base.yml" "./$ADMIN_DATA_DIR/provider-keys.json" 2>/dev/null || true
    chmod 700 "./$ADMIN_DATA_DIR"; chmod 600 "./$ADMIN_DATA_DIR/upgrade-base.yml" "./$ADMIN_DATA_DIR/provider-keys.json"
    ok "./$ADMIN_DATA_DIR ready"
    mkdir -p ./extensions; chmod 755 ./extensions
    ok "./extensions ready"

    # Optional host bind for the ai-dev workspace (mirrors V1's WORKSPACE_PATH).
    # Unset keeps the `workspace-v2` named volume. Under Docker-out-of-Docker the
    # value MUST be an absolute host path: a relative path resolves against the
    # admin container's Compose directory and can bind the wrong host directory
    # (see the README "DooD note").
    local ws="${WORKSPACE_PATH:-}"
    if [ -z "$ws" ]; then
        ws=$(grep -E '^WORKSPACE_PATH=' "$ENV_FILE" 2>/dev/null | head -1 | cut -d= -f2- || true)
    fi
    if [ -z "$ws" ]; then
        ok "workspace: named volume workspace-v2 (set WORKSPACE_PATH to bind a host path)"
    else
        case "$ws" in
            /*) ;;
            *) fail "WORKSPACE_PATH must be an absolute host path (got: '$ws'). Relative paths are unsafe under DooD." ;;
        esac
        [ -d "$ws" ] || warn "WORKSPACE_PATH='$ws' does not exist yet; Docker will create it as an empty directory"
        [ -n "${WORKSPACE_PATH:-}" ] && set_env_value "WORKSPACE_PATH" "$WORKSPACE_PATH"
        ok "workspace bind: $ws"
    fi
}

# Poll both services until their Compose healthchecks report healthy.
# ai-dev's start_period (180s) covers entrypoint package installs that run
# before OpenChamber listens, so the poll budget is 150 tries x 2s. Timeout
# warns instead of failing: services were started, and `ps`/logs show the
# cause. A service with no healthcheck at all (rollback to a compose that
# predates it, or an overlay disabling it) falls back to "running" for that
# service — the previous gate's behavior — instead of polling to timeout.
wait_healthy_services() {
    local i svc ref status all_healthy found
    local tries=150
    for i in $(seq 1 "$tries"); do
        all_healthy=1; found=0
        for svc in ai-dev ai-admin; do
            ref=$(docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" ps -q "$svc" 2>/dev/null | head -1 || true)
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
            ok "Services healthy"
            return 0
        fi
        [ "$i" -lt "$tries" ] && sleep 2
    done
    warn "Services did not report healthy within $((tries * 2))s; check 'docker compose ps' and container logs"
}

start_services() {
    header "6. Starting Services"
    echo "  docker compose --env-file $ENV_FILE -f $COMPOSE_FILE up -d"
    docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" up -d || fail "docker compose up failed"
    wait_healthy_services
    docker compose --env-file "$ENV_FILE" -f "$COMPOSE_FILE" ps || true
}

show_info() {
    local chamber_port admin_port host_ip
    chamber_port=$(grep -E "^CHAMBER_V2_PORT=" "$ENV_FILE" 2>/dev/null | cut -d= -f2 || true)
    admin_port=$(grep -E "^ADMIN_V2_PORT=" "$ENV_FILE" 2>/dev/null | cut -d= -f2 || true)
    host_ip=$(hostname -I 2>/dev/null | awk '{print $1}' || true)
    header "Installation complete"
    echo "  OpenChamber: http://${host_ip:-localhost}:${chamber_port:-8002}"
    echo "  Admin:       http://${host_ip:-localhost}:${admin_port:-8082}"
    echo
    echo "  Upgrade later:  curl -fsSL ${REPO_URL}/upgrade-v2.sh | bash"
    echo "  Env file:       ${ENV_FILE} (compose is run with --env-file ${ENV_FILE})"
    echo "  The V2 line shares no state with the dev stack; do not reuse dev volumes."
}

main() {
    echo -e "${BOLD}AI-EngKit — V2 line installer${NC}"
    require_host
    # Existing target files are never overwritten: fetch_assets keeps an
    # existing $COMPOSE_FILE/$ENV_FILE/Makefile, so a re-run in a populated
    # install directory preserves passwords and local edits.
    check_system
    check_docker
    fetch_assets
    prompt_passwords
    prompt_workstation_name
    prepare_volumes
    verify_bind_sources 1
    start_services
    show_info
}

main "$@"
