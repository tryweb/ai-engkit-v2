# Tasks

## 1. Shared checker CI interface

- [x] 1.1 Add a Dockerfile-ready `update` value to checker rows: keep comparison `latest` as-is and restore the leading `v` for `GIT_GRAPH_VERSION` when the pin carries it; verify with a new offline fixture (`gh` shim) asserting `latest` is bare and `update` is `v`-prefixed, and that plain `json` output stays compatible.
- [x] 1.2 Add opt-in candidate Bun derivation (`CHECK_BUN_FROM_CANDIDATE=1`) so `BUN_VERSION` targets the candidate OpenChamber version (latest when newer, else pinned); verify with fixtures that candidate mode flags a drift the default pinned-derived mode does not, and that default behavior is unchanged.
- [x] 1.3 Extract the APT probe to a reusable package→version collector and unify the snapshot builder to emit `{timestamp, pinned, latest, apt_upgradable:{snapshot_time, packages}}` for both `--snapshot-save` and CI output; verify with a `docker` shim that `json --ci` emits the APT map and snapshot sections, and that Docker-unavailable degrades without failure.
- [x] 1.4 Implement `json --ci` (additive flag) emitting `pins` (with `update`), `apt_upgradable`, `apt_summary`, and `snapshot`, while plain `json` stays a map keyed by ARG name; verify the JSON schema in `test/test-check-versions.sh` with fixtures.
- [x] 1.5 Update the script usage header and `.opencode/skills/check-updates/SKILL.md` to reference the `update` value and shared-checker authority for CI; verify the documented commands run against the fixture/real Dockerfile.

## 2. Workflow migration

- [x] 2.1 Replace Job 1's inline pin registry/checker with `CHECK_V2_LINE=1 CHECK_BUN_FROM_CANDIDATE=1 bash .opencode/scripts/check-versions.sh json --ci`, plus a Python mapping step that produces the existing job outputs (`updates-needed`, `dockerfile-changes-needed`, `latest-changes-detected`, `pinned-updates`, `blocked-updates`, `latest-updates`, `apt-updates`, `check-failed`) and the snapshot artifact from the shared payload; verify the mapping with a local fixture run producing the expected outputs.
- [x] 2.2 Carry the checker's `update` value into `pinned-updates.latest` (build args, `sed`, PR summary), add `GIT_GRAPH_VERSION` to the CHANGELOG display-name map, and verify a simulated GIT_GRAPH update writes a `v`-prefixed Dockerfile ARG.
- [x] 2.3 Update `test/test-check-versions.sh` workflow contract assertions: workflow invokes the shared checker, contains no inline pin case registry or `_expected_count`, and every dependency version `ARG` in the Dockerfile (excluding the local `AI_ENGKIT_VERSION` label) appears in checker JSON output; verify the test passes and fails when a pin is deliberately removed from the registry.
- [x] 2.4 Preserve workflow job IDs, permissions, and storage rules (`test/test-workflow-permissions.sh`) and valid YAML; verify `python3 -c yaml.safe_load` and `bash test/test-workflow-permissions.sh` pass.
- [x] 2.5 Update `docs/knowledge/patterns/version-management-pipeline.md` (remove the "pin must be registered in both" duplication rule; document shared checker + `json --ci` + snapshot schema) and verify named files/sections match the implementation.

## 3. Integration verification

- [x] 3.1 Run `bash test/test-check-versions.sh` and verify all offline cases pass (Bun derivation, update values, `json --ci`, workflow contract).
- [x] 3.2 Run the local mapping simulation against the real Dockerfile (fixture/mocked upstreams) and verify `updates-needed`, `pinned-updates`, `apt-updates`, and `version-snapshot.json` match the documented contract.
- [x] 3.3 Run `openspec validate reuse-version-checker-in-dependency-workflow --strict` and verify the change validates cleanly.

## Workflow follow-up

- Archive the change after review and implementation are complete.
- Trigger a manual `dependency-update` workflow run (or wait for the scheduled run) and confirm the job succeeds and reports the expected PR/issue outcome.
