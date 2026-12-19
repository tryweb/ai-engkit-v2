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

echo "PASS: stable channel uses latest; v2-dev and version tags remain intact"
