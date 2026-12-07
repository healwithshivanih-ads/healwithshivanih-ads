/**
 * A live plan with NO menu gets its first two weeks built by the 07:00 cron.
 *
 * cl-911 (7 Dec 2026): the plan was published from chat, never got its first
 * menu build, and the client app showed no meals and no recipes. The cron did
 * find him, but sent him to generate-week-menu.py, which can only ADD a week to
 * a menu that exists, so it failed every morning ("plan has no app_menu yet")
 * and nobody saw it. Now the queue marks the row `firstMenu` and the route
 * builds it through ensureDetailedMenuAction, the coach's own "Detailed" path.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

function planYaml(clientId: string, weeks: string): string {
  const today = new Date().toISOString().slice(0, 10);
  return [
    `slug: ${clientId}-plan`,
    `client_id: ${clientId}`,
    `meal_plan_started_on: ${today}`,
    "plan_period_weeks: 12",
    "app_menu:",
    `  weeks: ${weeks}`,
    "",
  ].join("\n");
}

let root: string;
let prevRoot: string | undefined;

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "fm-plans-firstmenu-"));
  await mkdir(path.join(root, "published"), { recursive: true });
  for (const id of ["cl-empty", "cl-hasmenu", "cl-nostyle", "cl-principles", "cl-maint"]) {
    await mkdir(path.join(root, "clients", id), { recursive: true });
  }
  await writeFile(path.join(root, "clients", "cl-empty", "client.yaml"), "client_id: cl-empty\nmeal_plan_style: hybrid\n");
  await writeFile(path.join(root, "clients", "cl-hasmenu", "client.yaml"), "client_id: cl-hasmenu\n");
  await writeFile(path.join(root, "clients", "cl-nostyle", "client.yaml"), "client_id: cl-nostyle\n");
  await writeFile(path.join(root, "published", "cl-empty-plan.yaml"), planYaml("cl-empty", "[]"));
  // Week 1 is live and week 2 starts in 7 days: nothing owed today.
  await writeFile(
    path.join(root, "published", "cl-hasmenu-plan.yaml"),
    planYaml("cl-hasmenu", "\n    - week: 1\n      days: []"),
  );
  // No app_menu key at all — the cl-911 shape (app_menu: null).
  await writeFile(
    path.join(root, "published", "cl-nostyle-plan.yaml"),
    `slug: cl-nostyle-plan\nclient_id: cl-nostyle\nmeal_plan_started_on: ${new Date().toISOString().slice(0, 10)}\nplan_period_weeks: 12\napp_menu: null\n`,
  );
  await writeFile(path.join(root, "clients", "cl-principles", "client.yaml"), "client_id: cl-principles\nmeal_plan_style: principles\n");
  await writeFile(path.join(root, "clients", "cl-maint", "client.yaml"), "client_id: cl-maint\n");
  await writeFile(path.join(root, "published", "cl-principles-plan.yaml"), planYaml("cl-principles", "[]"));
  await writeFile(
    path.join(root, "published", "cl-maint-plan.yaml"),
    planYaml("cl-maint", "[]") + "is_maintenance: true\n",
  );
  prevRoot = process.env.FMDB_PLANS_DIR;
  process.env.FMDB_PLANS_DIR = root;
});

afterAll(async () => {
  if (prevRoot === undefined) delete process.env.FMDB_PLANS_DIR;
  else process.env.FMDB_PLANS_DIR = prevRoot;
  await rm(root, { recursive: true, force: true });
});

describe("weekly menu queue", () => {
  it("marks a live plan with no menu as firstMenu, whatever the style says", async () => {
    const { weeklyMenuQueueAction } = await import("../weekly-menu");
    const rows = await weeklyMenuQueueAction();
    const byId = Object.fromEntries(rows.map((r) => [r.clientId, r]));
    expect(byId["cl-empty"]?.firstMenu).toBe(true);
    expect(byId["cl-nostyle"]?.firstMenu).toBe(true);
    // A plan that already has a menu is never sent to the first-menu build.
    expect(byId["cl-hasmenu"]?.firstMenu ?? false).toBe(false);
  });
});

describe("menu after Activate plan", () => {
  it("leaves the coach's own opt-outs and an existing menu alone", async () => {
    const { menuAfterPublishAction } = await import("../weekly-menu");
    expect(await menuAfterPublishAction("cl-principles")).toEqual({ ok: true, skipped: "principles client" });
    expect(await menuAfterPublishAction("cl-maint")).toEqual({ ok: true, skipped: "maintenance plan" });
    expect(await menuAfterPublishAction("cl-hasmenu")).toEqual({ ok: true, skipped: "already has a menu" });
  });

  it("publishPlan starts the menu build once the plan is live", () => {
    // Static pin: the build must hang off a successful publish, not the
    // welcome-email guard (FM_AUTO_PUBLISH_FOLLOWUPS), which is off in dev.
    const src = readFileSync(path.join(__dirname, "../plan-lifecycle.ts"), "utf-8");
    const pub = src.slice(src.indexOf("export async function publishPlan"));
    const call = pub.indexOf("menuAfterPublishAction(clientId)");
    expect(call).toBeGreaterThan(0);
    expect(call).toBeLessThan(pub.indexOf("FM_AUTO_PUBLISH_FOLLOWUPS"));
  });
});

describe("weekly-menu-drafts cron", () => {
  it("builds the first menu instead of asking the weekly drafter to extend nothing", async () => {
    vi.resetModules();
    const ensure = vi.fn(async () => ({ ok: true, weeks: 2, dishes: 70 }));
    const runShim = vi.fn(async () => ({ ok: true }));
    vi.doMock("@/lib/fmdb/shim", () => ({ runShim }));
    vi.doMock("@/lib/server-actions/weekly-menu", () => ({
      ensureDetailedMenuAction: ensure,
      weeklyMenuQueueAction: async () => [
        { clientId: "cl-empty", planSlug: "cl-empty-plan", targetWeek: 1, pending: false, onTravel: false, firstMenu: true },
        { clientId: "cl-next", planSlug: "cl-next-plan", targetWeek: 3, pending: false, onTravel: false, firstMenu: false },
      ],
    }));
    process.env.CRON_SECRET = "s";
    const { POST } = await import("@/app/api/cron/weekly-menu-drafts/route");
    const req = new Request("http://x/api/cron/weekly-menu-drafts", {
      method: "POST",
      headers: { "x-cron-secret": "s" },
    });
    const res = await POST(req as never);
    const body = (await res.json()) as { firstMenus: string[]; drafted: number };
    expect(ensure).toHaveBeenCalledWith("cl-empty");
    expect(runShim).toHaveBeenCalledTimes(1);
    expect((runShim.mock.calls[0] as unknown[])[0]).toBe("generate-week-menu.py");
    expect(body.firstMenus).toEqual(["cl-empty"]);
    expect(body.drafted).toBe(1);
    vi.doUnmock("@/lib/fmdb/shim");
    vi.doUnmock("@/lib/server-actions/weekly-menu");
  });
});
