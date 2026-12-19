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

echo "PASS: stable channel uses latest; v2-dev and version tags remain intact"
