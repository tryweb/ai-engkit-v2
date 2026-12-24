import { execInAiDev } from "./docker";

export interface DbFileState {
  sizeBytes: number;
  /** Nanoseconds since epoch, serialized as a decimal string to avoid precision loss. */
  mtimeNs: string;
}

export interface DbWriteSnapshot {
  db: DbFileState;
  /** null only when the WAL path is explicitly confirmed absent. */
  wal: DbFileState | null;
}

export interface DbWriteQuiescenceOptions {
  dbPath: string;
  sampleCount?: number;
  intervalMs?: number;
  sleep?: (ms: number) => Promise<void>;
  readSnapshot?: (dbPath: string) => Promise<DbWriteSnapshot>;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Read the DB and optional WAL inside ai-dev. The shell distinguishes a
 * confirmed missing WAL from other stat failures; only the former maps to null.
 */
export async function readDbWriteSnapshot(dbPath: string): Promise<DbWriteSnapshot> {
  if (!/^\/[A-Za-z0-9_./-]+$/.test(dbPath) || dbPath.includes("..")) {
    throw new Error("Database path is not a safe absolute path");
  }
  const result = await execInAiDev(
    `stat -c '%s %y' -- "${dbPath}" || exit $?; if [ -e "${dbPath}-wal" ]; then stat -c '%s %y' -- "${dbPath}-wal" || exit $?; else printf 'ABSENT\\n'; fi`,
    10_000,
  );
  if (result.exitCode !== 0) {
    throw new Error(`Unable to stat database and WAL in ai-dev: ${result.stderr || result.stdout}`);
  }
  const lines = result.stdout.trim().split("\n");
  if (lines.length !== 2) throw new Error("Incomplete database/WAL stat output");
  const parse = (line: string): DbFileState => {
    // GNU stat %y reports 9 fractional digits. Convert the UTC calendar time
    // to epoch ns without passing the fraction through a floating-point Date.
    const match = /^(\d+) (\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)\.(\d{9}) ([+-]\d{4})$/.exec(line.trim());
    if (!match) throw new Error("Unparseable high-resolution stat output");
    const [, size, date, fraction, offset] = match;
    const isoOffset = `${offset.slice(0, 3)}:${offset.slice(3)}`;
    const epochMs = Date.parse(`${date.replace(" ", "T")}${isoOffset}`);
    if (!Number.isSafeInteger(Number(size)) || !Number.isFinite(epochMs)) {
      throw new Error("Invalid database/WAL stat values");
    }
    const epochNs = BigInt(epochMs) * 1_000_000n + BigInt(fraction);
    return { sizeBytes: Number(size), mtimeNs: epochNs.toString() };
  };
  return { db: parse(lines[0]!), wal: lines[1] === "ABSENT" ? null : parse(lines[1]!) };
}

function sameSnapshot(a: DbWriteSnapshot, b: DbWriteSnapshot): boolean {
  return (
    a.db.sizeBytes === b.db.sizeBytes &&
    a.db.mtimeNs === b.db.mtimeNs &&
    ((a.wal === null && b.wal === null) ||
      (a.wal !== null &&
        b.wal !== null &&
        a.wal.sizeBytes === b.wal.sizeBytes &&
        a.wal.mtimeNs === b.wal.mtimeNs))
  );
}

/**
 * Conservative guard for a short interval immediately before stopping ai-dev.
 * Returns true only when every sample is readable and exactly identical;
 * an explicitly absent WAL is readable and is represented by null. Any
 * observed change or read failure returns false.
 *
 * This detects writes that alter size or mtime, or create/remove the WAL, during the observation window.
 * It cannot guarantee quiescence: writes may be intermittent and fall between
 * samples, or be hidden by timestamp granularity/filesystem behavior. Other
 * SQLite writers (maintenance jobs, backups/checkpoints, external tools) can
 * cause conservative false positives; metadata change does not identify the
 * writer or prove an API session is active. It deliberately does not use
 * session.time_updated.
 */
export async function observeDbWriteQuiescence(
  options: DbWriteQuiescenceOptions,
): Promise<boolean> {
  const sampleCount = options.sampleCount ?? 4;
  const intervalMs = options.intervalMs ?? 1_000;
  if (!Number.isInteger(sampleCount) || sampleCount < 2 || !Number.isFinite(intervalMs) || intervalMs <= 0) return false;
  const readSnapshot = options.readSnapshot ?? readDbWriteSnapshot;
  const sleepFn = options.sleep ?? sleep;
  try {
    let previous = await readSnapshot(options.dbPath);
    for (let sample = 1; sample < sampleCount; sample++) {
      await sleepFn(intervalMs);
      const current = await readSnapshot(options.dbPath);
      if (!sameSnapshot(previous, current)) return false;
      previous = current;
    }
    return true;
  } catch {
    return false;
  }
}
