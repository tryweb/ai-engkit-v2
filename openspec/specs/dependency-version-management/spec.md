# dependency-version-management Specification

## Purpose

Pinned-dependency version detection, update-ready value derivation, and snapshot data are defined once in the shared checker and consumed by both local interactive updates and the scheduled dependency-update workflow, so pin registration and CI behavior cannot drift apart.

## Requirements

### Requirement: Shared checker is the single version source of truth

The dependency-update workflow's version-check job SHALL obtain all pinned-version facts by invoking the repository's shared version checker script in V2 mode; the workflow SHALL NOT embed its own copy of the pin registry, upstream source mapping, version comparison, locked-pair guard, or derived-Bun resolution.

#### Scenario: Workflow consumes checker output

- **WHEN** the scheduled dependency-update workflow runs its version-check job
- **THEN** it executes the shared checker script with `CHECK_V2_LINE=1` and derives the job's pinned, blocked, and check-failure facts only from that output

#### Scenario: Static contract prevents re-duplication

- **WHEN** the offline version-checker regression test runs
- **THEN** it fails if the workflow stops invoking the shared checker or reintroduces an inline pin-case registry

### Requirement: Every versioned Dockerfile ARG is reported

The shared checker's JSON output SHALL report a row for every dependency version `ARG` in the Dockerfile (versioned ARGs excluding local non-upstream image labels such as `AI_ENGKIT_VERSION`), using the V2 effective pin values.

#### Scenario: Registered pin is reported

- **WHEN** the checker runs in JSON mode against the repository Dockerfile
- **THEN** each versioned ARG present in the Dockerfile appears as a JSON row with its pinned value, latest upstream value, source, and status

#### Scenario: Unregistered version ARG is caught

- **WHEN** a Dockerfile gains a versioned ARG that the checker does not resolve
- **THEN** the checker regression test fails instead of the pin being silently ignored

### Requirement: Machine-readable CI payload

The shared checker SHALL provide a CI mode whose JSON output contains the pin rows, the upgradable APT package map for the Ubuntu 24.04 base image, and a version snapshot object with pinned values, tracked latest values, and the APT upgradable map.

#### Scenario: CI mode emits all required sections

- **WHEN** the checker is invoked in JSON CI mode
- **THEN** its output includes pin rows keyed by ARG name, an APT map of package name to available version, and a snapshot object with `pinned`, `latest`, and `apt_upgradable` sections

#### Scenario: Existing JSON mode remains compatible

- **WHEN** the checker is invoked in plain JSON mode without CI options
- **THEN** it still emits the pin map keyed by ARG name with `pinned`, `latest`, `source`, and `status`

### Requirement: Update-ready value per row

Each checker row SHALL carry a Dockerfile-ready update value that preserves any required literal prefix, so automated updates write a value the build and runtime accept.

#### Scenario: v-prefixed Git tag pin keeps its prefix

- **WHEN** `GIT_GRAPH_VERSION` (pinned as a `v`-prefixed tag) has a newer upstream tag
- **THEN** the checker reports the comparison latest without the tag prefix and a separate update value with the `v` prefix that the workflow writes into the Dockerfile and passes to the build

#### Scenario: Workflow applies update-ready value

- **WHEN** the workflow prepares pinned-version updates for the PR path
- **THEN** its Dockerfile edit, build arguments, PR summary, and CHANGELOG use the update-ready value rather than the bare comparison value

### Requirement: Candidate-based derived Bun target for CI

The shared checker SHALL support an opt-in candidate mode in which the derived Bun target comes from the candidate OpenChamber version (latest when newer than pinned, otherwise pinned), while the default remains derived from the pinned OpenChamber version.

#### Scenario: Both pins update in the same run

- **WHEN** the workflow runs in candidate mode and a newer OpenChamber declares a different Bun version
- **THEN** the checker reports the Bun target derived from the newer candidate OpenChamber and flags `BUN_VERSION` when the pinned Bun differs

#### Scenario: Local default uses pinned OpenChamber

- **WHEN** the checker runs without the candidate option
- **THEN** the Bun target is derived from the OpenChamber version pinned in the Dockerfile

### Requirement: Unified snapshot schema

Local snapshot saving and the workflow's snapshot artifact SHALL write the same `version-snapshot.json` schema containing `timestamp`, `pinned`, `latest`, and `apt_upgradable` (`snapshot_time` plus package version map).

#### Scenario: Snapshot written by either path is interchangeable

- **WHEN** a snapshot is produced locally by the checker or by the workflow
- **THEN** both files contain the same top-level sections and can be diffed by the same APT-tracking logic

### Requirement: Workflow decision policy unchanged

Switching the checker source SHALL preserve the workflow's existing update outcomes and policy: only new APT package versions (compared against the previous snapshot) or pinned updates drive the update path; pinned changes with passing build/tests/scan produce a PR; failures and the release gate keep creating their respective issues; the auto-release gate for significant unreleased commits is unchanged.

#### Scenario: Pinned change with green validation opens PR

- **WHEN** the checker reports an outdated pinned version and build, tests, and scan all succeed
- **THEN** the workflow updates the Dockerfile with the update-ready value and opens a pull request

#### Scenario: Stale APT set does not trigger updates

- **WHEN** the Ubuntu base image has upgradable APT packages identical to the previous snapshot and no pinned version changed
- **THEN** the workflow reports no updates needed and skips the build/update path

### Requirement: Workflow regression coverage

The repository's offline version-checker test SHALL cover both the shared checker's new outputs and the workflow's consumption contract without network access beyond local fixtures.

#### Scenario: CI contract assertions run offline

- **WHEN** the version-checker regression test executes in CI
- **THEN** it verifies the workflow invokes the shared checker, verifies `GIT_GRAPH_VERSION` update-value handling, and verifies candidate Bun derivation using fixtures
