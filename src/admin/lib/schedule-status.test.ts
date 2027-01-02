import { describe, expect, test } from "bun:test";
import {
  buildScheduleAuditCommand,
  createScheduleStatusProbe,
  parseScheduleAuditOutput,
  SCHEDULE_AUDIT_SCRIPT,
} from "./schedule-status";
import type { ProjectCommand } from "./projects-overview";

const VALID_OUTPUT = JSON.stringify({
  workstation: "emma",
  projects: [
    {
      path: "/ws/alpha",
      schedule_count: 2,
      register: {
        primary: "emma",
        sch: 2,
        due: 2,
        active_sch: 1,
        active_due: 1,
        sch_items: [
          {
            id: "SCH-001",
            name: "job-a",
            schedule: "每日 00:30",
            scope: "單機",
            owner: "emma",
            status: "啟用",
          },
          {
            id: "SCH-002",
            name: "old-job",
            schedule: "每日 01:00",
            scope: "單機",
            owner: "emma",
            status: "停用",
          },
        ],
        due_items: [
          {
            id: "DUE-001",
            title: "clean snapshots",
            date: "2027-01-08",
            lead_days: 14,
            scope: "單機",
            owner: "emma",
            status: "排定",
          },
        ],
      },
      schedules: [
        {
          name: "job-a",
          summary: "daily 00:30",
          kind: "daily",
          enabled: true,
          has_check: true,
          next_run: "2027-01-03 00:30",
        },
        {
          name: "remind",
          summary: "once 2027-01-08 09:00",
          kind: "once",
          enabled: false,
          has_check: false,
          next_run: "-",
        },
      ],
    },
    {
      path: "/ws/beta",
      schedule_count: 0,
      register: { unconfigured: true },
      schedules: [],
    },
    {
      path: "/ws/gamma",
      schedule_count: 1,
      register: { error: "登記冊驗證失敗: bad row" },
      schedules: [
        {
          name: "unregistered",
          summary: "cron */5 * * * *",
          kind: "cron",
          enabled: true,
          has_check: false,
          next_run: "-",
        },
      ],
    },
    {
      path: "/ws/delta",
      schedule_count: 0,
      register: null,
      schedules: [],
    },
  ],
  warnings: [
    {
      kind: "unregistered",
      project: "/ws/gamma",
      projects: ["/ws/gamma"],
      message: "排程「unregistered」未登錄",
    },
    {
      kind: "time_overlap_info",
      project: "/ws/alpha / /ws/beta",
      projects: ["/ws/alpha", "/ws/beta"],
      message: "daily schedules too close",
    },
  ],
  infos: [
    {
      kind: "no_check_gate",
      project: "/ws/gamma",
      projects: ["/ws/gamma"],
      message: "排程無 check gate",
    },
    {
      kind: "register_unconfigured",
      project: "/ws/beta",
      projects: ["/ws/beta"],
      message: "empty template",
    },
  ],
});

describe("parseScheduleAuditOutput", () => {
  test("projects valid, unconfigured, invalid, and missing registers into UI summaries", () => {
    const parsed = parseScheduleAuditOutput(VALID_OUTPUT);
    expect(parsed).not.toBeNull();
    if (!parsed) return;
    expect(parsed.workstation).toBe("emma");

    const alpha = parsed.projects.get("/ws/alpha");
    expect(alpha).toBeDefined();
    expect(alpha?.register).toEqual({
      state: "valid",
      primary: "emma",
      error: null,
      totalSch: 2,
      activeSch: 1,
      totalDue: 2,
      activeDue: 1,
      sch: [
        { id: "SCH-001", name: "job-a", schedule: "每日 00:30", scope: "單機", owner: "emma", status: "啟用" },
        { id: "SCH-002", name: "old-job", schedule: "每日 01:00", scope: "單機", owner: "emma", status: "停用" },
      ],
      due: [
        { id: "DUE-001", title: "clean snapshots", date: "2027-01-08", leadDays: 14, scope: "單機", owner: "emma", status: "排定" },
      ],
    });
    expect(alpha?.local).toEqual({
      total: 2,
      enabled: 1,
      disabled: 1,
      tasks: [
        { name: "job-a", summary: "daily 00:30", kind: "daily", enabled: true, hasCheck: true, nextRun: "2027-01-03 00:30" },
        { name: "remind", summary: "once 2027-01-08 09:00", kind: "once", enabled: false, hasCheck: false, nextRun: null },
      ],
    });
    // Cross-project findings attach to every referenced project.
    expect(alpha?.infos).toEqual([]);
    expect(alpha?.warnings).toEqual([
      { kind: "time_overlap_info", message: "daily schedules too close" },
    ]);

    const beta = parsed.projects.get("/ws/beta");
    expect(beta?.register.state).toBe("unconfigured");
    expect(beta?.register.error).toBeNull();
    expect(beta?.local.total).toBe(0);
    expect(beta?.infos).toEqual([{ kind: "register_unconfigured", message: "empty template" }]);
    expect(beta?.warnings).toEqual([
      { kind: "time_overlap_info", message: "daily schedules too close" },
    ]);

    const gamma = parsed.projects.get("/ws/gamma");
    expect(gamma?.register.state).toBe("invalid");
    expect(gamma?.register.error).toContain("bad row");
    expect(gamma?.local.tasks[0]?.kind).toBe("cron");
    expect(gamma?.warnings).toEqual([
      { kind: "unregistered", message: "排程「unregistered」未登錄" },
    ]);
    expect(gamma?.infos).toEqual([
      { kind: "no_check_gate", message: "排程無 check gate" },
    ]);

    const delta = parsed.projects.get("/ws/delta");
    expect(delta?.register.state).toBe("missing");
    expect(delta?.local.total).toBe(0);
  });

  test("falls back cleanly when older audit JSON omits active counts or projects arrays", () => {
    const parsed = parseScheduleAuditOutput(JSON.stringify({
      workstation: "emma",
      projects: [
        {
          path: "/ws/old",
          schedule_count: 0,
          register: { primary: "emma", sch: 3, due: 2 },
          schedules: [],
        },
      ],
      warnings: [{ kind: "no_register", project: "/ws/old", message: "legacy finding" }],
      infos: [],
    }));
    expect(parsed?.projects.get("/ws/old")?.register).toMatchObject({
      state: "valid",
      totalSch: 3,
      activeSch: 3,
      totalDue: 2,
      activeDue: 2,
    });
    expect(parsed?.projects.get("/ws/old")?.warnings).toEqual([
      { kind: "no_register", message: "legacy finding" },
    ]);
  });

  test("rejects malformed output", () => {
    expect(parseScheduleAuditOutput("not json")).toBeNull();
    expect(parseScheduleAuditOutput(JSON.stringify({ workstation: "emma" }))).toBeNull();
    expect(parseScheduleAuditOutput(JSON.stringify({ projects: "nope" }))).toBeNull();
    expect(parseScheduleAuditOutput("[]")).toBeNull();
  });
});

describe("buildScheduleAuditCommand", () => {
  test("quotes the workspace root and requests JSON from the baked audit script", () => {
    const command = buildScheduleAuditCommand("/home/devuser/workspace");
    expect(command).toContain(SCHEDULE_AUDIT_SCRIPT);
    expect(command).toContain("--json");
    expect(command).toContain("--workspace-root '/home/devuser/workspace'");

    const quoted = buildScheduleAuditCommand("/tmp/it's a workspace");
    expect(quoted).toContain("--workspace-root '/tmp/it'\\''s a workspace'");
  });
});

describe("createScheduleStatusProbe", () => {
  function auditJson(paths: string[]): string {
    return JSON.stringify({
      workstation: "emma",
      projects: paths.map((path) => ({
        path,
        schedule_count: 1,
        register: { primary: "emma", sch: 1, due: 0, active_sch: 1, active_due: 0, sch_items: [], due_items: [] },
        schedules: [
          { name: "job-a", summary: "daily 00:30", kind: "daily", enabled: true, has_check: true, next_run: "2027-01-03 00:30" },
        ],
      })),
      warnings: [],
      infos: [],
    });
  }

  test("runs one command for all roots and maps results by project root", async () => {
    const calls: string[] = [];
    const command: ProjectCommand = async (source) => {
      calls.push(source);
      return { exitCode: 0, stdout: auditJson(["/ws/alpha", "/ws/beta"]), stderr: "" };
    };
    const provider = createScheduleStatusProbe({ command, workspaceRoot: "/ws" });
    const result = await provider.probe(["/ws/alpha", "/ws/beta", "/ws/unknown"]);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("--workspace-root '/ws'");
    expect(result.get("/ws/alpha")?.register.activeSch).toBe(1);
    expect(result.get("/ws/beta")?.local.enabled).toBe(1);
    expect(result.get("/ws/unknown")).toBeNull();
  });

  test("accepts exit code 1 (warnings present) and caches until invalidated", async () => {
    let calls = 0;
    const command: ProjectCommand = async () => {
      calls++;
      return { exitCode: 1, stdout: auditJson(["/ws/alpha"]), stderr: "" };
    };
    const provider = createScheduleStatusProbe({ command, workspaceRoot: "/ws", ttlMs: 60_000 });
    const first = await provider.probe(["/ws/alpha"]);
    const second = await provider.probe(["/ws/alpha"]);
    expect(calls).toBe(1);
    expect(first.get("/ws/alpha")?.local.total).toBe(1);
    expect(second.get("/ws/alpha")?.register.activeSch).toBe(1);
    provider.invalidate();
    await provider.probe(["/ws/alpha"]);
    expect(calls).toBe(2);
  });

  test("does not cache a probe result that resolves after invalidate", async () => {
    let calls = 0;
    let release: (() => void) | null = null;
    const command: ProjectCommand = async () => {
      calls++;
      if (calls === 1) {
        await new Promise<void>((resolve) => { release = resolve; });
      }
      return { exitCode: 0, stdout: auditJson(["/ws/alpha"]), stderr: "" };
    };
    const provider = createScheduleStatusProbe({ command, workspaceRoot: "/ws", ttlMs: 60_000 });
    const firstProbe = provider.probe(["/ws/alpha"]);
    provider.invalidate();
    release?.();
    await firstProbe;
    await provider.probe(["/ws/alpha"]);
    expect(calls).toBe(2);
  });

  test("returns nulls on probe failure, non-zero execution error, or malformed output", async () => {
    const failing: ProjectCommand = async () => ({ exitCode: 2, stdout: "", stderr: "no label" });
    const p1 = createScheduleStatusProbe({ command: failing, workspaceRoot: "/ws" });
    expect((await p1.probe(["/ws/alpha"])).get("/ws/alpha")).toBeNull();

    const malformed: ProjectCommand = async () => ({ exitCode: 0, stdout: "not json", stderr: "" });
    const p2 = createScheduleStatusProbe({ command: malformed, workspaceRoot: "/ws" });
    expect((await p2.probe(["/ws/alpha"])).get("/ws/alpha")).toBeNull();

    const throwing: ProjectCommand = async () => { throw new Error("docker exec failed"); };
    const p3 = createScheduleStatusProbe({ command: throwing, workspaceRoot: "/ws" });
    expect((await p3.probe(["/ws/alpha"])).get("/ws/alpha")).toBeNull();
  });

  test("returns an empty map without running a command when no project roots are given", async () => {
    let called = false;
    const command: ProjectCommand = async () => {
      called = true;
      return { exitCode: 0, stdout: "{}", stderr: "" };
    };
    const provider = createScheduleStatusProbe({ command, workspaceRoot: "/ws" });
    const result = await provider.probe([]);
    expect(result.size).toBe(0);
    expect(called).toBe(false);
  });
});
