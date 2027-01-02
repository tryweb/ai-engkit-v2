import { expect, test, type Page } from "@playwright/test";

test.describe.configure({ mode: "serial" });

async function signIn(page: Page) {
  await page.goto("/login", { waitUntil: "networkidle" });
  await page.getByRole("textbox", { name: "Password" }).fill(process.env.ADMIN_PASSWORD ?? "testadmin123");
  await page.getByRole("button", { name: "Sign In" }).click();
  await expect(page).not.toHaveURL(/\/login$/);
}

type ScheduleSummary = {
  workstation: string;
  register: {
    state: "valid" | "unconfigured" | "invalid" | "missing";
    primary: string | null;
    error: string | null;
    totalSch: number;
    activeSch: number;
    totalDue: number;
    activeDue: number;
    sch: Array<Record<string, string>>;
    due: Array<Record<string, string | number | null>>;
  };
  local: {
    total: number;
    enabled: number;
    disabled: number;
    tasks: Array<Record<string, unknown>>;
  };
  warnings: Array<{ kind: string; message: string }>;
  infos: Array<{ kind: string; message: string }>;
};

function project(schedule: ScheduleSummary | null) {
  return {
    features: { knowledge: false, maintenance: true, openspec: false, superpowers: false, "security-audit": false },
    remote: null,
    disabled: false,
    codegraph: null,
    leanctx: null,
    stats: null,
    schedule,
  };
}

const validSchedule: ScheduleSummary = {
  workstation: "emma",
  register: {
    state: "valid",
    primary: "emma",
    error: null,
    totalSch: 3,
    activeSch: 2,
    totalDue: 2,
    activeDue: 1,
    sch: [
      { id: "SCH-001", name: "`job-a`", schedule: "每日 00:30", scope: "單機", owner: "emma", status: "啟用" },
      { id: "SCH-002", name: "`job-b`", schedule: "cron `*/30 * * * *`", scope: "單機", owner: "emma", status: "啟用" },
      { id: "SCH-003", name: "`old`", schedule: "每日 01:00", scope: "單機", owner: "emma", status: "停用" },
    ],
    due: [
      { id: "DUE-001", title: "clean snapshots", date: "2027-01-08", leadDays: 14, scope: "單機", owner: "emma", status: "排定" },
    ],
  },
  local: {
    total: 3,
    enabled: 2,
    disabled: 1,
    tasks: [
      { name: "job-a", summary: "daily 00:30", kind: "daily", enabled: true, hasCheck: true, nextRun: "2027-01-03 00:30", prompt: "SECRET_PROMPT" },
      { name: "remind", summary: "once 2027-01-08 09:00", kind: "once", enabled: true, hasCheck: false, nextRun: "2027-01-08 09:00" },
      { name: "old", summary: "daily 01:00", kind: "daily", enabled: false, hasCheck: false, nextRun: null },
    ],
  },
  warnings: [{ kind: "unregistered", message: "排程「extra」未登錄於 register SCH 表" }],
  infos: [{ kind: "no_check_gate", message: "排程無 check gate" }],
};

const overview = {
  "sched-valid": project(validSchedule),
  "sched-unconfigured": project({
    workstation: "emma",
    register: {
      state: "unconfigured",
      primary: null,
      error: null,
      totalSch: 0,
      activeSch: 0,
      totalDue: 0,
      activeDue: 0,
      sch: [],
      due: [],
    },
    local: { total: 0, enabled: 0, disabled: 0, tasks: [] },
    warnings: [],
    infos: [{ kind: "register_unconfigured", message: "empty template" }],
  }),
  "sched-none": project({
    workstation: "emma",
    register: {
      state: "missing",
      primary: null,
      error: null,
      totalSch: 0,
      activeSch: 0,
      totalDue: 0,
      activeDue: 0,
      sch: [],
      due: [],
    },
    local: { total: 0, enabled: 0, disabled: 0, tasks: [] },
    warnings: [],
    infos: [],
  }),
  "sched-unknown": project(null),
};

async function openProjects(page: Page) {
  await signIn(page);
  await page.route("**/api/projects/overview", (route) => route.fulfill({ json: overview }));
  await page.goto("/projects", { waitUntil: "networkidle" });
}

function row(page: Page, name: string) {
  return page.locator(`[data-project="${name}"]`);
}

test("renders schedule badges for periodic and one-time counts", async ({ page }) => {
  await openProjects(page);

  const valid = row(page, "sched-valid").getByRole("button", { name: /Schedules with warnings/ });
  await expect(valid).toHaveText("SCH 2 · DUE 1 ⚠");
  await expect(valid).toHaveAttribute("title", /2 periodic, 1 one-time/);

  const unconfigured = row(page, "sched-unconfigured").getByRole("button", { name: /Schedules: none/ });
  await expect(unconfigured).toHaveText("no schedules");
  await expect(unconfigured).toHaveAttribute("title", /empty template/);

  const none = row(page, "sched-none").getByRole("button", { name: /Schedules: none/ });
  await expect(none).toHaveText("no schedules");

  const unknown = row(page, "sched-unknown").getByRole("button", { name: /Schedules: status unknown/ });
  await expect(unknown).toHaveText("sched?");
});

test("drawer shows the read-only schedule summary and warnings", async ({ page }) => {
  await openProjects(page);
  await row(page, "sched-valid").getByRole("button", { name: /Schedules with warnings/ }).click();

  const drawer = page.locator("#project-drawer");
  await expect(drawer).toBeVisible();
  const section = drawer.locator("#drawer-schedules");
  await expect(section).toContainText("Schedules");
  await expect(section).toContainText("Workstation: emma");
  await expect(section).toContainText("Register: Valid · Primary emma");
  await expect(section).toContainText("Periodic (SCH): 2 active · 3 total");
  await expect(section).toContainText("One-time (DUE): 1 pending · 2 total");
  await expect(section).toContainText("Local OpenChamber: 2 enabled · 3 total");
  await expect(section).toContainText("Next local run: 2027-01-03 00:30");
  await expect(section).toContainText("SCH-001 — job-a · 每日 00:30 (單機 / emma)");
  await expect(section).toContainText("DUE-001");
  await expect(section).toContainText("clean snapshots");
  await expect(section).toContainText("Warnings (1)");
  await expect(section).toContainText("unregistered");
  await expect(section).toContainText("Notes: no_check_gate ×1");
  await expect(section).not.toContainText("SECRET_PROMPT");
  // Schedules stay read-only: no mutation controls in the section.
  await expect(section.locator("button, input, select, textarea, a")).toHaveCount(0);

  await drawer.locator("#drawer-close").click();
  await row(page, "sched-unconfigured").getByRole("button", { name: /Schedules: none/ }).click();
  const unconfiguredSection = page.locator("#drawer-schedules");
  await expect(unconfiguredSection).toContainText("Empty template (not configured)");
  await expect(unconfiguredSection).toContainText("Notes: register_unconfigured ×1");
});

test("schedule filters narrow the project list", async ({ page }) => {
  await openProjects(page);

  await page.locator("#filter-schedule").selectOption("periodic");
  await expect(row(page, "sched-valid")).toBeVisible();
  await expect(row(page, "sched-none")).toBeHidden();

  await page.locator("#filter-schedule").selectOption("once");
  await expect(row(page, "sched-valid")).toBeVisible();
  await expect(row(page, "sched-unconfigured")).toBeHidden();

  await page.locator("#filter-schedule").selectOption("warnings");
  await expect(row(page, "sched-valid")).toBeVisible();
  await expect(row(page, "sched-none")).toBeHidden();

  await page.locator("#filter-schedule").selectOption("unconfigured");
  await expect(row(page, "sched-unconfigured")).toBeVisible();
  await expect(row(page, "sched-none")).toBeVisible();
  await expect(row(page, "sched-valid")).toBeHidden();

  await page.locator("#filter-schedule").selectOption("none");
  await expect(row(page, "sched-none")).toBeVisible();
  await expect(row(page, "sched-valid")).toBeHidden();

  await page.locator("#btn-clear-filters").click();
  await expect(row(page, "sched-valid")).toBeVisible();
  await expect(row(page, "sched-unknown")).toBeVisible();
});
