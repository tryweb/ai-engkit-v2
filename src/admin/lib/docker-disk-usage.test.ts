import { describe, expect, test } from "bun:test";
import { parseDockerBytes } from "./docker-disk-usage";

describe("parseDockerBytes", () => {
  test("parses bytes and decimal SI units", () => {
    expect(parseDockerBytes("0 B")).toBe(0);
    expect(parseDockerBytes("1.5 KB")).toBe(1_500);
    expect(parseDockerBytes("123MB")).toBe(123_000_000);
    expect(parseDockerBytes("2 GB")).toBe(2_000_000_000);
  });

  test("parses explicit binary IEC units", () => {
    expect(parseDockerBytes("1 KiB")).toBe(1_024);
    expect(parseDockerBytes("1.5 MiB")).toBe(1_572_864);
    expect(parseDockerBytes("2 GiB")).toBe(2_147_483_648);
  });

  test("ignores docker reclaimable percentage", () => {
    expect(parseDockerBytes("123MB (42%)")).toBe(123_000_000);
    expect(parseDockerBytes("212 B (100%)")).toBe(212);
  });

  test("returns null for unknown or unsafe values", () => {
    for (const value of ["", "unknown", "N/A", "123", "-1 MB", "1.2.3 MB", "1 PB", "1 MB (x%)", "9000000000 TB"]) {
      expect(parseDockerBytes(value)).toBeNull();
    }
  });
});
