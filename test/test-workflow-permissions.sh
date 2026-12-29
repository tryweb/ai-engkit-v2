#!/usr/bin/env bash
# test-workflow-permissions.sh — static least-privilege + storage guardrails for
# the release-surface GitHub Actions workflows.
#
# Contract:
#   * Every job declares (or inherits) explicit, minimal token permissions;
#     the exact effective permission map per job is pinned, so any silent
#     expansion (e.g. adding contents: write to a scan job) fails the test.
#   * GHCR logins declare packages: read|write; every job that pushes image
#     tags or buildx registry cache declares packages: write.
#   * CI is artifact-free (registry handoff): no docker save, no
#     upload-artifact/download-artifact in ci.yml.
#   * Build caches use type=registry, never type=gha (Actions storage).
#   * Every upload-artifact sets retention-days; image tarballs use <= 1 day.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

python3 - "$ROOT" <<'PY'
import pathlib
import sys

import yaml

root = pathlib.Path(sys.argv[1])
workflow_dir = root / ".github" / "workflows"

# Exact effective permission map for every job in the release surface.
EXPECTED = {
    "ci.yml": {
        "build-v2": {"contents": "read", "packages": "write"},
        "test-v2": {"contents": "read", "packages": "read"},
        "scan-v2": {"security-events": "write", "contents": "read", "packages": "read"},
        "push-v2": {"contents": "read", "packages": "write"},
        "release-v2": {"contents": "write"},
        "cleanup-ci-image": {"contents": "read", "packages": "write"},
    },
    "promote.yml": {
        "promote": {"contents": "write", "packages": "write"},
    },
    "dependency-update.yml": {
        "check-versions": {"contents": "read", "actions": "read"},
        "build-and-test": {"contents": "read", "packages": "write"},
        "scan-updated-image": {"contents": "read"},
        "handle-updates": {
            "contents": "write",
            "packages": "write",
            "issues": "write",
            "pull-requests": "write",
            "actions": "write",
        },
    },
    "bootstrap-baseline.yml": {
        "seed": {"packages": "write"},
    },
    "cleanup-ghcr.yml": {
        "prune": {"contents": "read", "packages": "write"},
    },
}

errors = []
checks = 0


def check(cond, msg):
    global checks
    checks += 1
    if not cond:
        errors.append(msg)


def effective_permissions(workflow, job):
    perms = job["permissions"] if "permissions" in job else workflow.get("permissions", {})
    if not isinstance(perms, dict):
        errors.append(f"unsupported permissions shorthand: {perms!r}")
        return {}
    return {str(k): str(v) for k, v in perms.items()}


workflows = {}
texts = {}
for name in EXPECTED:
    path = workflow_dir / name
    check(path.is_file(), f"{name}: workflow file missing")
    if not path.is_file():
        continue
    text = path.read_text(encoding="utf-8")
    # Ignore comment-only lines so explanatory notes never trip the guardrails.
    active = "\n".join(line for line in text.splitlines() if not line.lstrip().startswith("#"))
    texts[name] = active
    try:
        wf = yaml.safe_load(text)
    except yaml.YAMLError as exc:
        errors.append(f"{name}: invalid YAML: {exc}")
        continue
    workflows[name] = wf
    check("write-all" not in active, f"{name}: write-all permissions are forbidden")
    check("type=gha" not in active, f"{name}: cache type=gha counts toward Actions storage")

    actual_jobs = set(wf.get("jobs", {}))
    expected_jobs = set(EXPECTED[name])
    check(
        actual_jobs == expected_jobs,
        f"{name}: job set drift; expected {sorted(expected_jobs)}, got {sorted(actual_jobs)}",
    )

    for job_id in sorted(actual_jobs & expected_jobs):
        job = wf["jobs"][job_id]
        perms = effective_permissions(wf, job)
        check(bool(perms), f"{name}:{job_id}: no effective permissions (implicit broad token)")
        check(
            perms == EXPECTED[name][job_id],
            f"{name}:{job_id}: expected permissions {EXPECTED[name][job_id]}, got {perms}",
        )

        for step in job.get("steps", []) or []:
            uses = str(step.get("uses", ""))
            run = str(step.get("run", ""))
            with_ = step.get("with", {}) or {}

            if uses.startswith("docker/login-action"):
                check(
                    perms.get("packages") in ("read", "write"),
                    f"{name}:{job_id}: GHCR login without packages permission",
                )
            if "docker push" in run or "imagetools create" in run or "cache-to" in str(with_):
                check(
                    perms.get("packages") == "write",
                    f"{name}:{job_id}: pushes an image or build cache without packages: write",
                )
            if uses.startswith("actions/upload-artifact"):
                rd = with_.get("retention-days")
                check(rd is not None, f"{name}:{job_id}: upload-artifact missing retention-days")
                if rd is not None:
                    check(
                        int(rd) <= 14,
                        f"{name}:{job_id}: upload-artifact retention-days {rd} exceeds 14",
                    )
                    blob = f"{with_.get('name', '')} {with_.get('path', '')}".lower()
                    if "image" in blob:
                        check(
                            int(rd) <= 1,
                            f"{name}:{job_id}: image artifact retention-days {rd} exceeds 1",
                        )

# CI must hand the image to downstream jobs through GHCR, not artifacts.
ci_text = texts.get("ci.yml", "")
for token in ("docker save", "upload-artifact", "download-artifact"):
    check(token not in ci_text, f"ci.yml: found {token!r}; registry handoff must stay artifact-free")
check(
    "--cache-to \"type=registry,ref=${CACHE_REF},mode=max\"" in ci_text,
    "ci.yml: buildx registry cache write missing",
)
check(
    "PUSH_CACHE: ${{ github.event_name != 'pull_request' }}" in ci_text,
    "ci.yml: registry cache write must be gated off pull_request",
)
check(
    "cleanup-ci-image" in workflows.get("ci.yml", {}).get("jobs", {})
    and "continue-on-error: true" in ci_text,
    "ci.yml: temporary CI tag cleanup job must be best-effort",
)
check(
    "owner.type" in ci_text and "for scope in" not in ci_text,
    "ci.yml: cleanup must resolve owner type instead of probing orgs/users",
)
dep_text = texts.get("dependency-update.yml", "")
check(
    "cache-to: type=registry" in dep_text,
    "dependency-update.yml: buildx registry cache write missing",
)
check(
    "upload-sarif" not in dep_text and "sca-grype-dependency-update" not in dep_text,
    "dependency-update.yml: SARIF upload belongs to ci.yml scan-v2; a second category duplicates Security tab alerts",
)

# Scheduled GHCR prune workflow: must be scheduled + manually dispatchable,
# dry-run capable, and protect release/cache tags while pruning sha-*/ci-*.
cleanup_wf = workflows.get("cleanup-ghcr.yml", {})
triggers = cleanup_wf.get("on", cleanup_wf.get(True, {}))
check(isinstance(triggers, dict), "cleanup-ghcr.yml: missing triggers")
if isinstance(triggers, dict):
    check(
        any("cron" in entry for entry in triggers.get("schedule", []) or []),
        "cleanup-ghcr.yml: missing schedule trigger",
    )
    check("workflow_dispatch" in triggers, "cleanup-ghcr.yml: missing workflow_dispatch trigger")
    dispatch = triggers.get("workflow_dispatch")
    if isinstance(dispatch, dict):
        sha_default = dispatch.get("inputs", {}).get("sha_retention_days", {}).get("default")
        check(
            sha_default == 3,
            f"cleanup-ghcr.yml: sha_retention_days default must be 3, got {sha_default!r}",
        )
cleanup_text = texts.get("cleanup-ghcr.yml", "")
for token in ("dry_run", "DRY_RUN", "sha-", "ci-", "latest", "v2-dev", "bootstrap-baseline", "buildcache"):
    check(token in cleanup_text, f"cleanup-ghcr.yml: expected token {token!r} missing")
check(
    "gh api -X DELETE" in cleanup_text,
    "cleanup-ghcr.yml: package version deletion call missing",
)
check(
    "owner.type" in cleanup_text and "for scope in" not in cleanup_text,
    "cleanup-ghcr.yml: cleanup must resolve owner type instead of probing orgs/users",
)

if errors:
    for err in errors:
        print(f"FAIL: {err}", file=sys.stderr)
    print(f"FAILED: {len(errors)} of {checks} workflow permission checks", file=sys.stderr)
    sys.exit(1)

print(f"PASS: {checks} workflow permission/least-privilege and storage guardrails")
PY
