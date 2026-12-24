import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Unit tests also run inside the live Admin container, where the Compose
// lifecycle mounts exist. Give each Bun test worker its own temp lock path so
// parallel test files never acquire the production host lock or collide with
// each other. Files that exercise flock (lifecycle-lock.test.ts) overwrite
// LIFECYCLE_LOCK_PATH themselves.
if (process.env.LIFECYCLE_LOCK_PATH === undefined) {
  const lockDir = mkdtempSync(join(tmpdir(), "ai-engkit-admin-test-lock-"));
  process.env.LIFECYCLE_LOCK_PATH = join(lockDir, "lifecycle.lock");
  process.env.AI_ENGKIT_ALLOW_PROCESS_LOCAL_LOCK = "1";
  process.on("exit", () => {
    try {
      rmSync(lockDir, { recursive: true, force: true });
    } catch {
      // best-effort cleanup
    }
  });
}
