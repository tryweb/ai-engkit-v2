# CI Workflow Missing .env File Causes docker compose Failure

## Context

ai-engkit uses `docker-compose.dev.yml` for both CI integration tests and the dependency-update workflow. The `ai-admin` service in `docker-compose.dev.yml` has:

```yaml
ai-admin:
  env_file:
    - .env.dev
```

This is a **required** `env_file` (no `required: false`), so `docker compose --env-file .env.dev -f docker-compose.dev.yml up -d` fails if `.env.dev` doesn't exist. (Pre-rename spelling was `.env`; the dev env source is `.env.dev` since production owns `.env`.)

## Problem

The `dependency-update.yml` workflow's `build-and-test` job runs `docker compose up -d` without first creating the dev env file. This causes:

```
env file /home/runner/work/ai-engkit/ai-engkit/.env not found:
stat /home/runner/work/ai-engkit/ai-engkit/.env: no such file or directory
```

The `ci.yml` workflow avoids this by having an explicit step (current spelling; the original incident predates the `.env.dev` rename):

```yaml
- name: Create .env.dev for CI
  run: |
    cp .env.example .env.dev
    sed -i 's/^ADMIN_PASSWORD=.*/ADMIN_PASSWORD=testadmin123/' .env.dev
```

The dependency-update workflow was missing this step.

## Solution

Add the same "Create .env.dev for CI" step to `dependency-update.yml` `build-and-test` job, before the "Start services" step:

```yaml
- name: Create .env.dev for CI
  run: |
    cp .env.example .env.dev
    sed -i 's/^ADMIN_PASSWORD=.*/ADMIN_PASSWORD=testadmin123/' .env.dev
```

## Why It Works

- `docker-compose.dev.yml` has `env_file: - .env.dev` on `ai-admin` (required by default)
- `ai-dev` has `env_file: - path: .env.dev, required: false` (optional, won't fail)
- Creating `.env.dev` from `.env.example` before `docker compose up` satisfies the `ai-admin` requirement
- The `.env.dev` file persists through the job, so the Cleanup step (`docker compose down`) also works

## Side Effects / Tradeoffs

- None. This is a minimal fix that matches the existing CI workflow pattern.
- The `.env.dev` file is gitignored, so it doesn't affect the repository.

## Evidence

- Failed run: https://github.com/tryweb/ai-engkit/actions/runs/30223302782
- Error: `env file .env not found: stat .env: no such file or directory`
- Fix: Added "Create .env for CI" step before "Start services"
- Both `ci.yml` and `dependency-update.yml` now have identical `.env.dev` creation steps

## Related Files

- `.github/workflows/dependency-update.yml` (line 463-466: added step)
- `.github/workflows/ci.yml` (line 82-85: existing pattern)
- `docker-compose.dev.yml` (line 42: `ai-admin` env_file requirement)

## Tags

- ci
- docker-compose
- env-file
- workflow
- troubleshooting
