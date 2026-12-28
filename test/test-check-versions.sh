#!/usr/bin/env bash
# test-check-versions.sh — offline regression harness for the shared checker.
#
# Exercises the REAL .opencode/scripts/check-versions.sh offline: curl, gh, and
# docker shims (test/fixtures/check-versions/bin) are prepended to PATH and
# serve fixture responses.
#
# Contract under test:
#   * check-versions.sh json emits a BUN_VERSION row derived from the pinned
#     OPENCHAMBER_VERSION: fetch upstream OpenChamber's package.json at that
#     git tag (bare tag primary, "v"-prefixed tag as fallback) and read the
#     bun version from its packageManager field ("bun@X.Y.Z").
#     - pinned == derived => "current"; behind OR ahead => "outdated";
#       missing/invalid packageManager => "check_failed"; v-tag fallback works.
#   * CHECK_BUN_FROM_CANDIDATE=1 derives the Bun target from the candidate
#     (latest) OpenChamber tag instead of the pinned tag (CI semantics).
#   * Row `update` is Dockerfile-ready: GIT_GRAPH_VERSION keeps its v prefix
#     while comparison `latest` stays bare.
#   * `json --ci` emits {pins, apt_upgradable, apt_summary, snapshot} with the
#     unified snapshot schema; plain `json` stays a map keyed by ARG name.
#   * Docker-unavailable degrades to an empty APT map without failing.
#   * .github/workflows/dependency-update.yml consumes the shared checker and
#     carries no inline pin registry; every dependency version ARG in the real
#     Dockerfile is reported by the checker.
#
# Exits 0 when all cases pass, 1 otherwise.
set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CHECKER="$REPO_ROOT/.opencode/scripts/check-versions.sh"
WORKFLOW="$REPO_ROOT/.github/workflows/dependency-update.yml"
FIXTURES="$REPO_ROOT/test/fixtures/check-versions"
MOCK_BIN="$FIXTURES/bin"

PASS=0
FAIL=0

RED='\033[0;31m'
GREEN='\033[0;32m'
NC='\033[0m'

pass() { PASS=$((PASS + 1)); echo -e "  ${GREEN}PASS${NC} $1"; }
fail() { FAIL=$((FAIL + 1)); echo -e "  ${RED}FAIL${NC} $1"; }

assert_eq() {
  local label="$1" expected="$2" actual="$3"
  if [ "$expected" = "$actual" ]; then
    pass "$label"
  else
    fail "$label (expected='$expected', actual='$actual')"
  fi
}

command -v jq >/dev/null 2>&1 || { echo "ERROR: jq is required" >&2; exit 2; }
[ -f "$CHECKER" ]  || { echo "ERROR: checker not found: $CHECKER" >&2; exit 2; }
[ -x "$MOCK_BIN/curl" ] || { echo "ERROR: curl shim not executable: $MOCK_BIN/curl" >&2; exit 2; }

# Run the real checker against a fixture Dockerfile with mocked curl.
# $1 = fixture Dockerfile, $2 = CV_PKG_MODE
run_checker() {
  CV_FIXTURE_DIR="$FIXTURES" CV_PKG_MODE="$2" CHECK_VERSIONS_TIMEOUT=5 \
    PATH="$MOCK_BIN:$PATH" bash "$CHECKER" json "$1" 2>/dev/null
}

json_field() { # $1 = json, $2 = jq expression
  printf '%s' "$1" | jq -r "$2" 2>/dev/null || echo "unparseable"
}

# Run the real checker in V2-line mode against a fixture Dockerfile + compose.
run_checker_v2() { # $1 = fixture Dockerfile, $2 = fixture compose
  CV_FIXTURE_DIR="$FIXTURES" CV_PKG_MODE="${3:-aligned}" CHECK_VERSIONS_TIMEOUT=5 \
    CHECK_V2_LINE=1 CHECK_COMPOSE_FILE="$2" \
    PATH="$MOCK_BIN:$PATH" bash "$CHECKER" json "$1" 2>/dev/null
}

# Run the checker in CI JSON mode with the mock bin (curl/gh/docker shims).
run_checker_ci() { # $1 = dockerfile, $2 = compose fixture, $3 = pkg mode, $4 = candidate(0/1)
  local candidate="${4:-0}" extra=()
  [[ "$candidate" == "1" ]] && extra+=(CHECK_BUN_FROM_CANDIDATE=1)
  env "${extra[@]}" CV_FIXTURE_DIR="$FIXTURES" CV_PKG_MODE="${3:-aligned}" \
    CHECK_VERSIONS_TIMEOUT=5 CHECK_V2_LINE=1 CHECK_COMPOSE_FILE="$2" \
    PATH="$MOCK_BIN:$PATH" bash "$CHECKER" json --ci "$1" 2>/dev/null
}

# Same, but with a PATH that has no docker (Docker-unavailable degradation).
run_checker_ci_nodocker() { # $1 = dockerfile, $2 = compose fixture
  local tmpdir tool b
  tmpdir="$(mktemp -d)"
  for tool in awk sed grep python3 date mktemp rm cat sort tr head tail wc cut env bash; do
    b="$(command -v "$tool" 2>/dev/null || true)"
    [[ -n "$b" ]] && ln -s "$b" "$tmpdir/$tool"
  done
  cp "$MOCK_BIN/curl" "$MOCK_BIN/gh" "$tmpdir/"
  chmod +x "$tmpdir/curl" "$tmpdir/gh"
  CV_FIXTURE_DIR="$FIXTURES" CV_PKG_MODE="aligned" CHECK_VERSIONS_TIMEOUT=5 \
    CHECK_V2_LINE=1 CHECK_COMPOSE_FILE="$2" \
    PATH="$tmpdir" "$(command -v bash)" "$CHECKER" json --ci "$1" 2>/dev/null
  local rc=$?
  rm -rf "$tmpdir"
  return "$rc"
}

assert_bun_status() { # $1 = label, $2 = expected status, $3 = dockerfile, $4 = mode
  local label="$1" expected="$2" dockerfile="$3" mode="$4" out status
  out="$(run_checker "$dockerfile" "$mode")"
  [ -n "$out" ] || out='{}'
  status="$(json_field "$out" '.BUN_VERSION.status // "absent"')"
  assert_eq "$label" "$expected" "$status"
}

echo "== check-versions.sh derived BUN_VERSION cases =="

assert_bun_status "bun-aligned-is-current" "current" \
  "$FIXTURES/Dockerfile.aligned" "aligned"

assert_bun_status "bun-behind-is-outdated" "outdated" \
  "$FIXTURES/Dockerfile.behind" "aligned"

assert_bun_status "bun-ahead-is-outdated" "outdated" \
  "$FIXTURES/Dockerfile.ahead" "aligned"

assert_bun_status "bun-missing-packageManager-is-check_failed" "check_failed" \
  "$FIXTURES/Dockerfile.aligned" "missing-pm"

assert_bun_status "bun-invalid-packageManager-is-check_failed" "check_failed" \
  "$FIXTURES/Dockerfile.aligned" "invalid-pm"

assert_bun_status "bun-vtag-fallback-resolves" "current" \
  "$FIXTURES/Dockerfile.aligned" "vtag-fallback"

echo "== fixture sanity (mock plumbing) =="

aligned_out="$(run_checker "$FIXTURES/Dockerfile.aligned" "aligned")"
assert_eq "openchamber-row-is-current" "current" \
  "$(json_field "$aligned_out" '.OPENCHAMBER_VERSION.status // "absent"')"
assert_eq "bun-derived-version-surfaced" "1.3.14" \
  "$(json_field "$aligned_out" '.BUN_VERSION.latest // "absent"')"

echo "== V2 line mode (CHECK_V2_LINE=1) =="

# The V2 compose is the source of truth for the pins it overrides; the
# OMO pin is dropped (D1: the v2 line carries no OMO runtime).
v2_out="$(run_checker_v2 "$FIXTURES/Dockerfile.v2" "$FIXTURES/compose.dev.yml")"
[ -n "$v2_out" ] || v2_out='{}'
assert_eq "v2-openchamber-pin-comes-from-compose" "2.1.1" \
  "$(json_field "$v2_out" '.OPENCHAMBER_VERSION.pinned // "absent"')"
assert_eq "v2-opencode-cli-pin-comes-from-compose" "2.0.24" \
  "$(json_field "$v2_out" '.OPENCODE_CLI_VERSION.pinned // "absent"')"
assert_eq "v2-drops-omo-pin" "absent" \
  "$(json_field "$v2_out" '.OH_MY_OPENAGENT_VERSION.pinned // "absent"')"
assert_eq "v2-superseded-opencode-row-absent" "absent" \
  "$(json_field "$v2_out" '.OPENCODE_VERSION.pinned // "absent"')"

echo "== candidate Bun target (CHECK_BUN_FROM_CANDIDATE) =="

# Fixture: OPENCHAMBER pinned 1.17.0 (bun 1.3.13), candidate 1.18.0 (bun 1.3.14).
candidate_default="$(run_checker "$FIXTURES/Dockerfile.candidate-bun" "candidate-bun")"
assert_eq "candidate-bun-default-uses-pinned-tag" "current" \
  "$(json_field "$candidate_default" '.BUN_VERSION.status // "absent"')"
candidate_mode="$(CV_FIXTURE_DIR="$FIXTURES" CV_PKG_MODE="candidate-bun" CHECK_VERSIONS_TIMEOUT=5 \
  CHECK_BUN_FROM_CANDIDATE=1 PATH="$MOCK_BIN:$PATH" \
  bash "$CHECKER" json "$FIXTURES/Dockerfile.candidate-bun" 2>/dev/null)"
assert_eq "candidate-bun-mode-uses-candidate-tag" "outdated" \
  "$(json_field "$candidate_mode" '.BUN_VERSION.status // "absent"')"
assert_eq "candidate-bun-mode-reports-candidate-target" "1.3.14" \
  "$(json_field "$candidate_mode" '.BUN_VERSION.latest // "absent"')"

echo "== update-ready value (GIT_GRAPH_VERSION v prefix) =="

gitgraph_out="$(run_checker "$FIXTURES/Dockerfile.gitgraph" "aligned")"
[ -n "$gitgraph_out" ] || gitgraph_out='{}'
assert_eq "gitgraph-status-outdated" "outdated" \
  "$(json_field "$gitgraph_out" '.GIT_GRAPH_VERSION.status // "absent"')"
assert_eq "gitgraph-latest-is-bare" "1.2.1" \
  "$(json_field "$gitgraph_out" '.GIT_GRAPH_VERSION.latest // "absent"')"
assert_eq "gitgraph-update-keeps-v-prefix" "v1.2.1" \
  "$(json_field "$gitgraph_out" '.GIT_GRAPH_VERSION.update // "absent"')"

echo "== json --ci payload =="

ci_out="$(run_checker_ci "$FIXTURES/Dockerfile.v2" "$FIXTURES/compose.dev.yml" "aligned" 0)"
[ -n "$ci_out" ] || ci_out='{}'
assert_eq "ci-payload-pins-present" "2.1.1" \
  "$(json_field "$ci_out" '.pins.OPENCHAMBER_VERSION.pinned // "absent"')"
assert_eq "ci-payload-pin-has-update-key" "true" \
  "$(printf '%s' "$ci_out" | jq -r '(.pins.OPENCHAMBER_VERSION | has("update")) | tostring' 2>/dev/null || echo unparseable)"
assert_eq "ci-payload-apt-map-dpkg" "1.22.6ubuntu6.7" \
  "$(json_field "$ci_out" '.apt_upgradable.dpkg // "absent"')"
assert_eq "ci-payload-apt-summary" "2 packages have updates" \
  "$(json_field "$ci_out" '(.apt_summary | split(":")[0]) // "absent"')"
assert_eq "ci-payload-apt-summary-lists-available-version" "1.22.6ubuntu6.7" \
  "$(json_field "$ci_out" '(.apt_summary | capture("dpkg \\((?<v>[^)]+)\\)").v) // "absent"')"
assert_eq "ci-payload-snapshot-pinned" "2.1.1" \
  "$(json_field "$ci_out" '.snapshot.pinned.OPENCHAMBER_VERSION // "absent"')"
assert_eq "ci-payload-snapshot-latest-codegraph" "1.6.7" \
  "$(json_field "$ci_out" '.snapshot.latest.CODEGRAPH_VERSION // "absent"')"
assert_eq "ci-payload-snapshot-apt-packages" "1.22.6ubuntu6.7" \
  "$(json_field "$ci_out" '.snapshot.apt_upgradable.packages.dpkg // "absent"')"
assert_eq "ci-payload-snapshot-apt-time-present" "present" \
  "$(printf '%s' "$ci_out" | jq -r 'if (.snapshot.apt_upgradable.snapshot_time // "") != "" then "present" else "absent" end' 2>/dev/null || echo unparseable)"
plain_out="$(run_checker "$FIXTURES/Dockerfile.aligned" "aligned")"
assert_eq "plain-json-stays-pin-map" "absent" \
  "$(json_field "$plain_out" '.pins // "absent"')"
assert_eq "plain-json-rows-keep-legacy-fields" "current" \
  "$(json_field "$plain_out" '.BUN_VERSION.status // "absent"')"

nodocker_out="$(run_checker_ci_nodocker "$FIXTURES/Dockerfile.v2" "$FIXTURES/compose.dev.yml")"
[ -n "$nodocker_out" ] || nodocker_out='{}'
assert_eq "ci-nodocker-apt-map-empty" "{}" \
  "$(printf '%s' "$nodocker_out" | jq -c '.apt_upgradable' 2>/dev/null || echo unparseable)"
assert_eq "ci-nodocker-summary-up-to-date" "All packages are up to date" \
  "$(json_field "$nodocker_out" '.apt_summary // "absent"')"
assert_eq "ci-nodocker-snapshot-keeps-schema" "{}" \
  "$(printf '%s' "$nodocker_out" | jq -c '.snapshot.apt_upgradable.packages' 2>/dev/null || echo unparseable)"

echo "== GIT_GRAPH_VERSION registry =="

if grep -q 'GIT_GRAPH_VERSION.*MltStephane/openchamber-git-graph' "$CHECKER"; then
  pass "checker-looks-up-GIT_GRAPH_VERSION"
else
  fail "checker-looks-up-GIT_GRAPH_VERSION (lookup arm missing in $CHECKER)"
fi

if grep -q 'get_github_tag_latest' "$CHECKER"; then
  pass "checker-has-tag-fallback-lookup"
else
  fail "checker-has-tag-fallback-lookup (get_github_tag_latest missing in $CHECKER)"
fi

echo "== CI workflow contract =="

if grep -Fq 'check-versions.sh json --ci' "$WORKFLOW"; then
  pass "ci-workflow-calls-shared-checker-ci-json"
else
  fail "ci-workflow-calls-shared-checker-ci-json (shared checker invocation missing in $WORKFLOW)"
fi

if grep -Eq 'CHECK_V2_LINE([:=])' "$WORKFLOW" && grep -Eq 'CHECK_BUN_FROM_CANDIDATE([:=])' "$WORKFLOW"; then
  pass "ci-workflow-sets-checker-mode-flags"
else
  fail "ci-workflow-sets-checker-mode-flags (V2 / candidate Bun flags missing in $WORKFLOW)"
fi

if grep -qE '^[[:space:]]+[A-Z_|]+_VERSION\)[[:space:]]+source=' "$WORKFLOW"; then
  fail "ci-workflow-has-inline-pin-registry (inline source mapping found in $WORKFLOW)"
else
  pass "ci-workflow-has-no-inline-pin-registry"
fi

if grep -q '_expected_count' "$WORKFLOW"; then
  fail "ci-workflow-has-no-inline-pin-count (found _expected_count in $WORKFLOW)"
else
  pass "ci-workflow-has-no-inline-pin-count"
fi

echo "== Dockerfile pin coverage =="

# Every dependency version ARG in the real Dockerfile must be reported by the
# shared checker JSON (local image-label ARGs like AI_ENGKIT_VERSION are not
# upstream pins and are excluded).
pins_fixture="$(mktemp)"
grep -E '^ARG [A-Z0-9_]+_VERSION=' "$REPO_ROOT/Dockerfile" \
  | grep -v '^ARG AI_ENGKIT_VERSION=' > "$pins_fixture"
expected_pins="$(awk -F'[ =]' '/^ARG /{print $2}' "$pins_fixture")"
pins_json="$(CV_FIXTURE_DIR="$FIXTURES" CV_PKG_MODE="aligned" CHECK_VERSIONS_TIMEOUT=5 \
  PATH="$MOCK_BIN:$PATH" bash "$CHECKER" json "$pins_fixture" 2>/dev/null)"
[ -n "$pins_json" ] || pins_json='{}'
while IFS= read -r pin; do
  [[ -z "$pin" ]] && continue
  if printf '%s' "$pins_json" | jq -e --arg n "$pin" 'has($n)' >/dev/null 2>&1; then
    pass "checker-reports-$pin"
  else
    fail "checker-reports-$pin (missing from checker JSON output)"
  fi
done <<< "$expected_pins"
rm -f "$pins_fixture"

echo ""
echo "passed: $PASS    failed: $FAIL"
[ "$FAIL" -eq 0 ]
