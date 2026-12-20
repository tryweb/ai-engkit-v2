import { beforeEach, describe, expect, test } from "bun:test";
import {
  _resetHostMaintenanceState,
  collectHostStorage,
  planHostMaintenance,
  runHostMaintenance,
  type HostImageInfo,
  type HostStorage,
} from "./host-maintenance";
import type { ExecResult } from "./docker";
import { DEFAULT_HOST_MAINTENANCE_POLICY } from "./host-maintenance-policy";

const family = "ghcr.io/tryweb/ai-engkit-v2";
const id = (letter: string) => letter.repeat(64);
const ok = (stdout = ""): ExecResult => ({ stdout, stderr: "", exitCode: 0 });
const fail: ExecResult = { stdout: "", stderr: "stub failure", exitCode: 1 };

function image(repository: string, tag: string, imageId: string, createdAt = "2026-01-01T00:00:00Z"): HostImageInfo {
  return { repository, tag, id: imageId, createdAt, sizeBytesApprox: 10, sizeLabel: "10B", inUse: false };
}

function storage(images: HostImageInfo[], collectionComplete = true): HostStorage {
  return {
    root: { path: "/", totalBytes: 100, usedBytes: 50, availBytes: 50, usePercent: 50 },
    tmp: null,
    docker: null,
    images,
    collectedAt: "2026-01-01T00:00:00Z",
    collectionComplete,
  };
}

const exec = async (): Promise<ExecResult> =>
  ok("Filesystem 1B-blocks Used Available Use% Mounted on\n/dev/x 100 50 50 50% /\n");

describe("host maintenance safety", () => {
  beforeEach(_resetHostMaintenanceState);

  test("protects an image ID when any alias matches a protected tag", () => {
    const images = [
      image(family, "old", id("a"), "2020-01-01T00:00:00Z"),
      image("postgres", "16-alpine", id("a")),
    ];
    const plan = planHostMaintenance(storage(images), {
      ...DEFAULT_HOST_MAINTENANCE_POLICY,
      keepAiEngkitVersions: 1,
      protectedTags: ["postgres:16-alpine"],
    });
    expect(plan.versioned).toEqual([]);
    expect(plan.skippedProtected.some((item) => item.reason.includes("protected alias"))).toBe(true);
  });

  test("skips multi-tag IDs and never proposes non-family aliases for deletion", () => {
    const shared = id("b");
    const plan = planHostMaintenance(storage([
      image(family, "old", shared, "2020-01-01T00:00:00Z"),
      image("other/image", "latest", shared),
      image(family, "new", id("c"), "2026-01-01T00:00:00Z"),
    ]), { ...DEFAULT_HOST_MAINTENANCE_POLICY, keepAiEngkitVersions: 1 });
    expect(plan.versioned.map((item) => item.id)).not.toContain(shared);
    expect(plan.skippedProtected.some((item) => item.reason.includes("multiple tags"))).toBe(true);
  });

  test("does not include non-family images currently in use in the deletion list", () => {
    const plan = planHostMaintenance(storage([
      image("other/image", "active", id("9"), "2026-01-02T00:00:00Z"),
      { ...image("other/image", "in-use", id("7"), "2026-01-03T00:00:00Z"), inUse: true },
      image("other/image", "unused", id("8")),
      // The in-use image must be filtered before entering the non-family list.
    ]), { ...DEFAULT_HOST_MAINTENANCE_POLICY, keepAiEngkitVersions: 1 });
    expect(plan.versioned.map((item) => item.ref)).toEqual([
      "other/image:active",
      "other/image:unused",
    ]);
  });

  test("resolves image ID against both running and stopped container inspections", async () => {
    const imageId = `sha256:${id("d")}`;
    const containerA = id("1");
    const containerB = id("2");
    const docker = async (command: string): Promise<ExecResult> => {
      if (command.startsWith("images")) return ok(`${JSON.stringify({
        Repository: "demo", Tag: "v1", ID: imageId, CreatedAt: "now", Size: "1GB",
      })}\n`);
      if (command.startsWith("ps -aq")) return ok(`${containerA}\n${containerB}\n`);
      if (command.startsWith("inspect")) return ok(`${imageId}\n`);
      if (command.startsWith("system df")) return ok("");
      throw new Error(`unexpected Docker stub call: ${command}`);
    };
    const result = await collectHostStorage({ docker, exec });
    expect(result.collectionComplete).toBe(true);
    expect(result.images[0]?.inUse).toBe(true);
  });

  test("malformed or failed inventory fails closed without destructive Docker calls", async () => {
    for (const imageResult of [
      ok('{"Repository":"demo","Tag":"v1","ID":"bad"}\n'),
      fail,
    ]) {
      const calls: string[] = [];
      const docker = async (command: string): Promise<ExecResult> => {
        calls.push(command);
        if (command.startsWith("images")) return imageResult;
        if (command.startsWith("ps -aq")) return ok("");
        if (command.startsWith("system df")) return ok("");
        return ok("[]");
      };
      const result = await runHostMaintenance({ docker, exec, tiers: ["dangling"] });
      expect(result.ok).toBe(false);
      expect(calls.some((command) => /(?:image rm|image prune|rmi|builder prune)/.test(command))).toBe(false);
    }
  });

  test("selected-only versioned cleanup issues no force or prune flags", async () => {
    const oldId = id("e");
    const calls: string[] = [];
    const docker = async (command: string): Promise<ExecResult> => {
      calls.push(command);
      if (command.startsWith("images")) return ok(`${JSON.stringify({
        Repository: family, Tag: "old", ID: `sha256:${oldId}`, CreatedAt: "2020-01-01T00:00:00Z", Size: "1GB",
      })}\n${JSON.stringify({
        Repository: family, Tag: "new", ID: `sha256:${id("f")}`, CreatedAt: "2026-01-01T00:00:00Z", Size: "1GB",
      })}\n`);
      if (command.startsWith("ps -aq")) return ok("");
      if (command.startsWith("system df")) return ok("");
      if (command.startsWith("image inspect")) return ok(JSON.stringify([`${family}:old`]));
      return ok();
    };
    const result = await runHostMaintenance({
      docker, exec,
      policy: { ...DEFAULT_HOST_MAINTENANCE_POLICY, keepAiEngkitVersions: 1 },
      tiers: ["versioned"], confirmed: true,
      images: [{ ref: `${family}:old`, id: oldId }],
    });
    expect(result.ok).toBe(true);
    const removals = calls.filter((command) => command.startsWith("image rm"));
    expect(removals).toEqual([`image rm --no-prune sha256:${oldId}`]);
    expect(removals.some((command) => /(?:--force|-f\b)/.test(command))).toBe(false);
  });

  test("skips a selected ID if its tags change after the plan was collected", async () => {
    const selectedId = id("e");
    const calls: string[] = [];
    const docker = async (command: string): Promise<ExecResult> => {
      calls.push(command);
      if (command.startsWith("images")) return ok(JSON.stringify({
        Repository: "project", Tag: "old", ID: `sha256:${selectedId}`, CreatedAt: "2020-01-01", Size: "1GB",
      }));
      if (command.startsWith("ps -aq") || command.startsWith("system df")) return ok("");
      if (command.startsWith("image inspect")) return ok('["project:old","project:keep"]');
      return ok();
    };
    const result = await runHostMaintenance({
      docker, exec, tiers: ["versioned"], confirmed: true,
      images: [{ ref: "project:old", id: selectedId }],
    });
    expect(result.ok).toBe(false);
    expect(calls.some((command) => command.startsWith("image rm"))).toBe(false);
  });

  test("rejects switched-ID and changed-ref selections against the current plan before mixed-tier work", async () => {
    const originalId = id("a");
    for (const selection of [
      { ref: "other/image:unused", id: id("b") }, // Same ref, different current immutable ID.
      { ref: "other/image:old-ref", id: originalId }, // Same image ID, changed current ref.
    ]) {
      const calls: string[] = [];
      const docker = async (command: string): Promise<ExecResult> => {
        calls.push(command);
        if (command.startsWith("images")) return ok(
          `${JSON.stringify({
            Repository: "other/image", Tag: "unused", ID: `sha256:${originalId}`,
            CreatedAt: "2020-01-01T00:00:00Z", Size: "1GB",
          })}\n` +
          `${JSON.stringify({
            Repository: family, Tag: "new", ID: `sha256:${id("f")}`,
            CreatedAt: "2026-01-01T00:00:00Z", Size: "1GB",
          })}\n`,
        );
        if (command.startsWith("ps -aq")) return ok("");
        if (command.startsWith("system df")) return ok("");
        return ok();
      };
      const result = await runHostMaintenance({
        docker, exec, policy: { ...DEFAULT_HOST_MAINTENANCE_POLICY },
        tiers: ["versioned", "builder"], confirmed: true, images: [selection],
      });
      expect(result.ok).toBe(false);
      expect(calls.some((command) => /(?:image rm|builder prune)/.test(command))).toBe(false);
    }
  });

  test("dangling revalidation only removes a verified empty tag list", async () => {
    const danglingId = id("c");
    const calls: string[] = [];
    const docker = async (command: string): Promise<ExecResult> => {
      calls.push(command);
      if (command.startsWith("images")) return ok(`${JSON.stringify({
        Repository: "<none>", Tag: "<none>", ID: `sha256:${danglingId}`, CreatedAt: "now", Size: "1MB",
      })}\n`);
      if (command.startsWith("ps -aq")) return ok("");
      if (command.startsWith("system df")) return ok("");
      if (command.startsWith("image inspect")) return ok('["new:tag"]\n');
      return ok();
    };
    const result = await runHostMaintenance({ docker, exec, tiers: ["dangling"] });
    expect(result.ok).toBe(false);
    expect(calls.some((command) => command.startsWith("image rm"))).toBe(false);
  });
});
