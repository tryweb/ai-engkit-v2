import { closeSync, existsSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { dlopen, FFIType } from "bun:ffi";

/**
 * Fail-fast lock for operations that mutate managed OpenCode state and then
 * restart/verify it. This intentionally does not queue callers: a queued
 * maintenance/apply request may no longer be safe when it eventually runs.
 *
 * The in-process owner rejects concurrent callers in this Admin process. When
 * the shared Admin data directory exists (the production/container layout), a
 * kernel `flock` on its lifecycle.lock file also coordinates with host scripts
 * (`upgrade-v2.sh`) and any other Admin process sharing the bind mount. The
 * lock is held by the OS, so a crashed process releases it automatically.
 */
let owner: { operation: string } | null = null;
let activeHostRelease: (() => void) | null = null;

const HOST_LOCK_EX = 2;
const HOST_LOCK_NB = 4;
const HOST_LOCK_UN = 8;
const ADMIN_HOST_LOCK_PATH = "/opt/ai-engkit/admin-data/lifecycle/lifecycle.lock";
const AI_DEV_HOST_LOCK_PATH = "/opt/ai-engkit/lifecycle/lifecycle.lock";

type FlockFn = (fd: number, operation: number) => number;

let flockHandle: { readonly library: ReturnType<typeof dlopen>; readonly fn: FlockFn } | null | undefined;

function getFlock(): FlockFn | null {
  if (flockHandle !== undefined) return flockHandle?.fn ?? null;
  try {
    // Release builds are Ubuntu/glibc Linux; keep the loaded library referenced
    // so Bun FFI symbols remain valid for the process lifetime.
    const library = dlopen("libc.so.6", {
      flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
    });
    flockHandle = { library, fn: library.symbols.flock as FlockFn };
  } catch {
    flockHandle = null;
  }
  return flockHandle?.fn ?? null;
}

export class LifecycleLockBusyError extends Error {
  constructor(activeOwner: string) {
    super(`Lifecycle operation already in progress (${activeOwner})`);
    this.name = "LifecycleLockBusyError";
  }
}

function resolveHostLockPath(): string | null {
  const configured = process.env.LIFECYCLE_LOCK_PATH?.trim();
  if (configured) return configured;
  // Admin container: admin-data is bind-mounted. ai-dev container: the
  // lifecycle subdirectory is mounted directly at /opt/ai-engkit/lifecycle;
  // both paths resolve to the same host file.
  if (existsSync("/opt/ai-engkit/admin-data")) return ADMIN_HOST_LOCK_PATH;
  if (existsSync(dirname(AI_DEV_HOST_LOCK_PATH))) return AI_DEV_HOST_LOCK_PATH;
  // Unit tests run without the Compose mounts. Production must not silently
  // fall back to a process-local lock, so require an explicit opt-out or path.
  if (process.env.AI_ENGKIT_ALLOW_PROCESS_LOCAL_LOCK === "1") return null;
  throw new Error(
    "Host lifecycle lock path not found; set LIFECYCLE_LOCK_PATH (or AI_ENGKIT_ALLOW_PROCESS_LOCAL_LOCK=1 for non-production tooling)",
  );
}

function readHostLockOwner(path: string): string | null {
  try {
    const parsed = JSON.parse(readFileSync(`${path}.owner`, "utf-8")) as Record<string, unknown>;
    const operation = typeof parsed["operation"] === "string" ? parsed["operation"] : null;
    const pid = typeof parsed["pid"] === "number" ? parsed["pid"] : null;
    if (operation === null) return null;
    return pid === null ? operation : `${operation} (pid ${pid})`;
  } catch {
    return null;
  }
}

function acquireHostLifecycleLock(operation: string): () => void {
  const path = resolveHostLockPath();
  if (path === null) return () => undefined;
  const flock = getFlock();
  if (flock === null) {
    throw new Error("Unable to acquire host lifecycle lock: libc flock unavailable");
  }
  let fd: number;
  try {
    mkdirSync(dirname(path), { recursive: true });
    try {
      fd = openSync(path, "r");
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        fd = openSync(path, "a", 0o644);
      } else {
        throw error;
      }
    }
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Unable to open host lifecycle lock ${path}: ${message}`);
  }
  if (flock(fd, HOST_LOCK_EX | HOST_LOCK_NB) !== 0) {
    closeSync(fd);
    const active = readHostLockOwner(path);
    throw new LifecycleLockBusyError(active ?? "host lifecycle lock");
  }
  try {
    writeFileSync(
      `${path}.owner`,
      `${JSON.stringify({ operation, pid: process.pid, startedAt: new Date().toISOString() })}\n`,
      { mode: 0o644 },
    );
  } catch {
    // Owner metadata is diagnostic only; the kernel lock is authoritative.
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    try {
      unlinkSync(`${path}.owner`);
    } catch {
      // ignore metadata cleanup failures
    }
    flock(fd, HOST_LOCK_UN);
    closeSync(fd);
  };
}

export function acquireLifecycleLock(operation: string): () => void {
  if (owner !== null) throw new LifecycleLockBusyError(owner.operation);
  const releaseHost = acquireHostLifecycleLock(operation);
  const lock = { operation };
  owner = lock;
  activeHostRelease = releaseHost;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (activeHostRelease === releaseHost) activeHostRelease = null;
    if (owner === lock) owner = null;
    releaseHost();
  };
}

/** Test helper. */
export function _resetLifecycleLock(): void {
  owner = null;
  activeHostRelease?.();
  activeHostRelease = null;
}
