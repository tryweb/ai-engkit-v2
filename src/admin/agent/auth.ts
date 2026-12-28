import { resolveWorkstationName } from "../lib/workstation-name";
import { extractTokenFromUrl } from "./protocol";

/** Resolve a registration token from the center URL or environment. */
export function resolveRegistrationToken(
  centerUrl: string,
  env: Record<string, string | undefined>,
): string | null {
  return extractTokenFromUrl(centerUrl) ?? env["CENTER_TOKEN"] ?? null;
}

/**
 * Resolve the workstation identity sent as `agent_id` during the hello handshake.
 * Never falls back to the container hostname (which changes on container recreate).
 */
export function resolveAgentId(env: Record<string, string | undefined>): string | null {
  return resolveWorkstationName(env);
}

/** Redact a registration token before including it in logs. */
export function redactTokenForLogging(token: string | null): string {
  return token === null ? "(none)" : `${token.slice(0, 3)}…`;
}
