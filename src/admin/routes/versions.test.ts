import { expect, test } from "bun:test";
import { buildManifestCommandForTag, buildVersionCategories, clearUpdateCheckCache, getUpdateCheck, LITERAL_LATEST_REF, LITERAL_V2_DEV_REF, isDevVersion, isRollingV2Dev, isRollingLatest, resolveUpdateStableTag, type UpdateCheckDeps } from "./versions";

test("update checks inspect the V2 image", () => {
  expect(LITERAL_LATEST_REF).toBe("ghcr.io/tryweb/ai-engkit-v2:latest");
  expect(buildManifestCommandForTag("latest")).toContain("manifest inspect ghcr.io/tryweb/ai-engkit-v2:latest");
  expect(buildManifestCommandForTag("v2-dev")).toContain("manifest inspect ghcr.io/tryweb/ai-engkit-v2:v2-dev");
});

test("stable tag constants for v2 line", () => {
  expect(LITERAL_LATEST_REF).toBe("ghcr.io/tryweb/ai-engkit-v2:latest");
  expect(LITERAL_V2_DEV_REF).toBe("ghcr.io/tryweb/ai-engkit-v2:v2-dev");
});

test("isDevVersion treats v2dev as dev but not v2-dev", () => {
  expect(isDevVersion("dev")).toBe(true);
  expect(isDevVersion("v2dev")).toBe(true);
  expect(isDevVersion("v2-dev")).toBe(false);
  expect(isDevVersion("v2.0.0")).toBe(false);
});

test("isRollingV2Dev identifies rolling channel", () => {
  expect(isRollingV2Dev("v2-dev", null)).toBe(true);
  expect(isRollingV2Dev("v2.0.0", "v2-dev")).toBe(true);
  expect(isRollingV2Dev("v2.0.0", "v1.0.0")).toBe(false);
  expect(isRollingV2Dev("dev", null)).toBe(false);
});

test("latest is rolling while explicit versions remain pinned", () => {
  expect(isRollingLatest("latest")).toBe(true);
  expect(isRollingLatest("v2-dev")).toBe(false);
  expect(isRollingLatest("v2.0.0")).toBe(false);
  expect(isRollingLatest(null)).toBe(false);
});

test.each([
  ["configured latest", "latest", "latest", "update-available"],
  ["configured v2-dev", "v2-dev", "v2-dev", "update-available"],
  ["release pin", "v2.0.0", null, "pinned"],
  ["unset", undefined, "latest", "update-available"],
] as const)("getUpdateCheck handles %s", async (_label, configured, expectedTag, expectedStatus) => {
  clearUpdateCheckCache();
  const remoteTags: string[] = [];
  const deps: UpdateCheckDeps = {
    readEnv: () => configured === undefined ? {} : { AI_ENGKIT_VERSION: configured },
    readVersion: async () => "v2.0.0",
    getRemoteDigest: async (tag) => { remoteTags.push(tag); return "sha256:remote"; },
    getLocalDigest: async () => "sha256:local",
    now: () => 1,
  };

  const result = await getUpdateCheck(deps);
  expect(result.status).toBe(expectedStatus);
  expect(result.update_available).toBe(expectedStatus === "update-available");
  expect(remoteTags).toEqual(expectedTag === null ? [] : [expectedTag]);
  if (expectedTag !== null) expect(result.latest).toBe(expectedTag);
});

test("resolveUpdateStableTag picks v2-dev when rolling, otherwise latest", () => {
  expect(resolveUpdateStableTag("v2-dev", null)).toBe("v2-dev");
  expect(resolveUpdateStableTag("v2.0.0", "v2-dev")).toBe("v2-dev");
  expect(resolveUpdateStableTag("v1.0.0", null)).toBe("latest");
  expect(resolveUpdateStableTag("v2.0.0", null)).toBe("latest");
});

test("omits the removed oh-my-openagent row and reports baked extensions", () => {
  const v2 = buildVersionCategories();
  expect(v2["plugin"]).toBeUndefined();
  expect(v2["skills"]["superpowers"]).toContain("baked-plugins/superpowers");
  expect(v2["extensions"]["git-graph"]).toContain("openchamber/extensions/git-graph");
  expect(v2["cli"]["Chromium"]).toContain("find /ms-playwright");
  expect(v2["cli"]["Chromium"]).toContain("--version");
});

test("probes never resolve npm latest (no unpinned bunx)", () => {
  // Every V2 probe must read something installed, never the registry.
  for (const commands of Object.values(buildVersionCategories())) {
    for (const cmd of Object.values(commands)) {
      expect(cmd).not.toContain("bunx ");
    }
  }
});
