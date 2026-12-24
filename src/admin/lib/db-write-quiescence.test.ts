import { describe, expect, test } from "bun:test";
import {
  observeDbWriteQuiescence,
  type DbWriteSnapshot,
} from "./db-write-quiescence";

function snapshot(
  dbSize = 100,
  dbMtime = "1000000000",
  walSize: number | null = 0,
  walMtime = "1000000000",
): DbWriteSnapshot {
  return {
    db: { sizeBytes: dbSize, mtimeNs: dbMtime },
    wal: walSize === null ? null : { sizeBytes: walSize, mtimeNs: walMtime },
  };
}

describe("observeDbWriteQuiescence", () => {
  test("accepts multiple identical DB and WAL snapshots", async () => {
    let reads = 0;
    const idle = await observeDbWriteQuiescence({
      dbPath: "/data/opencode.db",
      sampleCount: 5,
      sleep: async () => {},
      readSnapshot: async () => {
        reads++;
        return snapshot();
      },
    });
    expect(idle).toBe(true);
    expect(reads).toBe(5);
  });

  test("accepts a consistently absent WAL", async () => {
    const idle = await observeDbWriteQuiescence({
      dbPath: "/data/opencode.db",
      sampleCount: 4,
      sleep: async () => {},
      readSnapshot: async () => snapshot(100, "1000000000", null),
    });
    expect(idle).toBe(true);
  });

  test("rejects WAL appearance or disappearance", async () => {
    for (const [first, second] of [
      [snapshot(100, "1000000000", null), snapshot()],
      [snapshot(), snapshot(100, "1000000000", null)],
    ]) {
      let reads = 0;
      const idle = await observeDbWriteQuiescence({
        dbPath: "/data/opencode.db",
        sampleCount: 3,
        sleep: async () => {},
        readSnapshot: async () => (++reads === 1 ? first! : second!),
      });
      expect(idle).toBe(false);
    }
  });

  test("rejects DB or WAL size/mtime changes", async () => {
    for (const changed of [
      snapshot(101),
      snapshot(100, "1000000001"),
      snapshot(100, "1000000000", 8, "1000000001"),
    ]) {
      let reads = 0;
      const idle = await observeDbWriteQuiescence({
        dbPath: "/data/opencode.db",
        sampleCount: 3,
        sleep: async () => {},
        readSnapshot: async () => (++reads === 1 ? snapshot() : changed),
      });
      expect(idle).toBe(false);
    }
  });

  test("fails closed if a snapshot is unreadable", async () => {
    const idle = await observeDbWriteQuiescence({
      dbPath: "/data/opencode.db",
      readSnapshot: async () => {
        throw new Error("stat failed");
      },
    });
    expect(idle).toBe(false);
  });

  test("fails closed for invalid sampling configuration", async () => {
    expect(await observeDbWriteQuiescence({
      dbPath: "/data/opencode.db",
      sampleCount: 1,
      readSnapshot: async () => snapshot(),
    })).toBe(false);
    expect(await observeDbWriteQuiescence({
      dbPath: "/data/opencode.db",
      intervalMs: 0,
      readSnapshot: async () => snapshot(),
    })).toBe(false);
  });
});
