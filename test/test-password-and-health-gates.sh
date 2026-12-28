#!/usr/bin/env bash
set -uo pipefail

# ============================================================
# P1 gates: installer password prompt + health waits
# Usage: ./test/test-password-and-health-gates.sh
#
# Exercises the REAL prompt_passwords() from install-v2.sh and the REAL
# warn_default_passwords()/wait_healthy() from upgrade-v2.sh (extracted the
# same way as test-install-fetch-assets.sh), plus static contract checks:
#   - known example defaults (devonly/chamber) never satisfy the prompt,
#     from file or environment; with no tty the installer fails closed
#   - env-sourced passwords are persisted to .env (container reads env_file)
#   - already-custom file passwords pass without prompting
#   - upgrade warns when defaults survive in .env
#   - wait_healthy polls State.Health.Status (not container running count)
#   - both compose files carry the ai-dev :3000 healthcheck (180s start)
# Prompt cases run under setsid so /dev/tty is unavailable and the prompt
# path fails deterministically instead of blocking on a real terminal.
# ============================================================

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
PASS=0
FAIL=0
RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[0;33m'; NC='\033[0m'
pass() { PASS=$((PASS + 1)); echo -e "  ${GREEN}PASS${NC} $1"; }
fail() { FAIL=$((FAIL + 1)); echo -e "  ${RED}FAIL${NC} $1"; }

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# --- extract real functions ---
{
    sed -n '/^set_env_value()/,/^}/p' "$PROJECT_DIR/install-v2.sh"
    sed -n '/^prompt_passwords()/,/^}/p' "$PROJECT_DIR/install-v2.sh"
    sed -n '/^WORKSTATION_NAME_RE=/p; /^normalize_workstation_name()/,/^}/p; /^prompt_workstation_name()/,/^}/p' "$PROJECT_DIR/install-v2.sh"
} > "$WORK/prompts.sh"
{
    sed -n '/^warn_default_passwords()/,/^}/p' "$PROJECT_DIR/upgrade-v2.sh"
    sed -n '/^wait_healthy()/,/^}/p' "$PROJECT_DIR/upgrade-v2.sh"
} > "$WORK/gates.sh"
grep -Fq 'prompt_password()' "$WORK/prompts.sh" \
    || { echo "extraction of prompt_passwords failed"; exit 1; }
grep -Fq 'State.Health.Status' "$WORK/gates.sh" \
    || { echo "extraction of wait_healthy failed"; exit 1; }

cat > "$WORK/run-prompts.sh" <<'RUNNER'
# $1 = work dir, $2 = case name
set -u
header() { :; }
ok() { echo "OK $*"; }
warn() { echo "WARN $*"; }
fail() { echo "FAIL $*"; exit 1; }
ENV_FILE="$1/sandbox.env"
source "$1/prompts.sh"
cd "$1"
case "$2" in
    defaults-in-file-no-tty)
        printf 'OPENCODE_SERVER_PASSWORD=devonly\nOPENCHAMBER_UI_PASSWORD=chamber\nADMIN_PASSWORD=\n' > "$ENV_FILE"
        prompt_passwords ;;
    env-known-default-no-tty)
        printf 'OPENCODE_SERVER_PASSWORD=custom-code-pw\nOPENCHAMBER_UI_PASSWORD=chamber\nADMIN_PASSWORD=custom-admin-pw\n' > "$ENV_FILE"
        OPENCODE_SERVER_PASSWORD= OPENCHAMBER_UI_PASSWORD=chamber ADMIN_PASSWORD= \
            prompt_passwords ;;
    env-values-persist)
        printf 'OPENCODE_SERVER_PASSWORD=devonly\nOPENCHAMBER_UI_PASSWORD=chamber\nADMIN_PASSWORD=\n' > "$ENV_FILE"
        OPENCODE_SERVER_PASSWORD=env-code-pw OPENCHAMBER_UI_PASSWORD=env-ui-pw \
        ADMIN_PASSWORD=env-admin-pw prompt_passwords
        echo "---ENVFILE---"
        cat "$ENV_FILE" ;;
    custom-file-values)
        printf 'OPENCODE_SERVER_PASSWORD=file-code-pw\nOPENCHAMBER_UI_PASSWORD=file-ui-pw\nADMIN_PASSWORD=file-admin-pw\n' > "$ENV_FILE"
        OPENCODE_SERVER_PASSWORD= OPENCHAMBER_UI_PASSWORD= ADMIN_PASSWORD= \
            prompt_passwords
        echo "---ENVFILE---"
        cat "$ENV_FILE" ;;
    workstation-from-env)
        printf 'ADMIN_PASSWORD=x\n' > "$ENV_FILE"
        WORKSTATION_NAME=jonathan-198 prompt_workstation_name ;;
    workstation-from-legacy-suggestion)
        printf 'ADMIN_PASSWORD=x\n' > "$ENV_FILE"
        WORKSTATION_NAME= AGENT_ID='My_Station.01' prompt_workstation_name ;;
    workstation-existing)
        printf 'WORKSTATION_NAME=jonathan\n' > "$ENV_FILE"
        WORKSTATION_NAME= prompt_workstation_name ;;
    workstation-invalid-env)
        printf 'ADMIN_PASSWORD=x\n' > "$ENV_FILE"
        WORKSTATION_NAME='Bad Name' prompt_workstation_name ;;
    *) echo "unknown case $2" >&2; exit 2 ;;
esac
RUNNER

cat > "$WORK/run-gates.sh" <<'RUNNER'
# $1 = work dir, $2 = case name
set -u
ok() { echo "OK $*"; }
warn() { echo "WARN $*"; }
sleep() { :; }
dc() { echo "fake-$3"; }
docker() {
    case "$*" in
        *State.Health*) echo "${FAKE_HEALTH:-healthy}" ;;
        *) echo "${FAKE_RUNNING:-running}" ;;
    esac
}
ENV_FILE="$1/sandbox.env"
source "$1/gates.sh"
cd "$1"
case "$2" in
    warn-defaults)
        printf 'OPENCODE_SERVER_PASSWORD=devonly\nOPENCHAMBER_UI_PASSWORD=chamber\n' > "$ENV_FILE"
        warn_default_passwords ;;
    warn-custom)
        printf 'OPENCODE_SERVER_PASSWORD=s3cret-code\nOPENCHAMBER_UI_PASSWORD=s3cret-ui\n' > "$ENV_FILE"
        warn_default_passwords; echo "warn-done" ;;
    healthy)
        FAKE_HEALTH=healthy wait_healthy ;;
    never-healthy)
        FAKE_HEALTH=starting wait_healthy ;;
    fallback-running)
        FAKE_HEALTH=no-healthcheck FAKE_RUNNING=running wait_healthy ;;
    fallback-exited)
        FAKE_HEALTH=no-healthcheck FAKE_RUNNING=exited wait_healthy ;;
    *) echo "unknown case $2" >&2; exit 2 ;;
esac
RUNNER

run_notty() { # $1 case — setsid detaches the controlling tty when available
    if command -v setsid >/dev/null 2>&1; then
        setsid -w bash "$WORK/run-prompts.sh" "$WORK" "$1" </dev/null
    else
        bash "$WORK/run-prompts.sh" "$WORK" "$1" </dev/null
    fi
}

# --- installer prompt: defaults in file fail closed without a tty ---
if run_notty defaults-in-file-no-tty > "$WORK/out1.log" 2>&1; then
    fail "defaults in .env must not satisfy the installer prompt"
else
    pass "known defaults in .env fail closed (no tty)"
fi
grep -qx 'OPENCODE_SERVER_PASSWORD=devonly' "$WORK/sandbox.env" \
    && pass ".env untouched after fail-closed prompt" \
    || fail ".env was modified by the failed prompt"

# --- installer prompt: known default from environment also rejected ---
if run_notty env-known-default-no-tty > "$WORK/out2.log" 2>&1; then
    fail "known default from environment must not satisfy the prompt"
else
    pass "known default from environment rejected (fails closed)"
fi

# --- installer prompt: env values accepted AND persisted to .env ---
if run_notty env-values-persist > "$WORK/out3.log" 2>&1 \
    && grep -qx 'OPENCODE_SERVER_PASSWORD=env-code-pw' "$WORK/sandbox.env" \
    && grep -qx 'OPENCHAMBER_UI_PASSWORD=env-ui-pw' "$WORK/sandbox.env" \
    && grep -qx 'ADMIN_PASSWORD=env-admin-pw' "$WORK/sandbox.env"; then
    pass "env-sourced passwords accepted and persisted to .env"
else
    fail "env-sourced passwords not persisted (see log)"
    cat "$WORK/out3.log"
fi

# --- installer prompt: custom file values pass without prompting ---
if run_notty custom-file-values > "$WORK/out4.log" 2>&1 \
    && grep -qx 'OPENCODE_SERVER_PASSWORD=file-code-pw' "$WORK/sandbox.env"; then
    pass "custom file passwords accepted without prompt"
else
    fail "custom file passwords rejected (see log)"
    cat "$WORK/out4.log"
fi

# --- installer prompt: workstation name ---
if run_notty workstation-from-env > "$WORK/out-ws1.log" 2>&1 \
    && grep -qx 'WORKSTATION_NAME=jonathan-198' "$WORK/sandbox.env"; then
    pass "WORKSTATION_NAME from environment is persisted to .env"
else
    fail "WORKSTATION_NAME from environment was not persisted"
    cat "$WORK/out-ws1.log"
fi
if run_notty workstation-from-legacy-suggestion > "$WORK/out-ws2.log" 2>&1 \
    && grep -qx 'WORKSTATION_NAME=my-station-01' "$WORK/sandbox.env"; then
    pass "WORKSTATION_NAME suggestion is normalized from legacy AGENT_ID without a tty"
else
    fail "WORKSTATION_NAME suggestion was not normalized/persisted"
    cat "$WORK/out-ws2.log"
fi
if run_notty workstation-existing > "$WORK/out-ws3.log" 2>&1 \
    && grep -qx 'WORKSTATION_NAME=jonathan' "$WORK/sandbox.env" \
    && grep -Fq 'already set' "$WORK/out-ws3.log"; then
    pass "existing valid WORKSTATION_NAME is kept without prompting"
else
    fail "existing WORKSTATION_NAME was not kept"
    cat "$WORK/out-ws3.log"
fi
if run_notty workstation-invalid-env > "$WORK/out-ws4.log" 2>&1; then
    fail "invalid WORKSTATION_NAME must fail closed"
else
    pass "invalid WORKSTATION_NAME fails closed"
fi

# --- upgrade warning ---
bash "$WORK/run-gates.sh" "$WORK" warn-defaults > "$WORK/out5.log" 2>&1
n_warn=$(grep -c 'still the known example default' "$WORK/out5.log" || true)
[ "$n_warn" -eq 2 ] \
    && pass "upgrade warns for both surviving defaults" \
    || fail "expected 2 default-password warnings, got $n_warn"
if bash "$WORK/run-gates.sh" "$WORK" warn-custom > "$WORK/out6.log" 2>&1 \
    && ! grep -Fq 'known example default' "$WORK/out6.log"; then
    pass "upgrade silent for custom passwords"
else
    fail "upgrade warned on custom passwords"
fi

# --- wait_healthy polls health status ---
if bash "$WORK/run-gates.sh" "$WORK" healthy > "$WORK/out7.log" 2>&1 \
    && grep -Fq 'V2 services healthy' "$WORK/out7.log"; then
    pass "wait_healthy succeeds when both services report healthy"
else
    fail "wait_healthy did not succeed on healthy stubs"
    cat "$WORK/out7.log"
fi
if bash "$WORK/run-gates.sh" "$WORK" never-healthy > "$WORK/out8.log" 2>&1 \
    && grep -Fq 'did not report healthy' "$WORK/out8.log" \
    && ! grep -Fq 'OK V2 services healthy' "$WORK/out8.log"; then
    pass "wait_healthy warns (not false-success) when never healthy"
else
    fail "wait_healthy false-succeeded or missed the timeout warning"
    cat "$WORK/out8.log"
fi
if bash "$WORK/run-gates.sh" "$WORK" fallback-running > "$WORK/out9.log" 2>&1 \
    && grep -Fq 'OK V2 services healthy' "$WORK/out9.log"; then
    pass "wait_healthy falls back to running when no healthcheck exists"
else
    fail "wait_healthy did not apply the no-healthcheck fallback (running)"
    cat "$WORK/out9.log"
fi
if bash "$WORK/run-gates.sh" "$WORK" fallback-exited > "$WORK/out10.log" 2>&1 \
    && grep -Fq 'did not report healthy' "$WORK/out10.log" \
    && ! grep -Fq 'OK V2 services healthy' "$WORK/out10.log"; then
    pass "wait_healthy warns when no-healthcheck service is not running"
else
    fail "wait_healthy false-succeeded on exited no-healthcheck service"
    cat "$WORK/out10.log"
fi

# --- static contracts ---
for f in docker-compose.yml docker-compose.dev.yml; do
    if [ "$(grep -Fc 'http://localhost:3000/' "$PROJECT_DIR/$f")" -ge 1 ] \
        && grep -Fq 'start_period: 180s' "$PROJECT_DIR/$f"; then
        pass "$f carries ai-dev :3000 healthcheck with 180s start_period"
    else
        fail "$f missing ai-dev healthcheck / start_period"
    fi
done
if ! grep -Fq 'ps --status running' "$PROJECT_DIR/upgrade-v2.sh" \
    && ! grep -Fq 'ps --status running' "$PROJECT_DIR/install-v2.sh"; then
    pass "install/upgrade no longer gate on container running count"
else
    fail "running-count gate still present in install/upgrade scripts"
fi
if ! grep -Fq 'AI_ENGKIT_HEALTH_WAIT_TRIES' "$PROJECT_DIR/upgrade-v2.sh" \
    && ! grep -Fq 'AI_ENGKIT_HEALTH_WAIT_TRIES' "$PROJECT_DIR/install-v2.sh"; then
    pass "health poll budget is hardcoded (no test-only knob in prod scripts)"
else
    fail "test-only health-wait knob still present in prod scripts"
fi

echo ""
echo -e "PASS: $PASS  FAIL: $FAIL"
[ "$FAIL" -eq 0 ]
