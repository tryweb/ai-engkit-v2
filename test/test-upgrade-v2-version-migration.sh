#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
PASS=0
FAIL=0
pass() { PASS=$((PASS+1)); echo "PASS $1"; }
fail() { FAIL=$((FAIL+1)); echo "FAIL $1"; }
assert_line() {
    if grep -Fqx -- "$2" "$1"; then pass "$3"; else fail "$3"; fi
}

# Exercise the production functions with the real script definitions.
extract_functions() {
    sed -n '/^VERSION_MIGRATE=0$/,/^merge_env()/p' "$ROOT/upgrade-v2.sh" | sed '$d'
}
setup() {
    local name="$1" env_body="$2"
    mkdir -p "$WORK/$name"
    printf '%s\n' "$env_body" > "$WORK/$name/.env"
    extract_functions > "$WORK/$name/functions.sh"
}
run_migration() {
    local name="$1" exported="${2-__unset__}" legacy="${3:-0}"
    (
        cd "$WORK/$name"
        source functions.sh
        ENV_FILE=.env
        LEGACY_IMAGE="$legacy"
        ok() { :; }
        fail() { echo "$1" >&2; exit 1; }
        unset AI_ENGKIT_VERSION
        if [ "$exported" != __unset__ ]; then export AI_ENGKIT_VERSION="$exported"; fi
        preflight_version_migration
        apply_version_migration
    )
}

setup default 'BACKUP_RETENTION=5'
run_migration default
assert_line "$WORK/default/.env" 'BACKUP_RETENTION=5' default

setup v2 $'BACKUP_RETENTION=5\nexport AI_ENGKIT_VERSION="v2"'
chmod 640 "$WORK/v2/.env"
run_migration v2
assert_line "$WORK/v2/.env" 'export AI_ENGKIT_VERSION=latest' 'quoted exported v2 migrated'
[ "$(stat -c %a "$WORK/v2/.env")" = 640 ] && pass 'mode retained' || fail 'mode retained'

setup pin 'AI_ENGKIT_VERSION="v2.7.3"'
run_migration pin
assert_line "$WORK/pin/.env" 'AI_ENGKIT_VERSION="v2.7.3"' 'explicit version pin preserved'

setup latest 'AI_ENGKIT_VERSION=latest'
run_migration latest
assert_line "$WORK/latest/.env" 'AI_ENGKIT_VERSION=latest' 'latest preserved'

setup duplicate $'AI_ENGKIT_VERSION=v2\nAI_ENGKIT_VERSION=v2.7.3'
if run_migration duplicate 2>/dev/null; then fail 'duplicate assignments refused'; else
    cmp -s "$WORK/duplicate/.env" <(printf '%s\n' 'AI_ENGKIT_VERSION=v2' 'AI_ENGKIT_VERSION=v2.7.3') && pass 'duplicate refused unchanged' || fail 'duplicate unchanged'
fi

setup override 'AI_ENGKIT_VERSION=v2'
if run_migration override v2 2>/dev/null; then fail 'exported override refused'; else
    assert_line "$WORK/override/.env" 'AI_ENGKIT_VERSION=v2' 'exported v2 refused before mutation'
fi

setup malformed 'AI_ENGKIT_VERSION="v2'
if run_migration malformed 2>/dev/null; then fail 'malformed assignment refused'; else
    assert_line "$WORK/malformed/.env" 'AI_ENGKIT_VERSION="v2' 'malformed value refused unchanged'
fi

setup spaces 'AI_ENGKIT_VERSION = v2 # legacy channel'
run_migration spaces
assert_line "$WORK/spaces/.env" 'AI_ENGKIT_VERSION=latest' 'spaces and inline comment migrated'

setup interpolation 'AI_ENGKIT_VERSION=${VERSION:-v2}'
if run_migration interpolation 2>/dev/null; then fail 'interpolation refused'; else
    assert_line "$WORK/interpolation/.env" 'AI_ENGKIT_VERSION=${VERSION:-v2}' 'interpolation refused unchanged'
fi

setup pincomment 'AI_ENGKIT_VERSION=v2.8.2 # pinned'
run_migration pincomment
assert_line "$WORK/pincomment/.env" 'AI_ENGKIT_VERSION=v2.8.2 # pinned' 'commented pin preserved'

# Old-repository image: any explicit pin migrates to latest (the pin series
# under the old image name does not carry over to the new repository).
setup legacypin 'AI_ENGKIT_VERSION=v2.1.1'
run_migration legacypin __unset__ 1
assert_line "$WORK/legacypin/.env" 'AI_ENGKIT_VERSION=latest' 'old-image explicit pin migrated to latest'

setup legacyquoted 'AI_ENGKIT_VERSION="v2.1.1"'
run_migration legacyquoted __unset__ 1
assert_line "$WORK/legacyquoted/.env" 'AI_ENGKIT_VERSION=latest' 'old-image quoted pin migrated to latest'

setup legacyabsent 'BACKUP_RETENTION=5'
run_migration legacyabsent __unset__ 1
assert_line "$WORK/legacyabsent/.env" 'BACKUP_RETENTION=5' 'old-image absent pin stays absent'

setup legacylatest 'AI_ENGKIT_VERSION=latest'
run_migration legacylatest __unset__ 1
assert_line "$WORK/legacylatest/.env" 'AI_ENGKIT_VERSION=latest' 'old-image latest pin unchanged'

setup shelloverride 'AI_ENGKIT_VERSION=v2.8.2'
if run_migration shelloverride v2.8.2 2>/dev/null; then fail 'nonempty exported pin refused'; else
    assert_line "$WORK/shelloverride/.env" 'AI_ENGKIT_VERSION=v2.8.2' 'any exported override refused'
fi

setup emptyoverride 'AI_ENGKIT_VERSION=v2'
if run_migration emptyoverride '' 2>/dev/null; then fail 'empty exported override refused'; else
    assert_line "$WORK/emptyoverride/.env" 'AI_ENGKIT_VERSION=v2' 'empty exported override refused'
fi

# Compose interpolation check using actual docker compose when available.
if command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then
    mkdir -p "$WORK/compose"
    cp "$ROOT/docker-compose.yml" "$WORK/compose/"
    cp "$WORK/v2/functions.sh" "$WORK/compose/functions.sh"
    printf 'AI_ENGKIT_VERSION=v2\n' > "$WORK/compose/.env"
    (cd "$WORK/compose"; unset AI_ENGKIT_VERSION; source functions.sh; ENV_FILE=.env; ok(){ :; }; fail(){ exit 1; }; preflight_version_migration; apply_version_migration)
    if (cd "$WORK/compose" && env -u AI_ENGKIT_VERSION docker compose --env-file .env -f docker-compose.yml config --images 2>/dev/null | grep -q ':latest$'); then
        pass 'Compose resolves migrated latest tag'
    else
        fail 'Compose latest interpolation'
    fi
else
    echo 'SKIP Compose interpolation (Docker Compose unavailable)'
fi

[ "$FAIL" -eq 0 ]
