import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { OPENCODE_SESSION_BLOCKERS_SCRIPT, OPENCODE_SESSION_PROBE_SCRIPT } from "./commands";

const sandboxes: string[] = [];
afterEach(() => {
  for (const dir of sandboxes.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const realSqlite3 = ["/usr/bin/sqlite3", "/usr/local/bin/sqlite3"].find((path) => existsSync(path));
const realSqliteTest = test.skipIf(realSqlite3 === undefined);

type ProbeOptions = {
  registry?: Record<string, number>;
  active?: string;
  activeFails?: boolean;
  status?: string;
  pgrep?: string;
  statusFails?: boolean;
  hasV2?: number;
  claimColumns?: number;
  busyClaims?: number;
  sqliteFails?: boolean;
  realSqlite?: boolean;
  setupSql?: string;
  seedSql?: string;
  script?: string;
  busyClaimIds?: string;
};

function runProbeRaw(options: ProbeOptions = {}): { status: number; stdout: string; stderr: string } {
  const root = mkdtempSync(join(tmpdir(), "idle-probe-"));
  sandboxes.push(root);
  const home = join(root, "home");
  const bin = join(root, "bin");
  const registry = join(home, ".config/openchamber/managed-opencode");
  const dataDir = join(home, ".local/share/opencode");
  mkdirSync(join(dataDir), { recursive: true });
  const dbPath = join(dataDir, "opencode.db");
  if (options.realSqlite) {
    const db = new Database(dbPath);
    try {
      db.exec(
        options.setupSql ??
          "CREATE TABLE session_v2 (id TEXT PRIMARY KEY, time_suspended INTEGER, resume_attempts INTEGER NOT NULL DEFAULT 0, doorbell INTEGER NOT NULL DEFAULT 0);",
      );
      if (options.seedSql) db.exec(options.seedSql);
    } finally {
      db.close();
    }
  } else {
    writeFileSync(dbPath, "");
  }
  mkdirSync(bin, { recursive: true });
  mkdirSync(registry, { recursive: true });
  for (const [name, port] of Object.entries(options.registry ?? {})) {
    const file = join(registry, name);
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, JSON.stringify({ port }));
  }
  const scripts: Record<string, string> = {
    find: `#!/bin/sh
/usr/bin/find "$HOME/.config/openchamber/managed-opencode" -maxdepth 2 -type f -name '*.json' -print
`,
    python3: `#!/bin/sh\nexec /usr/bin/python3 "$@"\n`,
    pgrep: `#!/bin/sh\n${options.pgrep ? `printf '%s\\n' '${options.pgrep}'` : "exit 1"}\n`,
    jq: `#!/bin/sh
expr="$1"; shift
if [ "$expr" = "-r" ]; then expr="$1"; shift; fi
if [ "$#" -gt 0 ]; then input=$(/bin/cat "$1"); else input=$(/bin/cat); fi
case "$expr" in
  '.port // empty') printf '%s' "$input" | /usr/bin/python3 -c 'import json,sys; print(json.load(sys.stdin).get("port", ""))' ;;
  'if (.data | type) == "object" then (.data | length) else empty end') [ -n "$input" ] || exit 1; printf '%s' "$input" | /usr/bin/python3 -c 'import json,sys; x=json.load(sys.stdin).get("data"); print(len(x)) if isinstance(x,dict) else sys.exit(1)' ;;
  'if (.data | type) == "object" then (.data | keys[]) else empty end') [ -n "$input" ] || exit 1; printf '%s' "$input" | /usr/bin/python3 -c 'import json,sys; x=json.load(sys.stdin).get("data"); print("\\n".join(x.keys())) if isinstance(x,dict) else sys.exit(1)' ;;
  'if (type == "object" and ._tag == null) then ([to_entries[] | .value | select(.type == "busy" or .type == "retry")] | length) else empty end') printf '%s' "$input" | /usr/bin/python3 -c 'import json,sys; x=json.load(sys.stdin); print(sum(1 for v in x.values() if isinstance(v,dict) and v.get("type") in ("busy","retry"))) if isinstance(x,dict) and x.get("_tag") is None else sys.exit(1)' ;;
  'if (type == "object" and ._tag == null) then (to_entries[] | select(.value.type == "busy" or .value.type == "retry") | .key) else empty end') printf '%s' "$input" | /usr/bin/python3 -c 'import json,sys; x=json.load(sys.stdin); print("\\n".join(k for k,v in x.items() if isinstance(v,dict) and v.get("type") in ("busy","retry"))) if isinstance(x,dict) and x.get("_tag") is None else sys.exit(1)' ;;
  *) exit 1 ;;
esac
`,
    curl: `#!/bin/sh
case "$*" in
  *api/session/active*)
    case "$*" in *-fsS*) ;; *) exit 2 ;; esac
    ${options.activeFails ? "exit 22" : `printf '%s\\n' '${options.active ?? '{"data":{}}'}'`}
    ;;
  *session/status*)
    case "$*" in *-fsS*) ;; *) exit 2 ;; esac
    ${options.statusFails ? "exit 22" : `printf '%s\\n' '${options.status ?? '{}'}'`}
    ;;
  *) exit 22 ;;
esac
`,
    grep: `#!/bin/sh\n/usr/bin/grep "$@"\n`,
    tail: `#!/bin/sh\n/usr/bin/tail "$@"\n`,
    awk: `#!/bin/sh\n/usr/bin/awk "$@"\n`,
    tr: `#!/bin/sh\n/usr/bin/tr "$@"\n`,
    sort: `#!/bin/sh\n/usr/bin/sort "$@"\n`,
    cut: `#!/bin/sh\n/usr/bin/cut "$@"\n`,
    base64: `#!/bin/sh\n/usr/bin/base64 "$@"\n`,
    sqlite3:
      options.realSqlite && realSqlite3 !== undefined
        ? `#!/bin/sh\nexec ${realSqlite3} "$@"\n`
        : `#!/bin/sh
${options.sqliteFails ? "exit 1" : ""}
sql=""
for arg in "$@"; do sql="$arg"; done
case "$sql" in
  *sqlite_master*) printf '%s\\n' '${options.hasV2 ?? 1}' ;;
  *pragma_table_info*) printf '%s\\n' '${options.claimColumns ?? 2}' ;;
  *SELECT*id*FROM*session_v2*) printf '%s\\n' '${options.busyClaimIds ?? ""}' ;;
  *time_suspended*) printf '%s\\n' '${options.busyClaims ?? 0}' ;;
  *) exit 1 ;;
esac
`,
  };
  for (const [name, body] of Object.entries(scripts)) {
    const path = join(bin, name);
    writeFileSync(path, body, { mode: 0o755 });
  }
  const script = join(root, "probe.sh");
  writeFileSync(script, options.script ?? OPENCODE_SESSION_PROBE_SCRIPT);
  const result = spawnSync("/bin/sh", [script], {
    env: { ...process.env, PATH: bin, HOME: home, OPENCODE_SERVER_PASSWORD: "" },
    encoding: "utf8",
  });
  if (result.error) throw result.error;
  return { status: result.status ?? 2, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

function runProbe(options: ProbeOptions = {}): number {
  return runProbeRaw(options).status;
}

describe("OpenCode session idle probe shell behavior", () => {
  test("returns 2 when no server candidate is available", () => {
    expect(runProbe()).toBe(2);
  });

  test("returns 1 for a non-empty active-session map", () => {
    expect(runProbe({ registry: { "server.json": 4100 }, active: '{"data":{"s1":{}}}' })).toBe(1);
  });

  test("returns 0 for an empty active-session map with no durable claim", () => {
    expect(runProbe({ registry: { "server.json": 4100 } })).toBe(0);
  });

  test("returns 1 when durable execution claims remain even if the active map is empty", () => {
    expect(runProbe({ registry: { "server.json": 4100 }, busyClaims: 1 })).toBe(1);
  });

  test("fails closed when durable execution state is unreadable or has an unexpected schema", () => {
    expect(runProbe({ registry: { "server.json": 4100 }, sqliteFails: true })).toBe(2);
    expect(runProbe({ registry: { "server.json": 4100 }, claimColumns: 1 })).toBe(2);
  });

  realSqliteTest("real SQLite: an empty V2 claim table is idle", () => {
    expect(
      runProbe({
        registry: { "server.json": 4100 },
        realSqlite: true,
        setupSql:
          "PRAGMA journal_mode=WAL; CREATE TABLE session_v2 (id TEXT PRIMARY KEY, time_suspended INTEGER, resume_attempts INTEGER NOT NULL DEFAULT 0, doorbell INTEGER NOT NULL DEFAULT 0);",
      }),
    ).toBe(0);
  });

  realSqliteTest("real SQLite: durable claim rows are busy even with an empty active map", () => {
    for (const seedSql of [
      "INSERT INTO session_v2 (id, time_suspended) VALUES ('ses_claimed', 1000);",
      "INSERT INTO session_v2 (id, resume_attempts) VALUES ('ses_retry', 1);",
    ]) {
      expect(
        runProbe({
          registry: { "server.json": 4100 },
          realSqlite: true,
          seedSql,
        }),
      ).toBe(1);
    }
  });

  realSqliteTest("real SQLite: missing claim columns fail closed", () => {
    expect(
      runProbe({
        registry: { "server.json": 4100 },
        realSqlite: true,
        setupSql: "CREATE TABLE session_v2 (id TEXT PRIMARY KEY);",
      }),
    ).toBe(2);
  });

  test("skips the v2 durable claim check for a v1-only database", () => {
    expect(runProbe({ registry: { "server.json": 4100 }, hasV2: 0, busyClaims: 1 })).toBe(0);
  });

  test("returns 2 for HTTP and response-shape failures", () => {
    expect(runProbe({ registry: { "server.json": 4100 }, activeFails: true, statusFails: true })).toBe(2);
    expect(runProbe({ registry: { "server.json": 4100 }, active: '{"unexpected":[]}' })).toBe(2);
  });

  test("finds a usable server in a nested registry directory", () => {
    expect(runProbe({ registry: { "nested/server.json": 4100 } })).toBe(0);
  });

  test("blockers script merges active-map keys and durable claim IDs without duplicates", () => {
    const result = runProbeRaw({
      script: OPENCODE_SESSION_BLOCKERS_SCRIPT,
      registry: { "server.json": 4100 },
      active: '{"data":{"ses_active":{"type":"running"}}}',
      busyClaimIds: "ses_active\nses_claimed\nses_retry",
    });
    expect(result.status).toBe(0);
    expect(result.stdout.trim().split(/\s+/).sort()).toEqual([
      "ses_active",
      "ses_claimed",
      "ses_retry",
    ]);
  });

  test("blockers script also reports v1 busy/retry session keys", () => {
    const result = runProbeRaw({
      script: OPENCODE_SESSION_BLOCKERS_SCRIPT,
      registry: { "server.json": 4100 },
      activeFails: true,
      status: '{"ses_busy":{"type":"busy"},"ses_retry":{"type":"retry"},"ses_idle":{"type":"idle"}}',
      busyClaims: 0,
    });
    expect(result.status).toBe(0);
    expect(result.stdout.trim().split(/\s+/).sort()).toEqual(["ses_busy", "ses_retry"]);
  });

  test("blockers script returns no IDs when both sources are empty", () => {
    const result = runProbeRaw({
      script: OPENCODE_SESSION_BLOCKERS_SCRIPT,
      registry: { "server.json": 4100 },
    });
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe("");
  });
});
