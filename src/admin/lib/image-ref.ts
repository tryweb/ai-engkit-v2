import { readEnvFile } from "./env";

const REGISTRY_IMAGE = "ghcr.io/tryweb/ai-engkit-v2";

/**
 * Stable channel for the running line.
 *
 * The V2 repository promotes its own `:latest`; the separate V1 image keeps
 * its own channel.
 */
export function resolveStableChannel(): string {
  return "latest";
}

/**
 * Resolve the deployable image reference.
 *
 * Production environments can pin a version via AI_ENGKIT_VERSION in
 * /opt/ai-engkit/.env.v2 (e.g. v2.0.0); unset falls back to the stable
 * channel, which moves only on promotion.
 */
export function resolveImageRef(): string {
  const version = resolvePinnedVersion();
  return version ? `${REGISTRY_IMAGE}:${version}` : `${REGISTRY_IMAGE}:${resolveStableChannel()}`;
}

/**
 * Resolve the explicitly configured tag, or "" when using the default.
 *
 * Restart helpers propagate this as `-e AI_ENGKIT_VERSION=<pin>` so the inner
 * `docker compose up` interpolates `${AI_ENGKIT_VERSION:-latest}` to the same
 * tag the helper image was resolved from. Without it the inner compose
 * re-resolves the tag from `--env-file` alone, which can disagree with the
 * helper image and recreate the service on `:latest` when unpinned.
 */
export function resolvePinnedVersion(): string {
  return readEnvFile().AI_ENGKIT_VERSION?.trim() ?? "";
}
