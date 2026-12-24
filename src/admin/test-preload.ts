// Unit tests run without the Compose lifecycle mounts. Production requires a
// shared lock path; tests opt into the in-process guard explicitly, except
// lifecycle-lock.test.ts which sets LIFECYCLE_LOCK_PATH to exercise flock.
if (process.env.LIFECYCLE_LOCK_PATH === undefined) {
  process.env.AI_ENGKIT_ALLOW_PROCESS_LOCAL_LOCK = "1";
}
