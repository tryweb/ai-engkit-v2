import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acquireLifecycleLock, LifecycleLockBusyError, _resetLifecycleLock } from "./lifecycle-lock";

const originalLockPath = process.env.LIFECYCLE_LOCK_PATH;
const hasSharedMount = existsSync("/opt/ai-engkit/admin-data") || existsSync("/opt/ai-engkit/lifecycle");

afterEach(() => {
  _resetLifecycleLock();
  if (originalLockPath === undefined) delete process.env.LIFECYCLE_LOCK_PATH;
  else process.env.LIFECYCLE_LOCK_PATH = originalLockPath;
});

describe("lifecycle host lock", () => {
  test("coordinates with an external flock holder and releases cleanly", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lifecycle-lock-"));
    const lockPath = join(dir, "lifecycle.lock");
    writeFileSync(lockPath, "");
    process.env.LIFECYCLE_LOCK_PATH = lockPath;
    const holder = Bun.spawn(
      ["flock", "-F", "-x", lockPath, "sh", "-c", "printf 'READY\\n'; exec sleep 30"],
      { stdout: "pipe", stderr: "pipe" },
    );
    try {
      const reader = holder.stdout.getReader();
      const decoder = new TextDecoder();
      let output = "";
      while (!output.includes("READY")) {
        const { value, done } = await reader.read();
        if (done) throw new Error("flock holder exited before acquiring the lock");
        output += decoder.decode(value);
      }
      reader.releaseLock();

      expect(() => acquireLifecycleLock("admin-test")).toThrow(LifecycleLockBusyError);

      holder.kill();
      await holder.exited;

      const release = acquireLifecycleLock("admin-test");
      try {
        expect(existsSync(`${lockPath}.owner`)).toBe(true);
        const busyProbe = Bun.spawnSync(["flock", "-n", lockPath, "true"]);
        expect(busyProbe.exitCode).not.toBe(0);
      } finally {
        release();
      }
      expect(existsSync(`${lockPath}.owner`)).toBe(false);
      const freeProbe = Bun.spawnSync(["flock", "-n", lockPath, "true"]);
      expect(freeProbe.exitCode).toBe(0);
    } finally {
      holder.kill();
      await holder.exited;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("keeps fail-fast in-process conflict semantics", () => {
    const dir = mkdtempSync(join(tmpdir(), "lifecycle-lock-"));
    process.env.LIFECYCLE_LOCK_PATH = join(dir, "lifecycle.lock");
    try {
      const release = acquireLifecycleLock("first");
      try {
        expect(() => acquireLifecycleLock("second")).toThrow(LifecycleLockBusyError);
      } finally {
        release();
      }
      const next = acquireLifecycleLock("second");
      next();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test.skipIf(hasSharedMount)("fails closed when no shared lifecycle mount or explicit path exists", () => {
    const savedPath = process.env.LIFECYCLE_LOCK_PATH;
    const savedAllow = process.env.AI_ENGKIT_ALLOW_PROCESS_LOCAL_LOCK;
    delete process.env.LIFECYCLE_LOCK_PATH;
    delete process.env.AI_ENGKIT_ALLOW_PROCESS_LOCAL_LOCK;
    try {
      expect(() => acquireLifecycleLock("no-mount")).toThrow("Host lifecycle lock path not found");
    } finally {
      if (savedPath === undefined) delete process.env.LIFECYCLE_LOCK_PATH;
      else process.env.LIFECYCLE_LOCK_PATH = savedPath;
      if (savedAllow === undefined) delete process.env.AI_ENGKIT_ALLOW_PROCESS_LOCAL_LOCK;
      else process.env.AI_ENGKIT_ALLOW_PROCESS_LOCAL_LOCK = savedAllow;
    }
  });
});
