import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  addProviderKey,
  readProviderKeys,
  setActiveProviderKey,
  updateProviderKeyNote,
} from "./provider-keys";

interface RegistryFixture {
  directory: string;
  aPath: string;
  bPath: string;
  cPath: string;
  dPath: string;
  /** Point PROVIDER_KEYS_PATH at one of the fixture paths. */
  use: (path: string) => void;
}

/**
 * Isolated registry paths in a private tmp dir for one test.
 * Env is restored (and the dir removed) in `finally`, mirroring
 * provider-meta.test.ts's withRegistry.
 */
async function withTempRegistry(
  run: (fixture: RegistryFixture) => Promise<void>,
): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "provider-keys-"));
  const previousPath = Bun.env.PROVIDER_KEYS_PATH;
  const pathFor = (name: string) => join(directory, name, "provider-keys.json");
  const aPath = pathFor("a");
  const bPath = pathFor("b");
  const cPath = pathFor("c");
  const dPath = pathFor("d");
  try {
    for (const path of [aPath, bPath, cPath, dPath]) {
      await mkdir(join(path, ".."), { recursive: true });
    }
    await run({
      directory,
      aPath,
      bPath,
      cPath,
      dPath,
      use: (path) => {
        Bun.env.PROVIDER_KEYS_PATH = path;
      },
    });
  } finally {
    if (previousPath === undefined) delete Bun.env.PROVIDER_KEYS_PATH;
    else Bun.env.PROVIDER_KEYS_PATH = previousPath;
    await rm(directory, { recursive: true, force: true });
  }
}

describe("readProviderKeys missing/corrupt isolation", () => {
  test("switching to a missing registry path reads empty after writing another path", async () => {
    await withTempRegistry(async (fixture) => {
      fixture.use(fixture.aPath);
      addProviderKey("nvidia", "nvapi-sk-test-1234567890", "imported from auth store");
      expect(readProviderKeys().providers.nvidia?.keys).toHaveLength(1);

      fixture.use(fixture.bPath);
      expect(readProviderKeys()).toEqual({ providers: {} });

      fixture.use(fixture.aPath);
      expect(readProviderKeys().providers.nvidia?.keys).toHaveLength(1);
    });
  });

  test("mutating a returned missing-file registry does not affect the next read", async () => {
    await withTempRegistry(async (fixture) => {
      fixture.use(fixture.aPath);
      const first = readProviderKeys();
      first.providers["opencode-go"] = {
        keys: [
          {
            id: "k1",
            value: "sk-mutated-1234567890",
            createdAt: "2026-01-01T00:00:00.000Z",
          },
        ],
        activeKeyId: "k1",
      };
      const second = readProviderKeys();
      expect(second).not.toBe(first);
      expect(second).toEqual({ providers: {} });
    });
  });

  test("corrupt registry reads as fresh empty and add overwrites with only the new key", async () => {
    await withTempRegistry(async (fixture) => {
      await writeFile(fixture.cPath, "not-json{{{");
      fixture.use(fixture.cPath);
      const corruptRead = readProviderKeys();
      expect(corruptRead).toEqual({ providers: {} });
      corruptRead.providers.nvidia = {
        keys: [
          {
            id: "k1",
            value: "sk-mutated-1234567890",
            createdAt: "2026-01-01T00:00:00.000Z",
          },
        ],
        activeKeyId: "k1",
      };

      fixture.use(fixture.dPath);
      expect(readProviderKeys()).toEqual({ providers: {} });

      fixture.use(fixture.cPath);
      addProviderKey("openai", "sk-openai-1234567890");
      const persisted = readProviderKeys();
      expect(Object.keys(persisted.providers)).toEqual(["openai"]);
      expect(persisted.providers.openai?.keys).toHaveLength(1);
      expect(persisted.providers.openai?.keys[0]?.value).toBe("sk-openai-1234567890");
    });
  });

  test("mutators still persist through writeProviderKeys on a fresh empty registry", async () => {
    await withTempRegistry(async (fixture) => {
      fixture.use(fixture.aPath);
      const first = addProviderKey("t4-provider", "sk-first-1234567890");
      const second = addProviderKey("t4-provider", "sk-second-1234567890");

      const deduped = addProviderKey("t4-provider", "sk-first-1234567890");
      expect(deduped.id).toBe(first.id);
      expect(readProviderKeys().providers["t4-provider"]?.keys).toHaveLength(2);
      expect(readProviderKeys().providers["t4-provider"]?.activeKeyId).toBe(first.id);

      expect(updateProviderKeyNote("t4-provider", second.id, "rotated")).toBe(true);
      expect(setActiveProviderKey("t4-provider", second.id)).toBe(true);

      const persisted = readProviderKeys().providers["t4-provider"];
      expect(persisted?.activeKeyId).toBe(second.id);
      expect(persisted?.keys.find((k) => k.id === second.id)?.note).toBe("rotated");
    });
  });
});
