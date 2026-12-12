/**
 * Tests for the plan-derived push reminders.
 *
 * This module had no coverage at all, which is why it could drift: it carried a
 * private copy of the timing keyword table whose bare "am" matched " amla" and
 * whose "1 pm" matched inside "11 pm", so a 22:00 dose earned a 13:00 push.
 * Reminders are the one surface a client can't sanity-check against the app —
 * the notification just arrives — so the agreement asserted at the bottom
 * (reminder bucket vs the slot the app renders) is the point of this file.
 */
import { describe, it, expect } from "vitest";
import { deriveReminders, effectiveReminders, reminderDueOn, EARLIEST_TIME, REMEDY_REMINDER_MAX } from "./reminders-derive";
import { timingSlot } from "./client-app-format";

const plan = (...timings: string[]) => ({
  supplement_protocol: timings.map((timing) => ({ supplement_slug: "x", timing })),
});
const CLIENT = { client_id: "test-client" };

/** The supplement reminders only, in id order — the tree/check-in rows are
 *  scheduling policy, not timing parsing, and would just add noise here. */
function suppTimes(...timings: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const r of deriveReminders(plan(...timings), CLIENT)) {
    if (r.id === "supp-am" || r.id === "supp-pm") out[r.id] = r.time;
  }
  return out;
}

describe("deriveReminders — supplement buckets", () => {
  it("splits the protocol into a morning and an evening reminder", () => {
    expect(suppTimes("with breakfast", "with dinner")).toEqual({
      "supp-am": "08:00",
      "supp-pm": "19:00",
    });
  });

  it("fires each bucket at its EARLIEST occupied slot", () => {
    // Two morning doses → the reminder lands on the first, not the last.
    expect(suppTimes("mid-morning", "with breakfast")["supp-am"]).toBe("08:00");
    expect(suppTimes("before bed", "with dinner")["supp-pm"]).toBe("19:00");
  });

  it("a fortnightly or weekly capsule earns no daily push (cl-911: D3 once a fortnight)", () => {
    const p = {
      supplement_protocol: [
        { supplement_slug: "vitamin-d3", dose: "1 capsule (60,000 IU)", timing: "Once a fortnight, with a meal" },
        { supplement_slug: "magnesium", dose: "2 tsp", timing: "At bedtime" },
      ],
    };
    const ids = deriveReminders(p, CLIENT).map((r) => r.id);
    expect(ids).not.toContain("supp-am");
    expect(ids).toContain("supp-pm");
    // every other day rides its own dose-day reminder, not the daily one
    const alt = { supplement_slug: "zinc", dose: "1 capsule every other day", timing: "With breakfast" };
    expect(deriveReminders({ supplement_protocol: [alt] }, CLIENT).map((r) => r.id)).not.toContain("supp-am");
  });

  it("omits a bucket the plan does not use", () => {
    expect(suppTimes("with breakfast")).toEqual({ "supp-am": "08:00" });
    expect(suppTimes("at bedtime")).toEqual({ "supp-pm": "21:30" });
    expect(suppTimes()).toEqual({});
  });

  it("never schedules before the coach's earliest-allowed time", () => {
    // Slot 0 is 06:30 in the table and must be floored to 07:30.
    expect(suppTimes("on waking, empty stomach")["supp-am"]).toBe(EARLIEST_TIME);
  });

  it("is not fooled by a time word inside another word", () => {
    // The private keyword table matched by substring: " amla" contains " am"
    // (→ an 08:00 push for a dose with no stated time) and "11 pm" contains
    // "1 pm" (→ a 13:00 push for a 22:00 dose).
    expect(suppTimes("5 g amla powder in warm water")["supp-am"]).toBe("08:00"); // default, not a claim
    expect(suppTimes("11 pm")).toEqual({ "supp-pm": "21:30" });
    expect(suppTimes("Afternoon")).toEqual({ "supp-pm": "15:30" });
  });

  it("slots on the primary clause, not a separation caveat", () => {
    // The caveat names the dose this one must stay AWAY from. If its time words
    // win, the client is pushed to take iron beside the levothyroxine.
    expect(suppTimes("Early afternoon — at least 4 hours after your morning Thyronorm")).toEqual({
      "supp-pm": "15:30",
    });
  });

  it("pushes for the EARLIER dose of a twice-daily supplement", () => {
    expect(suppTimes("with dinner and before bed")["supp-pm"]).toBe("19:00");
    expect(suppTimes("morning and before bed")["supp-am"]).toBe("08:00");
  });
});

describe("effectiveReminders", () => {
  it("honours a client's pinned time, still floored to the earliest allowed", () => {
    const derived = deriveReminders(plan("with breakfast"), CLIENT);
    const am = effectiveReminders(derived, { "supp-am": { time: "06:00", time_custom: true } }).find(
      (r) => r.id === "supp-am",
    );
    expect(am).toMatchObject({ time: EARLIEST_TIME, timeCustom: true, on: true });
  });

  it("lets the client switch a reminder off", () => {
    const derived = deriveReminders(plan("with breakfast"), CLIENT);
    const am = effectiveReminders(derived, { "supp-am": { on: false } }).find((r) => r.id === "supp-am");
    expect(am?.on).toBe(false);
  });
});

describe("a reminder never fires at a time the app does not show", () => {
  // The whole reason the timing parser was consolidated. Both surfaces now read
  // timingSlot(), so the bucket a push belongs to is derivable from the slot the
  // client sees on their card — assert they cannot disagree.
  it("buckets AM/PM exactly as the app's rendered slot does", () => {
    for (const t of [
      "on waking, empty stomach",
      "with breakfast",
      "mid-morning",
      "with lunch",
      "Afternoon",
      "with dinner",
      "before bed",
      "11 pm",
      "Evening, with dinner or at bedtime",
      "Early afternoon — at least 4 hours after your morning Thyronorm",
    ]) {
      const { slot } = timingSlot(t);
      const ids = deriveReminders(plan(t), CLIENT).map((r) => r.id);
      expect(ids, t).toContain(slot <= 3 ? "supp-am" : "supp-pm");
      expect(ids, t).not.toContain(slot <= 3 ? "supp-pm" : "supp-am");
    }
  });
});

describe("deriveReminders — MSQ score-check nudge", () => {
  const msq = (lastMsqDate: string | null, todayIso: string) =>
    deriveReminders(plan("with breakfast"), CLIENT, { lastMsqDate, todayIso }).find((r) => r.id === "msq");

  it("stays quiet while the retake window is closed", () => {
    expect(msq("2026-08-01", "2026-08-10")).toBeUndefined(); // day 9
    expect(msq("2026-08-01", "2026-08-21")).toBeUndefined(); // day 20
  });

  it("fires for the first 3 days of an open window, then goes quiet", () => {
    expect(msq("2026-08-01", "2026-08-22")).toBeDefined(); // day 21 — opens
    expect(msq("2026-08-01", "2026-08-24")).toBeDefined(); // day 23 — last nudge
    expect(msq("2026-08-01", "2026-08-25")).toBeUndefined(); // day 24 — silent
  });

  it("never fires without a baseline — the card's CTA owns that ask", () => {
    expect(msq(null, "2026-08-22")).toBeUndefined();
  });

  it("rides above the standing-reminder cap instead of displacing one", () => {
    const all = deriveReminders(plan("with breakfast", "with dinner"), CLIENT, {
      lastMsqDate: "2026-08-01",
      todayIso: "2026-08-22",
    });
    const ids = all.map((r) => r.id);
    expect(ids).toContain("supp-am");
    expect(ids).toContain("supp-pm");
    expect(ids).toContain("checkin");
    expect(ids).toContain("msq");
  });
});

/* ── Per-remedy reminders ────────────────────────────────────────────────────
   A remedy is the easiest thing on a plan to forget — no packet on the counter,
   no hunger cue — and nothing reminded anyone about one until now. */
describe("deriveReminders — remedies", () => {
  const R = (slug: string, name: string, timing: string) => ({ slug, name, timing });

  it("offers one reminder per remedy, at its own time", () => {
    const out = deriveReminders(plan("with breakfast"), CLIENT, {
      remedies: [R("soaked-methi-water", "Methi water", "First thing in the morning, on an empty stomach")],
    });
    const r = out.find((x) => x.id.startsWith("remedy-"));
    expect(r?.label).toContain("Methi water");
    expect(r?.time).toBe("07:30");
  });

  it("is OFF by default — six remedies must not become six new pushes", () => {
    // A client opted IN to everything gets a muted app, which costs them the
    // reminders that were working.
    const out = deriveReminders(plan("with breakfast"), CLIENT, {
      remedies: [R("golden-milk", "Golden Milk", "Bedtime is traditional")],
    });
    expect(out.find((x) => x.id.startsWith("remedy-"))?.defaultOn).toBe(false);
  });

  it("fires ONCE for a remedy taken more than once a day", () => {
    const out = deriveReminders(plan("with breakfast"), CLIENT, {
      remedies: [R("ccf", "CCF Tea", "Best between meals (mid-morning, mid-afternoon, evening)")],
    });
    expect(out.filter((x) => x.id.startsWith("remedy-"))).toHaveLength(1);
  });

  it("skips a remedy whose timing names no time", () => {
    const out = deriveReminders(plan("with breakfast"), CLIENT, {
      remedies: [R("x", "As-needed thing", "As needed")],
    });
    expect(out.filter((x) => x.id.startsWith("remedy-"))).toHaveLength(0);
  });

  it("caps how many it offers at once", () => {
    const many = Array.from({ length: 9 }, (_, i) =>
      R(`r${i}`, `Remedy ${i}`, "Bedtime"),
    );
    const out = deriveReminders(plan("with breakfast"), CLIENT, { remedies: many });
    expect(out.filter((x) => x.id.startsWith("remedy-")).length).toBeLessThanOrEqual(
      REMEDY_REMINDER_MAX,
    );
  });

  it("never schedules before the earliest allowed time", () => {
    const out = deriveReminders(plan("with breakfast"), CLIENT, {
      remedies: [R("m", "Methi water", "on an empty stomach on waking")],
    });
    for (const r of out) expect(r.time >= EARLIEST_TIME).toBe(true);
  });
});


describe("deriveReminders — supplements taken on non-consecutive days", () => {
  // Coach, 8 Dec 2026: "build for all clients … when clients have to take a
  // supplement on non consecutive days this should work". cl-911: D3 once a
  // fortnight, zinc every other day; the plan starts Monday 14 Dec 2026.
  const PLAN = {
    supplements_started_on: "2026-12-14",
    supplement_protocol: [
      { supplement_slug: "vitamin-d3", display_name: "D-Rise 60K", dose: "1 capsule (60,000 IU)", timing: "Once a fortnight, with breakfast" },
      { supplement_slug: "zinc", display_name: "FM Nutrition Opti-Zinc (zinc picolinate)", dose: "1 capsule (50 mg zinc) every other day", timing: "With dinner" },
      { supplement_slug: "magnesium", dose: "2 tsp", timing: "At bedtime" },
      { supplement_slug: "b12", dose: "1 tablet", timing: "Three times a week, Mon/Wed/Fri with breakfast" },
    ],
  };
  const byId = (lastTaken?: Record<string, string>) =>
    Object.fromEntries(deriveReminders(PLAN, CLIENT, { lastTaken }).map((r) => [r.id, r]));
  const dueDays = (id: string, lastTaken?: Record<string, string>, from = "2026-12-12", n = 32) => {
    const r = byId(lastTaken)[id];
    const out: string[] = [];
    for (let i = 0; i < n; i++) {
      const d = new Date(`${from}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() + i);
      const ymd = d.toISOString().slice(0, 10);
      if (reminderDueOn(r, ymd)) out.push(ymd);
    }
    return out;
  };

  it("gives each one its own reminder at its own time, named for the product", () => {
    const r = byId();
    expect(r["supp-day-vitamin-d3"]).toMatchObject({ label: "D-Rise 60K is due today", time: "08:00", cadence: "every", everyDays: 14 });
    expect(r["supp-day-zinc"]).toMatchObject({ label: "FM Nutrition Opti-Zinc is due today", time: "19:00", everyDays: 2 });
    expect(r["supp-day-b12"]).toMatchObject({ cadence: "weekly", weekdays: [1, 3, 5] });
    // the daily ones still get the daily bucket
    expect(r["supp-pm"]).toBeDefined();
  });

  it("fortnightly: the start day, then every 14 days, never before the plan starts", () => {
    expect(dueDays("supp-day-vitamin-d3")).toEqual(["2026-12-14", "2026-12-28", "2027-01-11"]);
  });

  it("every other day: from the start day", () => {
    expect(dueDays("supp-day-zinc", undefined, "2026-12-14", 7)).toEqual(["2026-12-14", "2026-12-16", "2026-12-18", "2026-12-20"]);
  });

  it("counts from the last day she ticked it, so a late dose moves the next one", () => {
    // took the D3 a day late, on the 15th → next on the 29th
    expect(dueDays("supp-day-vitamin-d3", { "s-vitamin-d3": "2026-12-15" })).toEqual(["2026-12-29", "2027-01-12"]);
    // a missed day is not chased: the rhythm carries on from the last tick
    expect(dueDays("supp-day-zinc", { "s-zinc": "2026-12-16" }, "2026-12-16", 6)).toEqual(["2026-12-18", "2026-12-20"]);
  });

  it("named days fire on those weekdays only", () => {
    expect(dueDays("supp-day-b12", undefined, "2026-12-14", 7)).toEqual(["2026-12-14", "2026-12-16", "2026-12-18"]);
  });

  it("respects a later start week and a course length", () => {
    const p = {
      supplements_started_on: "2026-12-14",
      supplement_protocol: [{ supplement_slug: "d3", dose: "60,000 IU once a week", timing: "With lunch", start_week: 3, duration_weeks: 2 }],
    };
    const r = deriveReminders(p, CLIENT).find((x) => x.id === "supp-day-d3")!;
    const days = ["2026-12-21", "2026-12-28", "2027-01-04", "2027-01-11", "2027-01-18"].filter((d) => reminderDueOn(r, d));
    expect(days).toEqual(["2026-12-28", "2027-01-04"]);
  });

  it("no start date on the plan: no dose-day push rather than a wrong one", () => {
    const p = { supplement_protocol: [{ supplement_slug: "d3", dose: "1 capsule", timing: "Once a fortnight" }] };
    expect(deriveReminders(p, CLIENT).some((r) => r.id.startsWith("supp-day-"))).toBe(false);
  });

  it("the same set whether or not the tick history is passed (app vs cron)", () => {
    expect(Object.keys(byId()).sort()).toEqual(Object.keys(byId({ "s-zinc": "2026-12-20" })).sort());
  });

  it("daily and weekly reminders behave as before", () => {
    expect(reminderDueOn({ cadence: "daily" }, "2026-12-15")).toBe(true);
    expect(reminderDueOn({ cadence: "weekly", weekday: 0 }, "2026-12-20")).toBe(true);
    expect(reminderDueOn({ cadence: "weekly", weekday: 0 }, "2026-12-21")).toBe(false);
  });
});

describe("the check-in reminder follows the stage", () => {
  it("a programme plan checks in weekly", () => {
    const r = deriveReminders({ plan_period_start: "2026-10-20" }, CLIENT).find((x) => x.id === "checkin");
    expect(r).toMatchObject({ label: "Weekly check-in", cadence: "weekly" });
  });
  it("a maintenance plan checks in monthly, counted from its start (Naz, 11 Dec 2026)", () => {
    const r = deriveReminders({ is_maintenance: true, plan_period_start: "2026-10-20" }, CLIENT).find((x) => x.id === "checkin")!;
    expect(r).toMatchObject({ label: "Monthly check-in", cadence: "every", everyDays: 30, anchor: "2026-10-20" });
    expect(reminderDueOn(r, "2026-11-19")).toBe(true);
    expect(reminderDueOn(r, "2026-11-20")).toBe(false);
  });
});
