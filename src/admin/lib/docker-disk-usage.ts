/**
 * Parse a Docker human-readable byte size, optionally followed by the
 * reclaimable percentage shown by `docker system df`.
 *
 * Docker's decimal units (KB, MB, GB, TB) use SI multipliers. Explicit
 * IEC units (KiB, MiB, GiB, TiB) use powers of 1024.
 */
export function parseDockerBytes(label: string): number | null {
  const text = label.trim();
  if (!text) return null;

  const match = /^(\d+(?:\.\d+)?)\s*(B|KB|MB|GB|TB|KIB|MIB|GIB|TIB)(?:\s+\(\d+(?:\.\d+)?%\))?$/i.exec(text);
  if (!match) return null;

  const value = Number(match[1]);
  if (!Number.isFinite(value) || value < 0) return null;

  const unit = match[2].toUpperCase();
  const exponent = { B: 0, KB: 1, MB: 2, GB: 3, TB: 4, KIB: 1, MIB: 2, GIB: 3, TIB: 4 }[unit];
  if (exponent === undefined) return null;
  const base = unit.endsWith("IB") ? 1024 : 1000;
  const bytes = value * base ** exponent;
  return Number.isFinite(bytes) && bytes <= Number.MAX_SAFE_INTEGER ? Math.round(bytes) : null;
}
