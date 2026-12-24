#!/usr/bin/env bash
set -uo pipefail
# Host upgrade script must respect the same lifecycle flock as Admin before
# mutating compose/env files. Sandbox only; no Docker calls expected.

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
PASS=0
FAIL=0
pass() { PASS=$((PASS + 1)); echo "  PASS $1"; }
fail() { FAIL=$((FAIL + 1)); echo "  FAIL $1"; }

if ! command -v flock >/dev/null 2>&1; then
    echo "  SKIP upgrade lifecycle lock: flock is required"
    exit 0
fi

W="$(mktemp -d)"
HOLDER_PID=""
cleanup() {
    [ -n "$HOLDER_PID" ] && kill "$HOLDER_PID" 2>/dev/null || true
    wait "$HOLDER_PID" 2>/dev/null || true
    rm -rf "$W"
}
trap cleanup EXIT

mkdir -p "$W/admin-data-v2/lifecycle"
: > "$W/admin-data-v2/lifecycle/lifecycle.lock"
flock -F -x "$W/admin-data-v2/lifecycle/lifecycle.lock" \
    sh -c 'printf READY > "$1/ready"; exec sleep 30' sh "$W" &
HOLDER_PID=$!
for _ in $(seq 1 50); do
    [ -f "$W/ready" ] && break
    sleep 0.1
done
[ -f "$W/ready" ] || { fail "flock holder did not acquire lock"; exit 1; }

set +e
(cd "$W" && AI_ENGKIT_SKIP_HOST_CHECK=1 SKIP_SYSTEM_CHECK=1 UPGRADE_SELF_UPDATED=1 \
    bash "$PROJECT_DIR/upgrade-v2.sh" --rollback /nonexistent) > "$W/out.log" 2>&1
RC=$?
set -e
if [ "$RC" -ne 0 ] && grep -Fq "Lifecycle operation already in progress" "$W/out.log"; then
    pass "upgrade-v2.sh refuses to run while the lifecycle lock is held"
else
    fail "upgrade-v2.sh did not report lifecycle lock conflict (rc=$RC)"
fi

echo ""
echo "PASS: $PASS  FAIL: $FAIL"
[ "$FAIL" -eq 0 ]
