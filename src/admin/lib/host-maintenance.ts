import { dockerCommand, execInAiDev, type ExecResult } from "./docker";
import { parseDockerBytes as parseDockerDiskBytes } from "./docker-disk-usage";
import {
  isCleanupTier,
  readHostMaintenancePolicy,
  SAFE_TIERS,
  type CleanupTier,
  type HostMaintenancePolicy,
} from "./host-maintenance-policy";

export type RunDocker = (subcommand: string, timeoutMs: number) => Promise<ExecResult>;
export type RunShell = (command: string, timeoutMs: number) => Promise<ExecResult>;

/** Repositories that count as "ai-engkit versions" for keep-newest-N pruning. */
export const AI_ENGKIT_FAMILY_REPOS = [
  "ghcr.io/tryweb/ai-engkit-v2",
  "ghcr.io/tryweb/ai-engkit",
  "ai-engkit-ai-dev",
] as const;

const GB = 1024 * 1024 * 1024;

export interface FilesystemUsage {
  path: string;
  totalBytes: number | null;
  usedBytes: number | null;
  availBytes: number | null;
  usePercent: number | null;
}

export interface DockerReclaimable {
  total: number;
  active: number;
  sizeBytesApprox: number | null;
  reclaimableBytesApprox: number | null;
}

export interface DockerDiskUsage {
  images: DockerReclaimable;
  containers: DockerReclaimable;
  volumes: DockerReclaimable;
  buildCache: DockerReclaimable;
}

export interface HostImageInfo {
  repository: string;
  tag: string;
  id: string;
  createdAt: string;
  sizeBytesApprox: number | null;
  sizeLabel: string;
  inUse: boolean;
}

export interface HostStorage {
  root: FilesystemUsage | null;
  tmp: FilesystemUsage | null;
  docker: DockerDiskUsage | null;
  images: HostImageInfo[];
  collectedAt: string;
  collectionComplete: boolean;
  collectionErrors?: string[];
}

export type Watermark = "ok" | "warn" | "crit" | "unknown";

export function watermarkFor(availBytes: number | null, policy: HostMaintenancePolicy): Watermark {
  if (availBytes === null || !Number.isFinite(availBytes) || availBytes < 0) return "unknown";
  if (availBytes < policy.watermarkCritGb * GB) return "crit";
  if (availBytes < policy.watermarkWarnGb * GB) return "warn";
  return "ok";
}

/**
 * Parse a Docker human size ("22.88GB", "575MB", "8.43MB", "0B").
 * Docker display sizes are approximate; callers must treat the result as an
 * estimate (never a gate input — gates use `df -B1` exact bytes).
 */
export function parseDockerBytes(label: string): number | null {
  return parseDockerDiskBytes(label);
}

/**
 * Parse one `df -B1 <path>` stdout. Returns null when nothing parses so
 * callers degrade to "unknown" instead of throwing.
 */
export function parseDfOutput(stdout: string, path: string): FilesystemUsage | null {
  for (const line of stdout.split("\n")) {
    const match = /^\S+\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)%\s+\S+\s*$/.exec(line.trim());
    if (match) {
      return {
        path,
        totalBytes: Number(match[1]),
        usedBytes: Number(match[2]),
        availBytes: Number(match[3]),
        usePercent: Number(match[4]),
      };
    }
  }
  return null;
}

function emptyReclaimable(): DockerReclaimable {
  return { total: 0, active: 0, sizeBytesApprox: null, reclaimableBytesApprox: null };
}

function parseSystemDfRow(row: Record<string, unknown>): DockerReclaimable {
  const total = typeof row["TotalCount"] === "number" ? row["TotalCount"] : Number(row["TotalCount"] ?? 0);
  const active = typeof row["Active"] === "number" ? row["Active"] : Number(row["Active"] ?? 0);
  return {
    total: Number.isFinite(total) ? total : 0,
    active: Number.isFinite(active) ? active : 0,
    sizeBytesApprox: typeof row["Size"] === "string" ? parseDockerBytes(row["Size"]) : null,
    reclaimableBytesApprox:
      typeof row["Reclaimable"] === "string" ? parseDockerBytes(row["Reclaimable"]) : null,
  };
}

function parseSystemDf(stdout: string): DockerDiskUsage | null {
  const byType = new Map<string, DockerReclaimable>();
  let rows = 0;
  for (const line of stdout.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const row = JSON.parse(trimmed) as Record<string, unknown>;
      if (typeof row["Type"] !== "string") continue;
      byType.set(row["Type"], parseSystemDfRow(row));
      rows++;
    } catch {
      return null;
    }
  }
  if (rows === 0) return null;
  return {
    images: byType.get("Images") ?? emptyReclaimable(),
    containers: byType.get("Containers") ?? emptyReclaimable(),
    volumes: byType.get("Local Volumes") ?? emptyReclaimable(),
    buildCache: byType.get("Build Cache") ?? emptyReclaimable(),
  };
}

interface RawImageRow {
  Repository?: unknown;
  Tag?: unknown;
  ID?: unknown;
  CreatedAt?: unknown;
  Size?: unknown;
}

function normalizeId(id: string): string {
  return (id ?? "").replace(/^sha256:/, "");
}

function aliasesByIdForRun(id: string, images: HostImageInfo[]): string[] {
  return images.filter((image) => normalizeId(image.id) === normalizeId(id)).map(displayRef);
}

function parseImageList(stdout: string, inUseIds: Set<string>): HostImageInfo[] {
  const images: HostImageInfo[] = [];
  for (const line of stdout.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let row: RawImageRow;
    try {
      row = JSON.parse(trimmed) as RawImageRow;
    } catch {
      throw new Error("malformed JSON in image inventory");
    }
    if (typeof row !== "object" || row === null || typeof row.Repository !== "string" || typeof row.Tag !== "string") {
      throw new Error("invalid image row in inventory");
    }
    const id = typeof row.ID === "string" ? row.ID : "";
    if (!/^sha256:[a-fA-F0-9]{64}$/.test(id)) throw new Error("invalid immutable image ID in inventory");
    const sizeLabel = typeof row.Size === "string" ? row.Size : "";
    const info: HostImageInfo = {
      repository: row.Repository,
      tag: row.Tag,
      id,
      createdAt: typeof row.CreatedAt === "string" ? row.CreatedAt : "",
      sizeBytesApprox: sizeLabel ? parseDockerBytes(sizeLabel) : null,
      sizeLabel,
      inUse: false,
    };
    info.inUse = inUseIds.has(normalizeId(id));
    images.push(info);
  }
  return images;
}

export interface CollectDeps {
  docker?: RunDocker;
  exec?: RunShell;
}

export async function collectHostStorage(deps: CollectDeps = {}): Promise<HostStorage> {
  const docker = deps.docker ?? dockerCommand;
  const exec = deps.exec ?? execInAiDev;

  const [rootRaw, tmpRaw, systemDfRaw, imagesRaw, psRaw] = await Promise.all([
    exec("df -B1 / 2>/dev/null || df /", 10_000).catch(() => null),
    exec("df -B1 /tmp 2>/dev/null || df /tmp", 10_000).catch(() => null),
    docker("system df --format '{{json .}}'", 30_000).catch(() => null),
    docker("images --no-trunc --format '{{json .}}'", 30_000).catch(() => null),
    docker("ps -aq --no-trunc", 15_000).catch(() => null),
  ]);

  const inUseIds = new Set<string>();
  const collectionErrors: string[] = [];
  let containersComplete = !!psRaw && psRaw.exitCode === 0;
  if (!containersComplete) collectionErrors.push("container list failed");
  if (containersComplete && psRaw) {
    const containerIds = psRaw.stdout.split("\n").map((line) => line.trim()).filter(Boolean);
    for (const containerId of containerIds) {
      if (!/^[a-fA-F0-9]{12,64}$/.test(containerId)) {
        containersComplete = false;
        collectionErrors.push("container list included an invalid ID");
        break;
      }
      const inspected = await docker(`inspect --format '{{.Image}}' ${containerId}`, 15_000).catch(() => null);
      const imageId = inspected?.exitCode === 0 ? inspected.stdout.trim() : "";
      if (!/^sha256:[a-fA-F0-9]{64}$/.test(imageId)) {
        containersComplete = false;
        collectionErrors.push(`container image inspect failed for ${containerId}`);
        break;
      }
      inUseIds.add(normalizeId(imageId));
    }
  }
  if (!imagesRaw || imagesRaw.exitCode !== 0) collectionErrors.push("image inventory failed");
  let parsedImages: HostImageInfo[] = [];
  if (imagesRaw?.exitCode === 0) {
    try {
      parsedImages = parseImageList(imagesRaw.stdout, inUseIds);
      const lines = imagesRaw.stdout.split("\n").filter((line) => line.trim()).length;
      if (parsedImages.length !== lines) throw new Error("image inventory row count mismatch");
    } catch (error) {
      collectionErrors.push(error instanceof Error ? error.message : "image inventory could not be parsed");
    }
  }

  return {
    root: rootRaw && rootRaw.exitCode === 0 ? parseDfOutput(rootRaw.stdout, "/") : null,
    tmp: tmpRaw && tmpRaw.exitCode === 0 ? parseDfOutput(tmpRaw.stdout, "/tmp") : null,
    docker: systemDfRaw && systemDfRaw.exitCode === 0 ? parseSystemDf(systemDfRaw.stdout) : null,
    images: parsedImages,
    collectedAt: new Date().toISOString(),
    collectionComplete: containersComplete && !!imagesRaw && imagesRaw.exitCode === 0 && collectionErrors.length === 0,
    collectionErrors,
  };
}

export interface PlannedImageDeletion {
  kind: "image";
  /** `repository:tag`, or the full id for untagged images. */
  ref: string;
  id: string;
  repository: string;
  tag: string;
  sizeBytesApprox: number | null;
  reason: string;
}

export interface SkippedImage {
  ref: string;
  reason: string;
}

export interface CleanupPlan {
  generatedAt: string;
  tiers: CleanupTier[];
  dangling: PlannedImageDeletion[];
  builder: { keepStorageGb: number; estimatedReclaimBytesApprox: number | null; eligible: boolean };
  versioned: PlannedImageDeletion[];
  skippedProtected: SkippedImage[];
  estimatedReclaimBytesApprox: number | null;
}

function displayRef(image: HostImageInfo): string {
  if (image.repository === "<none>") return normalizeId(image.id) || "<none>";
  return `${image.repository}:${image.tag}`;
}

/**
 * Build a dry-run plan from live storage data. Pure function — safe to call
 * for previews. Never proposes in-use or protected images.
 */
export function planHostMaintenance(storage: HostStorage, policy: HostMaintenancePolicy): CleanupPlan {
  const dangling: PlannedImageDeletion[] = [];
  const versioned: PlannedImageDeletion[] = [];
  const skippedProtected: SkippedImage[] = [];
  const protectedTags = new Set(policy.protectedTags);

  const family: HostImageInfo[] = [];
  for (const image of storage.images) {
    const ref = displayRef(image);
    if (image.inUse) {
      skippedProtected.push({ ref, reason: "in use by a container" });
      continue;
    }
    if (protectedTags.has(`${image.repository}:${image.tag}`)) {
      skippedProtected.push({ ref, reason: "protected tag" });
      continue;
    }
    if (image.repository === "<none>") {
      dangling.push({
        kind: "image",
        ref,
        id: normalizeId(image.id),
        repository: image.repository,
        tag: image.tag,
        sizeBytesApprox: image.sizeBytesApprox,
        reason: "dangling (untagged, unused)",
      });
      continue;
    }
    if ((AI_ENGKIT_FAMILY_REPOS as readonly string[]).includes(image.repository)) family.push(image);
  }
  const protectedIds = new Set(storage.images.filter((image) =>
    protectedTags.has(`${image.repository}:${image.tag}`),
  ).map((image) => normalizeId(image.id)));
  const aliasesById = new Map<string, HostImageInfo[]>();
  for (const image of storage.images) {
    const key = normalizeId(image.id);
    aliasesById.set(key, [...(aliasesById.get(key) ?? []), image]);
  }
  const multiTagIds = new Set([...aliasesById].filter(([, aliases]) => aliases.length > 1).map(([id]) => id));
  for (let i = dangling.length - 1; i >= 0; i--) {
    if (protectedIds.has(normalizeId(dangling[i].id))) {
      skippedProtected.push({ ref: dangling[i].ref, reason: "image ID has a protected alias" });
      dangling.splice(i, 1);
    } else if (multiTagIds.has(normalizeId(dangling[i].id))) {
      const aliases = aliasesById.get(normalizeId(dangling[i].id)) ?? [];
      skippedProtected.push({ ref: dangling[i].ref, reason: `multiple tags; removal by ID without force conflicts: ${aliases.map(displayRef).join(", ")}` });
      dangling.splice(i, 1);
    }
  }
  for (let i = family.length - 1; i >= 0; i--) {
    if (protectedIds.has(normalizeId(family[i].id))) {
      skippedProtected.push({ ref: displayRef(family[i]), reason: "image ID has a protected alias" });
      family.splice(i, 1);
    }
  }

  // Retention applies to image IDs rather than aliases.
  const uniqueFamily = [...new Map(family.map((image) => [normalizeId(image.id), image])).values()];

  const ranked = uniqueFamily.sort((a, b) => {
    const ta = Date.parse(a.createdAt);
    const tb = Date.parse(b.createdAt);
    return (Number.isNaN(tb) ? -Infinity : tb) - (Number.isNaN(ta) ? -Infinity : ta);
  });
  const removable = ranked.slice(Math.max(0, policy.keepAiEngkitVersions));
  for (const image of ranked.slice(0, Math.max(0, policy.keepAiEngkitVersions))) {
    const aliases = aliasesById.get(normalizeId(image.id)) ?? [];
    skippedProtected.push({
      ref: displayRef(image),
      reason: `kept (newest ${policy.keepAiEngkitVersions} unique image IDs)${aliases.length > 1 ? `; aliases: ${aliases.map(displayRef).join(", ")}` : ""}`,
    });
  }
  for (const image of removable) {
    if (multiTagIds.has(normalizeId(image.id))) {
      const aliases = aliasesById.get(normalizeId(image.id)) ?? [];
      skippedProtected.push({ ref: displayRef(image), reason: `multiple tags; removal by ID without force conflicts: ${aliases.map(displayRef).join(", ")}` });
      continue;
    }
    versioned.push({
      kind: "image", ref: displayRef(image), id: normalizeId(image.id),
      repository: image.repository, tag: image.tag, sizeBytesApprox: image.sizeBytesApprox,
      reason: `superseded (keep newest ${policy.keepAiEngkitVersions})`,
    });
  }
  const familyIds = new Set(family.map((image) => normalizeId(image.id)));
  const nonFamily = [...new Map(storage.images
    .filter((image) => image.repository !== "<none>" &&
      !(AI_ENGKIT_FAMILY_REPOS as readonly string[]).includes(image.repository) &&
      !image.inUse && !protectedIds.has(normalizeId(image.id)))
    .map((image) => [normalizeId(image.id), image])).values()];
  for (const image of nonFamily) {
    if (familyIds.has(normalizeId(image.id))) continue;
    const aliases = storage.images.filter((candidate) => normalizeId(candidate.id) === normalizeId(image.id));
    if (multiTagIds.has(normalizeId(image.id))) {
      skippedProtected.push({ ref: displayRef(image), reason: `multiple tags; removal by ID without force conflicts: ${aliases.map(displayRef).join(", ")}` });
      continue;
    }
    if (aliases.some((alias) => protectedTags.has(`${alias.repository}:${alias.tag}`))) continue;
    const refs = aliases.map(displayRef).sort();
    versioned.push({
      kind: "image", ref: refs[0], id: normalizeId(image.id),
      repository: image.repository, tag: image.tag, sizeBytesApprox: image.sizeBytesApprox,
      reason: `unused tagged image (all aliases: ${refs.join(", ")})`,
    });
  }
  for (const image of storage.images) {
    if (image.repository === "<none>" || image.inUse ||
        (AI_ENGKIT_FAMILY_REPOS as readonly string[]).includes(image.repository)) continue;
    if (protectedIds.has(normalizeId(image.id))) {
      skippedProtected.push({ ref: displayRef(image), reason: "image ID has a protected alias" });
    }
  }
  // Image sizes share layers, and the builder's reclaimable total ignores
  // keep-storage and dangling-only restrictions. No reliable plan total exists.
  const builderReclaim = storage.docker?.buildCache.reclaimableBytesApprox ?? null;

  const tiers: CleanupTier[] = [];
  if (dangling.length > 0) tiers.push("dangling");
  if (builderReclaim !== null && builderReclaim > 0) tiers.push("builder");
  if (versioned.length > 0) tiers.push("versioned");

  return {
    generatedAt: new Date().toISOString(),
    tiers,
    dangling,
    builder: {
      keepStorageGb: policy.builderKeepStorageGb,
      estimatedReclaimBytesApprox: builderReclaim,
      eligible: builderReclaim !== null && builderReclaim > 0,
    },
    versioned,
    skippedProtected,
    estimatedReclaimBytesApprox: null,
  };
}

// ---------------------------------------------------------------------------
// Execution + module state (mirrors lib/db-maintenance naming).
// ---------------------------------------------------------------------------

export type HostMaintenanceState = "idle" | "running" | "done" | "failed";

export interface HostMaintenanceEvent {
  at: string;
  tier: CleanupTier | "all";
  message: string;
}

export interface TierResult {
  tier: CleanupTier;
  exitCode: number;
  outputTail: string;
  removedRefs: string[];
}

export interface CleanupRunResult {
  startedAt: string;
  finishedAt: string;
  tiers: TierResult[];
  availBeforeBytes: number | null;
  availAfterBytes: number | null;
  freedBytes: number | null;
  ok: boolean;
}

export interface HostMaintenanceStatus {
  state: HostMaintenanceState;
  lastRunAt: string | null;
  lastError: string | null;
  lastFreedBytes: number | null;
}

let maintenanceState: HostMaintenanceState = "idle";
let lastRunAt: string | null = null;
let lastError: string | null = null;
let lastFreedBytes: number | null = null;
let eventLog: HostMaintenanceEvent[] = [];
const subscribers = new Set<(event: HostMaintenanceEvent) => void>();

const MAX_EVENTS = 200;

function emit(tier: CleanupTier | "all", message: string): void {
  const event: HostMaintenanceEvent = { at: new Date().toISOString(), tier, message };
  eventLog.push(event);
  if (eventLog.length > MAX_EVENTS) eventLog = eventLog.slice(-MAX_EVENTS);
  for (const sub of subscribers) {
    try {
      sub(event);
    } catch {
      // A broken subscriber must never break cleanup.
    }
  }
}

export function getHostMaintenanceState(): HostMaintenanceState {
  return maintenanceState;
}

export function getHostMaintenanceEventLog(): HostMaintenanceEvent[] {
  return [...eventLog];
}

export function getLastHostMaintenanceAt(): string | null {
  return lastRunAt;
}

export function getLastHostMaintenanceError(): string | null {
  return lastError;
}

export function subscribeHostMaintenance(subscriber: (event: HostMaintenanceEvent) => void): () => void {
  subscribers.add(subscriber);
  return () => {
    subscribers.delete(subscriber);
  };
}

export function getHostMaintenanceStatus(): HostMaintenanceStatus {
  return { state: maintenanceState, lastRunAt, lastError, lastFreedBytes };
}

/** Test seam — resets module state. */
export function _resetHostMaintenanceState(): void {
  maintenanceState = "idle";
  lastRunAt = null;
  lastError = null;
  lastFreedBytes = null;
  eventLog = [];
}

function tail(text: string, max = 2000): string {
  if (text.length <= max) return text;
  return text.slice(-max);
}

export interface RunHostMaintenanceDeps {
  docker?: RunDocker;
  exec?: RunShell;
  policy?: HostMaintenancePolicy;
  readPolicy?: () => HostMaintenancePolicy;
  tiers?: CleanupTier[];
  /** Required when tiers include "versioned". */
  confirmed?: boolean;
  images?: Array<{ ref: string; id: string }>;
}

/**
 * Execute cleanup tiers against live storage data. Rebuilding the plan limits
 * stale selections, but inventory and Docker deletion are not atomic.
 */
export async function runHostMaintenance(deps: RunHostMaintenanceDeps = {}): Promise<CleanupRunResult> {
  if (maintenanceState === "running") {
    throw new Error("host maintenance is already running");
  }
  const tiers = deps.tiers ?? [...SAFE_TIERS];
  if (tiers.length === 0) {
    throw new Error("no cleanup tiers requested");
  }
  for (const tier of tiers) {
    if (!isCleanupTier(tier)) {
      throw new Error(`unknown cleanup tier ${JSON.stringify(tier)}`);
    }
  }
  if (tiers.includes("versioned") && deps.confirmed !== true) {
    throw new Error('the "versioned" tier requires explicit confirmation');
  }
  if (tiers.includes("versioned") && !deps.images?.length) {
    throw new Error("versioned cleanup requires selected images");
  }

  const docker = deps.docker ?? dockerCommand;
  const exec = deps.exec ?? execInAiDev;
  const policy = deps.policy ?? (deps.readPolicy ? deps.readPolicy() : readHostMaintenancePolicy());

  maintenanceState = "running";
  lastError = null;
  const startedAt = new Date().toISOString();
  emit("all", `cleanup started (tiers: ${tiers.join(", ")})`);

  const tierResults: TierResult[] = [];
  let ok = true;
  let availBeforeBytes: number | null = null;
  try {
    const before = await collectHostStorage({ docker, exec });
    availBeforeBytes = before.root?.availBytes ?? null;
    const plan = planHostMaintenance(before, policy);
    if (tiers.some((tier) => tier === "dangling" || tier === "versioned") && before.collectionComplete !== true) {
      throw new Error("image/container inventory incomplete; refusing image cleanup");
    }
    let selectedVersioned: PlannedImageDeletion[] = [];
    if (tiers.includes("versioned")) {
      const selected = deps.images ?? [];
      const selectedIds = new Set<string>();
      const planned = new Map(plan.versioned.map((image) => [`${image.ref}\0${image.id}`, image]));
      for (const item of selected) {
        const id = normalizeId(item?.id ?? "");
        if (!item || typeof item.ref !== "string" || item.ref.length < 1 || item.ref.length > 512 ||
            !/^[a-fA-F0-9]{64}$/.test(id) || selectedIds.has(id.toLowerCase()) ||
            !planned.has(`${item.ref}\0${id}`)) {
          throw new Error("selected image does not match current cleanup plan");
        }
        selectedIds.add(id.toLowerCase());
      }
      if (selectedIds.size !== selected.length) {
        throw new Error("duplicate image ID selection");
      }
      selectedVersioned = selected.map((item) => planned.get(`${item.ref}\0${normalizeId(item.id)}`)!).filter(Boolean);
    }

    if (tiers.includes("dangling")) {
      emit("dangling", `pruning dangling images (${plan.dangling.length} planned)`);
      const expected = new Set(plan.dangling.map((d) => normalizeId(d.id)));
      const result = { stdout: "", stderr: "", exitCode: 0 };
      const removedRefs: string[] = [];
      for (const id of expected) {
        const inspection = await docker(`image inspect --format '{{json .RepoTags}}' sha256:${id}`, 15_000).catch(() => null);
        if (!inspection || inspection.exitCode !== 0) {
          result.exitCode = 1;
          result.stderr += `skip ${id}: tag recheck failed\n`;
          continue;
        }
        let tags: unknown;
        try {
          tags = JSON.parse(inspection.stdout.trim());
        } catch {
          result.exitCode = 1;
          result.stderr += `skip ${id}: invalid tag recheck\n`;
          continue;
        }
        if (!Array.isArray(tags) || tags.length !== 0) {
          result.exitCode = 1;
          const reason = Array.isArray(tags) ? "image is now tagged" : "tag recheck was not an empty array";
          result.stderr += `skip ${id}: ${reason}\n`;
          emit("dangling", `skipped ${id}: ${reason}`);
          continue;
        }
        const removed = await docker(`image rm --no-prune sha256:${id}`, 120_000);
        if (removed.exitCode !== 0) result.exitCode = removed.exitCode;
        result.stdout += removed.stdout;
        result.stderr += removed.stderr;
        if (removed.exitCode === 0) removedRefs.push(id);
      }
      tierResults.push({
        tier: "dangling",
        exitCode: result.exitCode,
        outputTail: tail(`${result.stdout}\n${result.stderr}`),
        removedRefs,
      });
      emit("dangling", result.exitCode === 0 ? "dangling prune done" : `dangling prune failed (exit ${result.exitCode})`);
      if (result.exitCode !== 0) ok = false;
    }

    if (tiers.includes("builder")) {
      emit("builder", `pruning build cache (keep ${policy.builderKeepStorageGb}GB)`);
      const result = await docker(
        `builder prune -f --keep-storage ${policy.builderKeepStorageGb}GB`,
        300_000,
      );
      tierResults.push({
        tier: "builder",
        exitCode: result.exitCode,
        outputTail: tail(`${result.stdout}\n${result.stderr}`),
        removedRefs: [],
      });
      emit("builder", result.exitCode === 0 ? "build cache prune done" : `build cache prune failed (exit ${result.exitCode})`);
      if (result.exitCode !== 0) ok = false;
    }

    if (tiers.includes("versioned")) {
      const removedRefs: string[] = [];
      let versionedOk = true;
      for (const deletion of selectedVersioned) {
        emit("versioned", `removing ${deletion.ref}`);
        const id = normalizeId(deletion.id);
        if (!/^[a-fA-F0-9]{64}$/.test(id)) {
          versionedOk = false;
          continue;
        }
        const inspection = await docker(`image inspect --format '{{json .RepoTags}}' sha256:${id}`, 15_000).catch(() => null);
        let tags: unknown;
        try {
          tags = inspection?.exitCode === 0 ? JSON.parse(inspection.stdout.trim()) : null;
        } catch {
          tags = null;
        }
        if (!Array.isArray(tags) || tags.length !== 1 || tags[0] !== deletion.ref) {
          versionedOk = false;
          emit("versioned", `skipped ${deletion.ref}: image tags changed or could not be verified`);
          continue;
        }
        const result = await docker(`image rm --no-prune sha256:${id}`, 120_000);
        if (result.exitCode === 0) {
          removedRefs.push(deletion.ref);
        } else {
          versionedOk = false;
          const aliases = aliasesByIdForRun(deletion.id, before.images);
          emit("versioned", `skipped ${deletion.ref}: docker image rm failed (exit ${result.exitCode})${aliases.length ? `; aliases: ${aliases.join(", ")}` : ""}`);
        }
      }
      tierResults.push({
        tier: "versioned",
        exitCode: versionedOk ? 0 : 1,
        outputTail: `removed ${removedRefs.length}/${selectedVersioned.length}`,
        removedRefs,
      });
      if (!versionedOk) ok = false;
    }
  } catch (error: unknown) {
    ok = false;
    const message = error instanceof Error ? error.message : String(error);
    lastError = message;
    emit("all", `cleanup failed: ${message}`);
  }

  let availAfterBytes: number | null = null;
  try {
    const after = await collectHostStorage({ docker, exec });
    availAfterBytes = after.root?.availBytes ?? null;
  } catch {
    availAfterBytes = null;
  }
  const freedBytes =
    availBeforeBytes !== null && availAfterBytes !== null ? availAfterBytes - availBeforeBytes : null;

  const finishedAt = new Date().toISOString();
  maintenanceState = ok ? "done" : "failed";
  lastRunAt = finishedAt;
  lastFreedBytes = freedBytes;
  if (!ok && lastError === null) {
    lastError = "one or more tiers failed";
  }
  emit("all", ok ? `cleanup done (observed free-space change: ${freedBytes ?? "unknown"} bytes)` : "cleanup finished with failures");

  return { startedAt, finishedAt, tiers: tierResults, availBeforeBytes, availAfterBytes, freedBytes, ok };
}
