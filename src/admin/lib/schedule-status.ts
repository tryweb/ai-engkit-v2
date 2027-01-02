import type { ProjectCommand } from "./projects-overview";

/**
 * Per-project schedule summary for the Admin Projects page.
 *
 * Data comes from the read-only workstation audit tool that already ships in
 * the image (`workstation_schedule_audit.py --json --workspace-root ...`),
 * executed inside ai-dev through the injected `ProjectCommand`. The Admin
 * container has no workspace or OpenChamber volume, so no probe reads local
 * files directly. The audit output is cached with a TTL and every failure
 * yields `null` for that project without blocking the rest of the overview.
 */

export const SCHEDULE_AUDIT_SCRIPT =
  "/opt/opencode/baked-skills/enable-finalize-maintenance/workstation_schedule_audit.py";

export type ScheduleRegisterState = "valid" | "unconfigured" | "invalid" | "missing";

export interface ScheduleRegisterItem {
  id: string;
  name: string;
  schedule: string;
  scope: string;
  owner: string;
  status: string;
}

export interface ScheduleDueItem {
  id: string;
  title: string;
  date: string;
  leadDays: number | null;
  scope: string;
  owner: string;
  status: string;
}

export interface LocalScheduleItem {
  name: string;
  summary: string;
  kind: string;
  enabled: boolean;
  hasCheck: boolean;
  /** Formatted `YYYY-MM-DD HH:MM` (Asia/Taipei) or null when absent. */
  nextRun: string | null;
}

export interface ScheduleFinding {
  kind: string;
  message: string;
}

export interface ProjectScheduleStatus {
  workstation: string | null;
  register: {
    state: ScheduleRegisterState;
    primary: string | null;
    error: string | null;
    totalSch: number;
    activeSch: number;
    totalDue: number;
    activeDue: number;
    sch: ScheduleRegisterItem[];
    due: ScheduleDueItem[];
  };
  local: {
    total: number;
    enabled: number;
    disabled: number;
    tasks: LocalScheduleItem[];
  };
  warnings: ScheduleFinding[];
  infos: ScheduleFinding[];
}

interface ParsedFinding extends ScheduleFinding {
  projects: string[];
}

export interface ParsedScheduleAudit {
  workstation: string | null;
  projects: Map<string, ProjectScheduleStatus>;
  warnings: ParsedFinding[];
  infos: ParsedFinding[];
}

export interface ProjectScheduleStatusProvider {
  /**
   * Batched, cached, read-only schedule summary keyed by canonical project
   * root. `null` means unknown (probe failure or project not in the scan).
   */
  probe(projectRoots: readonly string[]): Promise<Map<string, ProjectScheduleStatus | null>>;
  invalidate(): void;
}

export interface ScheduleProbeOptions {
  command: ProjectCommand;
  workspaceRoot: string;
  /** Cache TTL in ms (default 60_000). */
  ttlMs?: number;
  /** Per-probe command timeout in ms (default 10_000). */
  probeTimeoutMs?: number;
}

const DEFAULT_TTL_MS = 60_000;
const DEFAULT_PROBE_TIMEOUT_MS = 10_000;
const MAX_TEXT = 500;
const MAX_ITEMS = 100;
const ACTIVE_SCH_STATUS = new Set(["啟用", "active", "enabled"]);
const ACTIVE_DUE_STATUS = new Set(["排定", "active", "scheduled"]);

function shq(value: string): string {
  return "'" + value.replace(/'/g, "'\\''") + "'";
}

export function buildScheduleAuditCommand(workspaceRoot: string): string {
  return `python3 ${SCHEDULE_AUDIT_SCRIPT} --json --workspace-root ${shq(workspaceRoot)}`;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function text(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.length > MAX_TEXT ? value.slice(0, MAX_TEXT - 1) + "…" : value;
}

function nonNegInt(value: unknown, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.trunc(value));
}

function bool(value: unknown): boolean {
  return value === true;
}

function parseRegisterItems(raw: unknown): ScheduleRegisterItem[] {
  if (!Array.isArray(raw)) return [];
  const items: ScheduleRegisterItem[] = [];
  for (const entry of raw.slice(0, MAX_ITEMS)) {
    const r = asRecord(entry);
    if (!r) continue;
    const id = text(r.id);
    if (!id) continue;
    items.push({
      id,
      name: text(r.name),
      schedule: text(r.schedule),
      scope: text(r.scope),
      owner: text(r.owner),
      status: text(r.status),
    });
  }
  return items;
}

function parseDueItems(raw: unknown): ScheduleDueItem[] {
  if (!Array.isArray(raw)) return [];
  const items: ScheduleDueItem[] = [];
  for (const entry of raw.slice(0, MAX_ITEMS)) {
    const r = asRecord(entry);
    if (!r) continue;
    const id = text(r.id);
    if (!id) continue;
    const lead = r.lead_days;
    items.push({
      id,
      title: text(r.title),
      date: text(r.date),
      leadDays: typeof lead === "number" && Number.isFinite(lead) ? Math.trunc(lead) : null,
      scope: text(r.scope),
      owner: text(r.owner),
      status: text(r.status),
    });
  }
  return items;
}

function emptyRegister(state: ScheduleRegisterState, error: string | null = null): ProjectScheduleStatus["register"] {
  return {
    state,
    primary: null,
    error,
    totalSch: 0,
    activeSch: 0,
    totalDue: 0,
    activeDue: 0,
    sch: [],
    due: [],
  };
}

function parseRegister(raw: unknown): ProjectScheduleStatus["register"] {
  if (raw === null || raw === undefined) return emptyRegister("missing");
  const r = asRecord(raw);
  if (!r) return emptyRegister("invalid", "Invalid register payload");
  if (typeof r.error === "string" && r.error.trim() !== "") {
    return emptyRegister("invalid", text(r.error));
  }
  if (r.unconfigured === true) return emptyRegister("unconfigured");

  const sch = parseRegisterItems(r.sch_items);
  const due = parseDueItems(r.due_items);
  const totalSch = nonNegInt(r.sch, sch.length);
  const totalDue = nonNegInt(r.due, due.length);
  const activeSchFromItems = sch.filter((item) => ACTIVE_SCH_STATUS.has(item.status.trim())).length;
  const activeDueFromItems = due.filter((item) => ACTIVE_DUE_STATUS.has(item.status.trim())).length;
  const activeSch = nonNegInt(
    r.active_sch,
    sch.length > 0 ? activeSchFromItems : totalSch,
  );
  const activeDue = nonNegInt(
    r.active_due,
    due.length > 0 ? activeDueFromItems : totalDue,
  );
  return {
    state: "valid",
    primary: typeof r.primary === "string" && r.primary.trim() !== "" ? text(r.primary) : null,
    error: null,
    totalSch,
    activeSch,
    totalDue,
    activeDue,
    sch,
    due,
  };
}

function parseLocalSchedules(raw: unknown): ProjectScheduleStatus["local"] {
  const tasks: LocalScheduleItem[] = [];
  if (Array.isArray(raw)) {
    for (const entry of raw.slice(0, MAX_ITEMS)) {
      const r = asRecord(entry);
      if (!r) continue;
      const name = text(r.name);
      if (!name) continue;
      const nextRun = text(r.next_run);
      tasks.push({
        name,
        summary: text(r.summary),
        kind: text(r.kind) || "unknown",
        enabled: bool(r.enabled),
        hasCheck: bool(r.has_check),
        nextRun: nextRun && nextRun !== "-" ? nextRun : null,
      });
    }
  }
  const enabled = tasks.filter((task) => task.enabled).length;
  return { total: tasks.length, enabled, disabled: tasks.length - enabled, tasks };
}

function parseFindings(raw: unknown): ParsedFinding[] {
  if (!Array.isArray(raw)) return [];
  const out: ParsedFinding[] = [];
  for (const entry of raw) {
    const r = asRecord(entry);
    if (!r) continue;
    const kind = text(r.kind);
    if (!kind) continue;
    let projects: string[] = [];
    if (Array.isArray(r.projects)) {
      projects = r.projects.filter((item): item is string => typeof item === "string" && item !== "");
    } else if (typeof r.project === "string") {
      projects = r.project.split(" / ").map((item) => item.trim()).filter(Boolean);
    }
    out.push({ kind, message: text(r.message), projects });
  }
  return out;
}

export function parseScheduleAuditOutput(stdout: string): ParsedScheduleAudit | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return null;
  }
  const root = asRecord(parsed);
  if (!root || !Array.isArray(root.projects)) return null;

  const workstation = typeof root.workstation === "string" && root.workstation.trim() !== ""
    ? text(root.workstation)
    : null;
  const warnings = parseFindings(root.warnings);
  const infos = parseFindings(root.infos);
  const projects = new Map<string, ProjectScheduleStatus>();

  for (const entry of root.projects) {
    const r = asRecord(entry);
    if (!r) continue;
    const path = typeof r.path === "string" ? r.path : "";
    if (!path) continue;
    const summary: ProjectScheduleStatus = {
      workstation,
      register: parseRegister(r.register),
      local: parseLocalSchedules(r.schedules),
      warnings: warnings
        .filter((finding) => finding.projects.includes(path))
        .map(({ kind, message }) => ({ kind, message })),
      infos: infos
        .filter((finding) => finding.projects.includes(path))
        .map(({ kind, message }) => ({ kind, message })),
    };
    projects.set(path, summary);
  }
  return { workstation, projects, warnings, infos };
}

async function runScheduleAudit(
  command: ProjectCommand,
  workspaceRoot: string,
  timeoutMs: number,
  roots: readonly string[],
): Promise<Map<string, ProjectScheduleStatus | null>> {
  const result = new Map<string, ProjectScheduleStatus | null>();
  for (const root of roots) result.set(root, null);
  try {
    const exec = await command(buildScheduleAuditCommand(workspaceRoot), timeoutMs);
    // Exit 1 only means warnings were found; the JSON report is still valid.
    if (exec.exitCode !== 0 && exec.exitCode !== 1) return result;
    const parsed = parseScheduleAuditOutput(exec.stdout);
    if (!parsed) return result;
    for (const root of roots) {
      const summary = parsed.projects.get(root);
      if (summary) result.set(root, summary);
    }
  } catch {
    // Keep all entries null (unknown) on command failure.
  }
  return result;
}

export function createScheduleStatusProbe(options: ScheduleProbeOptions): ProjectScheduleStatusProvider {
  const { command, workspaceRoot } = options;
  const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
  const timeoutMs = options.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  let cache: { at: number; rootsKey: string; value: Map<string, ProjectScheduleStatus | null> } | null = null;
  let inFlight: { rootsKey: string; promise: Promise<Map<string, ProjectScheduleStatus | null>> } | null = null;
  let generation = 0;

  async function probe(
    projectRoots: readonly string[],
  ): Promise<Map<string, ProjectScheduleStatus | null>> {
    const roots = [...new Set(projectRoots)];
    const result = new Map<string, ProjectScheduleStatus | null>();
    if (roots.length === 0) return result;
    const rootsKey = JSON.stringify([...roots].sort());
    const now = Date.now();
    if (cache !== null && now - cache.at < ttlMs && cache.rootsKey === rootsKey) {
      return new Map(cache.value);
    }
    if (inFlight !== null && inFlight.rootsKey === rootsKey) {
      return new Map(await inFlight.promise);
    }
    const currentGeneration = generation;
    const promise = runScheduleAudit(command, workspaceRoot, timeoutMs, roots)
      .then((value) => {
        // An invalidate() during the probe must prevent the stale result from
        // being cached after it resolves.
        if (generation === currentGeneration) {
          cache = { at: Date.now(), rootsKey, value };
        }
        return value;
      })
      .finally(() => {
        if (inFlight !== null && inFlight.promise === promise) inFlight = null;
      });
    inFlight = { rootsKey, promise };
    return new Map(await promise);
  }

  return {
    probe,
    invalidate(): void {
      generation += 1;
      cache = null;
      inFlight = null;
    },
  };
}
