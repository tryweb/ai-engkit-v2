/**
 * Process-local, fail-fast lock for operations that mutate managed OpenCode
 * state and then restart/verify it. This intentionally does not queue callers:
 * a queued maintenance/apply request may no longer be safe when it eventually
 * runs.
 */
let owner: { operation: string } | null = null;

export class LifecycleLockBusyError extends Error {
  constructor(activeOwner: string) {
    super(`Lifecycle operation already in progress (${activeOwner})`);
    this.name = "LifecycleLockBusyError";
  }
}

export function acquireLifecycleLock(operation: string): () => void {
  if (owner !== null) throw new LifecycleLockBusyError(owner.operation);
  const lock = { operation };
  owner = lock;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (owner === lock) owner = null;
  };
}

/** Test helper. */
export function _resetLifecycleLock(): void {
  owner = null;
}
