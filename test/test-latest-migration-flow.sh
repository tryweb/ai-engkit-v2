#!/usr/bin/env bash
set -uo pipefail

# End-to-end coverage for the legacy AI_ENGKIT_VERSION=v2 -> latest migration.
# Runs the real upgrade-v2.sh against temporary installations and fake docker /
# curl binaries; it never contacts a registry or starts a real deployment.

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
BIN="$WORK/bin"
mkdir -p "$BIN"
PASS=0
FAIL=0
pass() { PASS=$((PASS + 1)); echo "  PASS $1"; }
fail() { FAIL=$((FAIL + 1)); echo "  FAIL $1"; }

cat > "$BIN/docker" <<'FAKE_DOCKER'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$FAKE_DOCKER_LOG"
case " $* " in
  *" compose version "*) echo "Docker Compose version v2.30.0" ;;
  *" config "*)
    if [[ "$*" == *" -f "*"-f "* ]]; then
      printf '%s\n' '{"services":{"ai-dev":{"image":"fixture/new-repo:latest"},"ai-admin":{"image":"fixture/new-admin:latest","volumes":[{"type":"bind","source":"/fixture/admin-data-v2/upgrade-base.yml","target":"/opt/ai-engkit/compose-upgrade-base.yml","read_only":false},{"type":"bind","source":"/fixture/extensions","target":"/opt/ai-engkit/extensions","read_only":true}]}}}'
    else
      printf '%s\n' "$FAKE_OVERLAY_JSON"
    fi ;;
  *" ps -q "*) : ;;
  *" --status running "*) printf 'ai-engkit-v2\nai-engkit-admin-v2\n' ;;
esac
exit 0
FAKE_DOCKER
chmod +x "$BIN/docker"

cat > "$BIN/curl" <<'FAKE_CURL'
#!/usr/bin/env bash
url="" dest=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    -o) dest="$2"; shift 2 ;;
    -*) shift ;;
    *) url="$1"; shift ;;
  esac
done
case "$url" in
  */docker-compose.yml)
    if [ "${FAKE_CURL_FAIL_COMPOSE:-0}" = 1 ]; then exit 22; fi
    # Distinct new repository fixture proves the downloaded compose is used.
    cat > "$dest" <<'YAML'
services:
  ai-dev:
    image: fixture/new-repo:${AI_ENGKIT_VERSION:-latest}
YAML
    ;;
  */.env.example) printf 'BACKUP_RETENTION=5\n' > "$dest" ;;
  *) : > "$dest" ;;
esac
exit 0
FAKE_CURL
chmod +x "$BIN/curl"

make_install() {
  local d="$1" overlay="${2:-}"
  mkdir -p "$d/admin-data-v2"
  cp "$PROJECT_DIR/upgrade-v2.sh" "$d/upgrade-v2.sh"
  printf 'services:\n  ai-dev:\n    image: fixture/old-repo:v2\n' > "$d/docker-compose.yml"
  printf 'services:\n  ai-dev:\n    image: fixture/old-repo:v2\n' > "$d/admin-data-v2/upgrade-base.yml"
  {
    printf 'BACKUP_RETENTION=5\nAI_ENGKIT_VERSION=v2\n'
    [ -n "$overlay" ] && printf 'AI_ENGKIT_COMPOSE_OVERLAY=%s\n' "$overlay"
  } > "$d/.env"
  if [ -n "$overlay" ]; then
    mkdir -p "$d/extensions"
    printf 'services:\n  ai-dev:\n    environment:\n      FIXTURE: yes\n' > "$d/extensions/$overlay"
  fi
}

make_install_legacy() {
  local d="$1" overlay="${2:-}"
  mkdir -p "$d/admin-data-v2"
  cp "$PROJECT_DIR/upgrade-v2.sh" "$d/upgrade-v2.sh"
  printf 'services:\n  ai-dev:\n    image: ghcr.io/tryweb/ai-engkit:v2.1.1\n' > "$d/docker-compose.v2.yml"
  printf 'services:\n  ai-dev:\n    image: ghcr.io/tryweb/ai-engkit:v2.1.1\n' > "$d/admin-data-v2/upgrade-base.yml"
  {
    printf 'BACKUP_RETENTION=5\nAI_ENGKIT_VERSION=v2.1.1\n'
    [ -n "$overlay" ] && printf 'AI_ENGKIT_COMPOSE_OVERLAY=%s\n' "$overlay"
  } > "$d/.env.v2"
  if [ -n "$overlay" ]; then
    mkdir -p "$d/extensions"
    printf 'services:\n  ai-dev:\n    environment:\n      FIXTURE: yes\n' > "$d/extensions/$overlay"
  fi
}

run_upgrade() {
  local d="$1" fail_download="${2:-0}"
  ( cd "$d" &&
    env -u AI_ENGKIT_VERSION PATH="$BIN:$PATH" SKIP_SYSTEM_CHECK=1 UPGRADE_SELF_UPDATED=1 AI_ENGKIT_SKIP_HOST_CHECK=1 \
      FAKE_DOCKER_LOG="$d/docker.log" FAKE_CURL_FAIL_COMPOSE="$fail_download" \
      FAKE_OVERLAY_JSON='{"services":{"ai-dev":{"environment":{"FIXTURE":"yes"}}}}' \
      FAKE_MERGED_JSON='{"services":{"ai-dev":{"image":"fixture/new-repo:latest"},"ai-admin":{"image":"fixture/new-admin:latest","volumes":[{"type":"bind","source":"/fixture/admin-data-v2/upgrade-base.yml","target":"/opt/ai-engkit/compose-upgrade-base.yml","read_only":false},{"type":"bind","source":"/fixture/extensions","target":"/opt/ai-engkit/extensions","read_only":true}]}}}' \
      bash ./upgrade-v2.sh >out.log 2>&1 )
}

echo "== Latest-version migration flow =="
for mode in base overlay; do
  D="$WORK/$mode"
  if [ "$mode" = overlay ]; then make_install "$D" extension.yml; else make_install "$D"; fi
  if run_upgrade "$D"; then pass "$mode upgrade completed"; else fail "$mode upgrade failed"; tail -8 "$D/out.log"; continue; fi
  BACKUP="$(find "$D" -maxdepth 1 -type d -name 'backup_v2_*' -print -quit)"
  if [ -n "$BACKUP" ] &&
     grep -q 'fixture/old-repo:v2' "$BACKUP/docker-compose.yml" &&
     grep -q 'AI_ENGKIT_VERSION=v2' "$BACKUP/.env"; then
    pass "$mode backup preserves old compose and env"
  else fail "$mode backup missing original env/compose"; fi
  grep -qx 'AI_ENGKIT_VERSION=latest' "$D/.env" &&
    pass "$mode env explicitly migrated to latest" || fail "$mode env migration missing"
  grep -q 'fixture/new-repo:' "$D/docker-compose.yml" &&
    { [ "$mode" = base ] && pass "$mode uses downloaded new repository compose fixture" || true; } ||
    { [ "$mode" = base ] && fail "$mode did not switch to new repository compose"; }
  if [ "$mode" = overlay ]; then
    grep -q 'fixture/new-repo:' "$D/admin-data-v2/upgrade-base.yml" &&
      pass "$mode uses downloaded fixture in staged base" || fail "$mode staged base lacks downloaded repository"
    grep -Fq -- '-f ./admin-data-v2/upgrade-base.yml -f' "$D/docker.log" &&
      pass "$mode pull selects staged base plus overlay" || fail "$mode pull did not select staged base plus overlay"
  else
    grep -Fq -- '-f docker-compose.yml pull' "$D/docker.log" &&
      pass "$mode pull selects downloaded base compose" || fail "$mode pull did not select downloaded compose"
  fi
  if [ "$mode" = overlay ]; then
    grep -q 'fixture/new-repo:\${AI_ENGKIT_VERSION:-latest}' "$D/admin-data-v2/upgrade-base.yml" &&
      pass "$mode staged compose keeps dynamic version tag" || fail "$mode staged compose interpolation missing"
  else
    grep -q 'fixture/new-repo:\${AI_ENGKIT_VERSION:-latest}' "$D/docker-compose.yml" &&
      pass "$mode compose keeps dynamic version tag" || fail "$mode compose interpolation missing"
  fi
done

# Legacy old-repository layout: backup first, convert filenames to the
# standard names, migrate the explicit old pin to latest, then upgrade.
for mode in legacy-base legacy-overlay; do
  D="$WORK/$mode"
  if [ "$mode" = legacy-overlay ]; then make_install_legacy "$D" extension.yml; else make_install_legacy "$D"; fi
  if run_upgrade "$D"; then pass "$mode upgrade completed"; else fail "$mode upgrade failed"; tail -12 "$D/out.log"; continue; fi
  BACKUP="$(find "$D" -maxdepth 1 -type d -name 'backup_v2_*' -print -quit)"
  if [ -n "$BACKUP" ] &&
     grep -q 'ghcr.io/tryweb/ai-engkit:v2.1.1' "$BACKUP/docker-compose.v2.yml" &&
     grep -qx 'AI_ENGKIT_VERSION=v2.1.1' "$BACKUP/.env.v2" &&
     [ -f "$BACKUP/legacy-layout.txt" ]; then
    pass "$mode backup preserves legacy originals and manifest"
  else fail "$mode backup missing legacy originals or manifest"; fi
  grep -qx 'AI_ENGKIT_VERSION=latest' "$D/.env" &&
    pass "$mode env migrated to latest under standard name" || fail "$mode env migration missing"
  { [ ! -e "$D/.env.v2" ] && [ ! -e "$D/docker-compose.v2.yml" ]; } &&
    pass "$mode legacy filenames removed from install root" || fail "$mode legacy filenames remain"
  grep -q 'fixture/new-repo:' "$D/docker-compose.yml" &&
    pass "$mode uses downloaded new-repository compose" ||
    fail "$mode did not switch to new repository compose"
  if [ "$mode" = legacy-overlay ]; then
    grep -q 'fixture/new-repo:' "$D/admin-data-v2/upgrade-base.yml" &&
      pass "$mode staged base uses new repository" || fail "$mode staged base lacks new repository"
    grep -Fq -- '-f ./admin-data-v2/upgrade-base.yml -f' "$D/docker.log" &&
      pass "$mode pull selects staged base plus overlay" || fail "$mode pull did not select staged base plus overlay"
  fi
done

# A distinct explicit pin must not be rewritten by the migration.
D="$WORK/pinned"; make_install "$D"
sed -i 's/AI_ENGKIT_VERSION=v2/AI_ENGKIT_VERSION=v2.7.3/' "$D/.env"
if run_upgrade "$D" &&
   grep -qx 'AI_ENGKIT_VERSION=v2.7.3' "$D/.env"; then
  pass "explicit non-legacy version pin remains unchanged"
else fail "explicit non-legacy version pin was changed"; fi

# Failed compose download must leave both live files untouched and retain backup.
D="$WORK/failure"; make_install "$D"
if run_upgrade "$D" 1; then
  fail "failed compose download unexpectedly succeeded"
else
  pass "failed compose download is refused"
fi
grep -qx 'AI_ENGKIT_VERSION=v2' "$D/.env" &&
  grep -q 'fixture/old-repo:v2' "$D/docker-compose.yml" &&
  pass "failure leaves original env and compose intact" ||
  fail "failure mutated original env or compose"
[ -n "$(find "$D" -maxdepth 1 -type d -name 'backup_v2_*' -print -quit)" ] &&
  pass "failure preserves pre-upgrade backup" || fail "failure did not keep backup"

echo
echo "PASS: $PASS  FAIL: $FAIL"
[ "$FAIL" -eq 0 ]
