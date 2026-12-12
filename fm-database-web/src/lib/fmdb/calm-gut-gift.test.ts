/**
 * scripts/calm-gut-gift.py writes a Calm Gut pilot place straight into the
 * Fly-synced tree, bypassing /api/guided-enroll. These tests run the real
 * script and read its record back through the app's own code, so a change to
 * the subscriber shape on either side fails here.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PY_TEST_TIMEOUT_MS, TEST_PYTHON } from "./test-python";

vi.mock("server-only", () => ({}));

const SCRIPT = path.resolve(__dirname, "../../../scripts/calm-gut-gift.py");
const OLD = { ...process.env };
let staging: string;
let plans: string;

function run(args: string[]) {
  const r = spawnSync(TEST_PYTHON, [SCRIPT, ...args], {
    encoding: "utf-8",
    env: { ...process.env, FMDB_STAGING_DIR: staging, FMDB_PLANS_DIR: plans, GUIDED_APP_BASE_URL: "https://app.test" },
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

function tokenFrom(out: string): string {
  const m = out.match(/https:\/\/app\.test\/app\/([0-9a-f]{32})/);
  if (!m) throw new Error(`no link in: ${out}`);
  return m[1];
}

function ymd(daysFromToday: number): string {
  return new Date(Date.now() + daysFromToday * 86_400_000).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
}

/** YYYY-MM-DD `months` calendar months (and `extraDays` days) before today, IST. */
function monthsAgo(months: number, extraDays = 0): string {
  const [y, m, d] = ymd(0).split("-").map(Number);
  return new Date(Date.UTC(y, m - 1 - months, d) - extraDays * 86_400_000).toISOString().slice(0, 10);
}

/** Edit the YAML of the place whose link is `token`. */
async function editPlace(token: string, edit: (raw: string) => string) {
  for (const id of await fs.readdir(path.join(staging, "guided"))) {
    const f = path.join(staging, "guided", id, "subscriber.yaml");
    const raw = await fs.readFile(f, "utf-8").catch(() => "");
    if (!raw.includes(token)) continue;
    await fs.writeFile(f, edit(raw));
    return;
  }
  throw new Error(`no place for ${token}`);
}

/** Make the place an OLDER gift: start moved back (the script only takes the
 *  last week) and no access_last_day, so it keeps the full year. */
async function setStart(token: string, start: string) {
  await editPlace(token, (raw) =>
    raw.replace(/^start_date: .*$/m, `start_date: '${start}'`).replace(/^access_last_day: .*\n/m, ""),
  );
}

/** Move a pilot place's last open day. */
async function setLastDay(token: string, last: string) {
  await editPlace(token, (raw) => raw.replace(/^access_last_day: .*$/m, `access_last_day: '${last}'`));
}

beforeAll(async () => {
  staging = await fs.mkdtemp(path.join(os.tmpdir(), "calm-gut-gift-staging-"));
  plans = await fs.mkdtemp(path.join(os.tmpdir(), "calm-gut-gift-plans-"));
  await fs.mkdir(path.join(plans, "clients", "cl-777"), { recursive: true });
  await fs.writeFile(path.join(plans, "clients", "cl-777", "client.yaml"), "id: cl-777\nemail: Client@Example.com\n");
  // The app reads guided/ from FMDB_PLANS_DIR; on Fly that IS the staging tree.
  process.env.FMDB_PLANS_DIR = staging;
});

afterAll(async () => {
  process.env = OLD;
  await fs.rm(staging, { recursive: true, force: true });
  await fs.rm(plans, { recursive: true, force: true });
});

describe("calm-gut-gift.py", () => {
  it("writes a gift place the app reads as a Calm Gut course with week 1 open", { timeout: PY_TEST_TIMEOUT_MS }, async () => {
    const r = run(["--name", "Asha Rao", "--email", "Asha@Example.com", "--phone", "+91 98200 00000"]);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    const token = tokenFrom(r.out);

    const { resolveGuidedSubscriberByToken } = await import("./guided-tier");
    const sub = await resolveGuidedSubscriberByToken(token);
    expect(sub).toMatchObject({
      product: "course",
      courses: ["calm-gut"],
      display_name: "Asha Rao",
      email: "asha@example.com",
      phone: "+919820000000",
      reason: "gift",
      amount_paisa: 0,
      status: "active",
      start_date: ymd(0),
      // A pilot place: free for 8 weeks, last day included.
      access_last_day: ymd(8 * 7 - 1),
      timezone: "Asia/Kolkata",
    });
    expect(sub!.payment_id).toMatch(/^gift-[A-Za-z0-9-]{8,}$/);

    const { getCourse } = await import("./courses");
    const { buildCourseAppData } = await import("./course-app");
    const app = await buildCourseAppData(sub!, getCourse("calm-gut")!, "Asia/Kolkata");
    expect(app.course?.only).toBe(true);
    const sessions = app.course!.tracks.filter((t) => t.kind === "session");
    expect(sessions.filter((t) => t.unlocked)).toHaveLength(1);
  });

  it("gives the same link again instead of a second place for the same email", { timeout: PY_TEST_TIMEOUT_MS }, async () => {
    const first = tokenFrom(run(["--name", "Ravi", "--email", "ravi@example.com"]).out);
    const again = run(["--name", "Ravi K", "--email", "RAVI@example.com"]);
    expect(again.code).toBe(0);
    expect(again.out).toContain("already has a Calm Gut place");
    expect(tokenFrom(again.out)).toBe(first);
    const dirs = await fs.readdir(path.join(staging, "guided"));
    expect(dirs).toHaveLength(2); // Asha + Ravi
  });

  it("refuses a client's email unless told to include them", { timeout: PY_TEST_TIMEOUT_MS }, () => {
    const no = run(["--name", "C", "--email", "client@example.com"]);
    expect(no.code).not.toBe(0);
    expect(no.err).toContain("cl-777");
    const yes = run(["--name", "C", "--email", "client@example.com", "--even-if-client"]);
    expect(yes.code).toBe(0);
  });

  it("refuses a future start and one more than a week back; takes a recent past one", { timeout: PY_TEST_TIMEOUT_MS }, async () => {
    expect(run(["--name", "F", "--email", "f@example.com", "--start", ymd(1)]).code).not.toBe(0);
    expect(run(["--name", "F", "--email", "f@example.com", "--start", ymd(-8)]).code).not.toBe(0);
    const ok = run(["--name", "F", "--email", "f@example.com", "--start", ymd(-7)]);
    expect(ok.code).toBe(0);
    const { resolveGuidedSubscriberByToken } = await import("./guided-tier");
    expect((await resolveGuidedSubscriberByToken(tokenFrom(ok.out)))?.start_date).toBe(ymd(-7));
  });

  it("keeps the app's year and pilot lengths (COURSE_ACCESS_MONTHS, PILOT_ACCESS_WEEKS)", async () => {
    const { COURSE_ACCESS_MONTHS, PILOT_ACCESS_WEEKS } = await import("./guided-tier");
    const py = await fs.readFile(SCRIPT, "utf-8");
    expect(py).toMatch(new RegExp(`^COURSE_ACCESS_MONTHS = ${COURSE_ACCESS_MONTHS}$`, "m"));
    expect(py).toMatch(new RegExp(`^PILOT_ACCESS_WEEKS = ${PILOT_ACCESS_WEEKS}$`, "m"));
  });

  it("a pilot place is still open on its last day, with the same link", { timeout: PY_TEST_TIMEOUT_MS }, async () => {
    const tier = await import("./guided-tier");
    const first = tokenFrom(run(["--name", "P", "--email", "pilot-last@example.com"]).out);
    await setLastDay(first, ymd(0));
    expect(tier.courseEndReason(await tier.resolveGuidedSubscriberByToken(first))).toBeNull();
    const again = run(["--name", "P", "--email", "pilot-last@example.com"]);
    expect(again.out).toContain("already has a Calm Gut place");
    expect(tokenFrom(again.out)).toBe(first);
  });

  it("once a pilot place's 8 weeks are over, it closes as a pilot and a new gift is a new place", { timeout: PY_TEST_TIMEOUT_MS }, async () => {
    const tier = await import("./guided-tier");
    const old = tokenFrom(run(["--name", "Q", "--email", "pilot-over@example.com"]).out);
    await setLastDay(old, ymd(-1));
    expect(tier.courseEndReason(await tier.resolveGuidedSubscriberByToken(old))).toBe("pilot");
    const r = run(["--name", "Q", "--email", "pilot-over@example.com"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("ended after");
    expect(tokenFrom(r.out.slice(r.out.indexOf("Link:")))).not.toBe(old);
  });

  it("on a place's last day it still gives the same link", { timeout: PY_TEST_TIMEOUT_MS }, async () => {
    const tier = await import("./guided-tier");
    const start = monthsAgo(tier.COURSE_ACCESS_MONTHS);
    if (tier.courseAccessLastDay(start) !== ymd(0)) return; // month-end edge: covered in course-access.test.tsx
    const first = tokenFrom(run(["--name", "L", "--email", "last@example.com"]).out);
    await setStart(first, start);
    expect(tier.courseEndReason(await tier.resolveGuidedSubscriberByToken(first))).toBeNull();
    const again = run(["--name", "L", "--email", "last@example.com"]);
    expect(again.out).toContain("already has a Calm Gut place");
    expect(tokenFrom(again.out)).toBe(first);
  });

  it("once a place's year is over, a new gift is a new place with a new link", { timeout: PY_TEST_TIMEOUT_MS }, async () => {
    const tier = await import("./guided-tier");
    const old = tokenFrom(run(["--name", "Y", "--email", "year@example.com"]).out);
    await setStart(old, monthsAgo(tier.COURSE_ACCESS_MONTHS, 1));
    // The app and the script agree: this place has ended.
    expect(tier.courseEndReason(await tier.resolveGuidedSubscriberByToken(old))).toBe("year");
    const r = run(["--name", "Y", "--email", "year@example.com"]);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(r.out).not.toContain("already has");
    expect(r.out).toContain("ended after");
    const fresh = tokenFrom(r.out.slice(r.out.indexOf("Link:")));
    expect(fresh).not.toBe(old);
    const sub = await tier.resolveGuidedSubscriberByToken(fresh);
    expect(sub?.start_date).toBe(ymd(0));
    expect(tier.courseEndReason(sub)).toBeNull();
    // The sign-in finds the new, open place.
    const { findCourseBuyerByEmail } = await import("./course-signin");
    expect((await findCourseBuyerByEmail("year@example.com"))?.app_token).toBe(fresh);
  });

  it("dry run writes nothing", { timeout: PY_TEST_TIMEOUT_MS }, async () => {
    const before = (await fs.readdir(path.join(staging, "guided"))).length;
    const r = run(["--name", "D", "--email", "d@example.com", "--dry-run"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("Dry run");
    expect((await fs.readdir(path.join(staging, "guided"))).length).toBe(before);
  });
});
