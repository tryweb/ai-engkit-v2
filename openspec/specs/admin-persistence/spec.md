# Admin persistence

## Purpose

Defines the persistent home for ai-admin runtime state under `/opt/ai-engkit/admin-data`.

## Requirements

### Requirement: Admin state persists in the admin-data directory

The ai-admin runtime SHALL persist its own state files — the provider key registry and the mTLS CA certificate — under `/opt/ai-engkit/admin-data`, mounted from the host's `admin-data-v2` directory in production and from the `admin-data-v2dev` named volume in dev. Files SHALL survive admin container recreation from any source (version update, `docker compose up -d --force-recreate`, reboot). No admin credential or state file SHALL be written to the container-local filesystem outside this directory, the `.env` file, or the `backups` directory.

#### Scenario: Provider registry survives recreation
- **WHEN** the admin container is recreated and the registry file exists under `/opt/ai-engkit/admin-data`
- **THEN** all stored provider keys and the active selection are still present

#### Scenario: mTLS CA certificate survives recreation
- **WHEN** an embedded CA certificate from a registration URL has been written to `/opt/ai-engkit/admin-data/center-ca.pem`
- **THEN** the file is still present after the admin container is recreated

### Requirement: Dev startup migrates the legacy provider-state directory

The V2 dev startup SHALL move an existing `provider-state/provider-keys.json` into `admin-data` when the destination does not already exist. A legacy path that is a directory SHALL be preserved with a timestamped suffix. The fresh V2 installer prepares the production `admin-data-v2` directory; it does not promise this dev migration for host data.

#### Scenario: Existing registry is migrated
- **WHEN** the V2 dev container starts with a legacy registry file at `provider-state/provider-keys.json` and no destination registry
- **THEN** the registry file is moved to `admin-data/provider-keys.json`

#### Scenario: Pre-upgrade backup includes the registry
- **WHEN** an upgrade runs via the admin UI
- **THEN** the pre-upgrade backup snapshot includes the provider key registry alongside the `.env` and compose files
