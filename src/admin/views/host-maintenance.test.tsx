import { describe, expect, test } from "bun:test";
import { HostMaintenancePage } from "./host-maintenance";

describe("HostMaintenancePage version pruning UI", () => {
  test("explains scope and risks and preserves the ai-engkit-only retention policy", () => {
    const markup = HostMaintenancePage().toString();
    expect(markup).toContain("The keep count applies to unused ai-engkit image IDs");
    expect(markup).toContain("Images belong to the entire Docker daemon");
    expect(markup).toContain("Images referenced by any running or stopped container and protected tags are excluded");
    expect(markup).toContain("Multi-tagged images are excluded");
    expect(markup).toContain("Docker image/container inventory incomplete:");
    expect(markup).toContain("remove rollback options");
    expect(markup).toContain("image size is not guaranteed actual reclaimed space");
    expect(markup).toContain("keepAiEngkitVersions: Number(document.getElementById(\"hm-keepVersions\").value)");
    expect(markup).not.toContain("builder.keepStorageGb");
  });

  test("submits only explicitly selected preview image ref/id pairs", () => {
    const markup = HostMaintenancePage().toString();
    expect(markup).toContain("selectedVersioned = new Set()");
    expect(markup).toContain("return { ref: image.ref, id: image.id }");
    expect(markup).toContain('tiers: ["versioned"], confirmed: true, images: images');
    expect(markup).toContain("Select all");
    expect(markup).toContain("Clear selection");
    expect(markup).toContain("Select at least one image.");
    expect(markup).toContain("plan.skippedProtected");
    expect(markup).toContain("replaceChildren()");
  });

  test("describes safe dangling cleanup as live-list per-ID protection, not global prune", () => {
    const markup = HostMaintenancePage().toString();
    expect(markup).toContain("current daemon image list");
    expect(markup).toContain("eligible image IDs");
    expect(markup).toContain("not a global prune");
    expect(markup).toContain("running or stopped containers");
    expect(markup).toContain("protected aliases");
  });
});
