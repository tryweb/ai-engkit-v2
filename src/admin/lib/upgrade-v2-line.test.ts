import { describe, expect, test } from "bun:test";
import { resolveStableChannel, resolveImageRef } from "./image-ref";
import { upstreamBase, upstreamComposePath, upstreamEnvExamplePath } from "./upgrade";
import { GHCR_REPO, GHCR_TAGS_URL, GHCR_TOKEN_URL } from "./ghcr-oci";

describe("native V2 image and asset resolution", () => {
  test("uses the :latest channel by default", () => {
    expect(resolveStableChannel()).toBe("latest");
    expect(resolveImageRef()).toBe("ghcr.io/tryweb/ai-engkit-v2:latest");
  });

  test("uses the independent GHCR repository", () => {
    expect(GHCR_REPO).toBe("tryweb/ai-engkit-v2");
    expect(GHCR_TAGS_URL).toBe("https://ghcr.io/v2/tryweb/ai-engkit-v2/tags/list");
    expect(GHCR_TOKEN_URL).toContain("repository:tryweb/ai-engkit-v2:pull");
  });

  test("fetches only V2 assets from the main branch", () => {
    expect(upstreamBase()).toBe("https://raw.githubusercontent.com/tryweb/ai-engkit-v2/main");
    expect(upstreamComposePath()).toBe("docker-compose.v2.yml");
    expect(upstreamEnvExamplePath()).toBe(".env.v2.example");
  });

  test("rolling v2-dev resolves to the V2 asset branch", () => {
    expect(upstreamBase("v2-dev")).toBe("https://raw.githubusercontent.com/tryweb/ai-engkit-v2/main");
  });

  test("latest stable alias resolves to the V2 asset branch", () => {
    expect(upstreamBase("latest")).toBe("https://raw.githubusercontent.com/tryweb/ai-engkit-v2/main");
  });

  test("pinned V2 release assets use the exact tag", () => {
    expect(upstreamBase("v2.0.27")).toBe("https://raw.githubusercontent.com/tryweb/ai-engkit-v2/v2.0.27");
  });
});
