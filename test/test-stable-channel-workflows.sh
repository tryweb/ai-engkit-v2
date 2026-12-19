#!/usr/bin/env bash
set -euo pipefail

CI=".github/workflows/ci.yml"
PROMOTE=".github/workflows/promote.yml"

grep -Fq 'docker pull "${IMAGE}:latest"' "$CI"
! grep -Fq 'docker pull "${IMAGE}:v2"' "$CI"
grep -Fq 'echo "channel=latest"' "$PROMOTE"
grep -Fq 'docker tag "${IMAGE}:${VERSION}" "${IMAGE}:latest"' "$PROMOTE"
grep -Fq 'docker push "${IMAGE}:latest"' "$PROMOTE"
! grep -Fq '"${IMAGE}:v2"' "$PROMOTE"
grep -Fq 'VERSION="v2-dev"' "$CI"
grep -Fq 'docker tag ai-engkit-ai-v2dev "${IMAGE}:${GITHUB_REF_NAME}"' "$CI"

# Manual dispatches run the candidate through build, integration test, and scan,
# checking out the same explicit candidate SHA in each job.
grep -Fq "github.event_name == 'workflow_dispatch'" "$CI"
grep -Fq "if: github.event_name != 'pull_request' && needs.build-v2.result == 'success'" "$CI"
test "$(grep -Fc 'ref: ${{ inputs.head_sha || github.event.pull_request.head.sha || github.sha }}' "$CI")" -eq 3
# Candidate dispatch scans must not publish SARIF into the production category.
grep -Fq "if: always() && github.event_name != 'workflow_dispatch'" "$CI"

# Run the exact baseline-selection shell block with a fake Docker CLI.
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
awk '/# baseline-selection-start/{capture=1; next} /# baseline-selection-end/{capture=0} capture' "$CI" |
  sed 's/${{ env.REGISTRY }}/ghcr.io/; s/${GITHUB_REPOSITORY,,}/owner\/repo/' > "$tmp/select.sh"
mkdir "$tmp/bin"
cat > "$tmp/bin/docker" <<'DOCKER'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$DOCKER_LOG"
[[ "$2" != "$FAIL_PULL" ]]
DOCKER
chmod +x "$tmp/bin/docker"
run_select() {
  : > "$tmp/output"
  : > "$tmp/pulls"
  PATH="$tmp/bin:$PATH" GITHUB_OUTPUT="$tmp/output" DOCKER_LOG="$tmp/pulls" \
    FAIL_PULL="${FAIL_PULL:-}" V2_BASELINE_IMAGE="${V2_BASELINE_IMAGE:-}" \
    EVENT_NAME="${EVENT_NAME:-push}" GITHUB_REPOSITORY=owner/repo bash "$tmp/select.sh"
}
V2_BASELINE_IMAGE=ghcr.io/example/baseline:v3 EVENT_NAME=workflow_dispatch run_select
grep -Fq 'image=ghcr.io/example/baseline:v3' "$tmp/output"
grep -Fxq 'pull ghcr.io/example/baseline:v3' "$tmp/pulls"
! grep -Eq 'latest|bootstrap' "$tmp/pulls"

FAIL_PULL=ghcr.io/owner/repo:latest run_select
grep -Fq 'image=ghcr.io/owner/repo:bootstrap-baseline-v2.1.0' "$tmp/output"

if V2_BASELINE_IMAGE=not-a-ghcr-ref EVENT_NAME=workflow_dispatch run_select; then
  echo "FAIL: invalid override unexpectedly succeeded" >&2
  exit 1
fi
[[ ! -s "$tmp/pulls" ]]

if FAIL_PULL=ghcr.io/example/baseline:v3 V2_BASELINE_IMAGE=ghcr.io/example/baseline:v3 EVENT_NAME=workflow_dispatch run_select; then
  echo "FAIL: unpullable override unexpectedly succeeded" >&2
  exit 1
fi
grep -Fxq 'pull ghcr.io/example/baseline:v3' "$tmp/pulls"
! grep -Eq 'latest|bootstrap' "$tmp/pulls"

echo "PASS: stable channel uses latest; v2-dev and version tags remain intact"
