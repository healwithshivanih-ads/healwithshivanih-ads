/**
 * Plan-derived app reminders — PURE module (no node/server imports), so it can
 * run both in the Fly-rendered client app (for display) and in the Mac cron
 * (for firing). Deriving at both ends means a republished plan regenerates the
 * reminder set automatically — the stored file holds only the client's
 * overrides (on/off + a custom time), never the derived content.
 *
 * Capped at 3 reminders: morning supplements, evening supplements, weekly
 * check-in — whichever the plan actually warrants. Supplement timings are
 * bucketed AM/PM via `timingSlot()` — the ONE shared parser, so a push can no
 * longer fire at a time the app never showed. This module used to carry its own
 * copy of the keyword table, whose bare "am" matched " amla" and whose "1 pm"
 * matched inside "11 pm" — a 13:00 reminder for a 22:00 dose.
 */

import { timingSlot } from "@/lib/fmdb/client-app-format";
import { supplementCadence, type NotDaily } from "@/lib/fmdb/practice-kind";
import { remedySlots, REMEDY_SLOT_LABEL, type RemedySlot } from "@/lib/fmdb/remedy-slots";
import { isGrowingTreeEnabled } from "@/app/app/[token]/growing-tree-flag";
import { DIARY_REMINDERS, diaryPhase, parseDiaryConfig } from "@/lib/fmdb/food-diary";
import { BP_REMINDERS, bpPhase, parseBpTracking } from "@/lib/fmdb/bp-tracking";

export interface DerivedReminder {
  id: string;
  /** push body */
  label: string;
  /** 24h IST "HH:MM" */
  time: string;
  /** "every" = once every `everyDays` days, counted from `anchor` — a
   *  supplement taken on non-consecutive days (alternate, weekly, fortnightly,
   *  monthly). */
  cadence: "daily" | "weekly" | "every";
  /** 0=Sun … 6=Sat — weekly only */
  weekday?: number;
  /** weekly on several named days ("Mon/Wed/Fri"); wins over `weekday` */
  weekdays?: number[];
  /** every: the gap in days */
  everyDays?: number;
  /** every: a YYYY-MM-DD on the rhythm (the last dose, or one gap before the
   *  first) */
  anchor?: string;
  /** first and last-plus-one YYYY-MM-DD the reminder may fire (a supplement
   *  that starts in week 3 or runs for 8 weeks) */
  from?: string;
  until?: string;
  /** When false the reminder starts OFF (opt-in). Undefined = on by default. */
  defaultOn?: boolean;
  /** May fire before EARLIEST_TIME: only the morning blood pressure, which is
   *  taken before food and medicines (Shivani approved 7 am, 12 Dec 2026). */
  early?: boolean;
}

export interface ReminderOverride {
  on?: boolean;
  time?: string;
  time_custom?: boolean;
}
export type ReminderOverrides = Record<string, ReminderOverride>;

export interface EffectiveReminder extends DerivedReminder {
  on: boolean;
  /** client has pinned their own time — survives plan regeneration */
  timeCustom: boolean;
}

/** Gap in days for each non-daily cadence. A month is 30 days: "once a
 *  month" is a rhythm, not a calendar date. */
const EVERY_DAYS: Record<NotDaily, number> = { alternate: 2, weekly: 7, fortnightly: 14, monthly: 30 };

/** How many supplement-day reminders at most (one per non-daily supplement). */
export const SUPP_DAY_REMINDER_MAX = 3;

function addDaysYmd(ymd: string, n: number): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function daysBetween(a: string, b: string): number {
  return Math.round((new Date(`${b}T00:00:00Z`).getTime() - new Date(`${a}T00:00:00Z`).getTime()) / 86_400_000);
}

function firstYmd(...vals: unknown[]): string | null {
  for (const v of vals) {
    const s = asStr(v).slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  }
  return null;
}

/** Is this reminder due on the client's day `todayIso`? Daily ones always;
 *  weekly ones on their weekday(s); "every" ones when a whole number of gaps
 *  has passed since the anchor. The cron asks this before every push. */
export function reminderDueOn(
  r: Pick<DerivedReminder, "cadence" | "weekday" | "weekdays" | "everyDays" | "anchor" | "from" | "until">,
  todayIso: string,
): boolean {
  if (r.from && todayIso < r.from) return false;
  if (r.until && todayIso >= r.until) return false;
  if (r.cadence === "daily") return true;
  if (r.cadence === "weekly") {
    const wd = new Date(`${todayIso}T00:00:00Z`).getUTCDay();
    return (r.weekdays?.length ? r.weekdays : [r.weekday ?? 0]).includes(wd);
  }
  if (!r.anchor || !r.everyDays) return false;
  const gap = daysBetween(r.anchor, todayIso);
  return gap > 0 && gap % r.everyDays === 0;
}

/** Default IST clock time per slot index. */
const SLOT_TIME = ["06:30", "08:00", "10:30", "13:00", "15:30", "19:00", "21:30"];

/** No reminder is ever scheduled before this (coach rule 2026-06-16). */
export const EARLIEST_TIME = "07:30";

/** Clamp a zero-padded "HH:MM" up to the earliest-allowed time. */
function floorTime(t: string): string {
  return t < EARLIEST_TIME ? EARLIEST_TIME : t;
}

function asStr(v: unknown): string {
  return typeof v === "string" ? v : v == null ? "" : String(v);
}

/** Days between MSQ retakes — mirrors RETAKE_DAYS in ochre-msq.tsx. */
export const MSQ_RETAKE_DAYS = 21;
/** How many days the just-opened retake window nudges before going quiet. */
const MSQ_NUDGE_DAYS = 3;

/**
 * Build the derived (default-ON) reminder set from a published plan + client.
 * Reads plan.supplement_protocol[].timing and client.next_contact_date.
 *
 * `opts.lastMsqDate` (ISO date of the newest MSQ submission) turns on the
 * score-check reminder: the MSQ is the outcome measure of record, and until
 * now NOTHING told a client her 3-week retake window had opened — the single
 * biggest reason roster-wide completion sat at 0–2 ever per client
 * (2026-08-05 audit). The nudge fires only for the first 3 days of an open
 * window, then goes quiet; retaking closes the window and silences it
 * immediately. No baseline yet → no nudge (the card's CTA owns that ask).
 */
/** Default IST clock time for each remedy slot. Deliberately NOT the meal
 *  times above: a remedy sits beside a meal, so it fires a little after the
 *  moment starts rather than competing with it. */
const REMEDY_SLOT_TIME: Record<RemedySlot, string> = {
  on_waking: "07:30",
  mid_morning: "11:00",
  after_lunch: "14:00",
  mid_afternoon: "16:30",
  after_dinner: "20:45",
  bedtime: "21:45",
};

/** How many remedy reminders the app will offer at once. A notifications screen
 *  with a dozen switches is a screen nobody configures; the earliest few are
 *  the ones most easily forgotten. */
export const REMEDY_REMINDER_MAX = 4;

export function deriveReminders(
  plan: Record<string, unknown>,
  client: Record<string, unknown>,
  opts?: {
    lastMsqDate?: string | null;
    todayIso?: string;
    /**
     * The client's prescribed remedies WITH their catalogue timings.
     *
     * Passed in rather than read here: the plan stores bare slugs and this
     * module is pure (it runs in the Fly app for display AND in the cron that
     * fires the push). Both callers must supply the same list — an app that
     * shows a reminder the cron cannot fire is worse than no reminder, which is
     * the divergence this module already exists to prevent for supplements.
     */
    remedies?: { slug: string; name?: string; timing?: string }[];
    /**
     * Last day the client ticked each supplement in the app, keyed by the
     * app's item id (`s-<slug>`). A non-daily supplement's rhythm counts from
     * here, so a dose taken a day late moves the next one with it. Only the
     * anchor changes, never which reminders exist, so the app (which does not
     * pass it) and the cron (which does) offer the same set.
     */
    lastTaken?: Record<string, string>;
  },
): DerivedReminder[] {
  const protocol = Array.isArray(plan.supplement_protocol)
    ? (plan.supplement_protocol as Array<Record<string, unknown>>)
    : [];

  // Bucket supplement slots into AM (0–3) and PM (4–6); a reminder fires at the
  // earliest occupied slot in its bucket so it lands when the first dose is due.
  let amSlot: number | null = null;
  let pmSlot: number | null = null;
  // Supplements taken on non-consecutive days get their own reminder on the
  // days they are due (below). Until 8 Dec 2026 they had none: a fortnightly
  // D3 earned no push at all, and an every-other-day zinc rode the daily one.
  const suppDays: DerivedReminder[] = [];
  const planStart = firstYmd(plan.supplements_started_on, plan.meal_plan_started_on, plan.plan_period_start);
  for (const [i, s] of protocol.entries()) {
    // A weekly / fortnightly / monthly capsule never earns a DAILY push: cl-911
    // got an 08:00 "Morning supplements" every day for a fortnightly D3.
    const cad = /as.?needed|prn\b/i.test(asStr(s.timing)) ? null : supplementCadence(asStr(s.dose), asStr(s.timing));
    if (cad) {
      const begins = planStart ? addDaysYmd(planStart, ((Number(s.start_week) || 1) - 1) * 7) : null;
      if (!begins) continue; // no start date: no rhythm to count from, so no push rather than a wrong one
      const weeks = Number(s.duration_weeks) || 0;
      const key = asStr(s.supplement_slug) || String(i);
      const name = (asStr(s.display_name) || key).replace(/\s*\([^)]*\)\s*/g, " ").trim();
      const r: DerivedReminder = {
        id: `supp-day-${key}`,
        label: `${name} is due today`,
        time: floorTime(SLOT_TIME[timingSlot(asStr(s.timing)).slot]),
        cadence: "every",
        from: begins,
        ...(weeks ? { until: addDaysYmd(begins, weeks * 7) } : {}),
      };
      if (cad.days?.length) {
        r.cadence = "weekly";
        r.weekdays = cad.days;
        r.weekday = cad.days[0];
      } else {
        const every = EVERY_DAYS[cad.cadence];
        const last = opts?.lastTaken?.[`s-${key}`];
        r.everyDays = every;
        // Never ticked: the first dose is on the start day, so the rhythm sits
        // one gap before it.
        r.anchor = last && last >= begins ? last : addDaysYmd(begins, -every);
      }
      suppDays.push(r);
      continue;
    }
    const slot = timingSlot(asStr(s.timing)).slot;
    if (slot <= 3) amSlot = amSlot === null ? slot : Math.min(amSlot, slot);
    else pmSlot = pmSlot === null ? slot : Math.min(pmSlot, slot);
  }

  const out: DerivedReminder[] = [];
  if (amSlot !== null) {
    out.push({ id: "supp-am", label: "Morning supplements", time: floorTime(SLOT_TIME[amSlot]), cadence: "daily" });
  }
  if (pmSlot !== null) {
    out.push({ id: "supp-pm", label: "Evening supplements", time: floorTime(SLOT_TIME[pmSlot]), cadence: "daily" });
  }

  // Weekly check-in — weekday from the client's next contact date when set,
  // else Sunday. Always offered (the client can silence it).
  let weekday = 0;
  const nc = asStr(client.next_contact_date);
  if (nc) {
    const d = new Date(`${nc}T00:00:00Z`);
    if (!Number.isNaN(d.getTime())) weekday = d.getUTCDay();
  }
  // Maintenance checks in once a month, not weekly (app-surfaces.ts: the
  // maintenance app has a monthly check-in and no weekly one; Naz, 11 Dec
  // 2026, was still offered "Weekly check-in"). A month is a 30-day rhythm
  // from the plan's start, so the app and the cron agree on the day.
  const maintStart = plan.is_maintenance === true ? firstYmd(plan.plan_period_start) : null;
  if (maintStart) {
    out.push({
      id: "checkin", label: "Monthly check-in", time: "10:00", cadence: "every",
      everyDays: EVERY_DAYS.monthly, anchor: maintStart,
    });
  } else {
    out.push({ id: "checkin", label: "Weekly check-in", time: "10:00", cadence: "weekly", weekday });
  }

  // Growing-tree clients get a daily nudge to tend their tree. ON by default
  // since 2026-08-05: it shipped opt-in behind a settings screen nobody
  // opened, which made the one warm daily-return push effectively not exist.
  // The client can still silence it in Notifications, and it only ever
  // reaches phones that enabled push at all.
  const treeOn = isGrowingTreeEnabled(asStr(client.client_id));
  if (treeOn) {
    out.push({ id: "tree", label: "Your tree is waiting to grow today 🌱", time: "09:00", cadence: "daily" });
  }

  const capped = out.slice(0, treeOn ? 4 : 3);
  // A dose day is not a nudge: it rides above the standing cap, on by default,
  // and it fires only on the days the dose is due.
  capped.push(...suppDays.slice(0, SUPP_DAY_REMINDER_MAX));

  // ── Per-remedy reminders ────────────────────────────────────────────────
  // A remedy is the easiest thing on a plan to forget: it has no packet on the
  // counter like a supplement and no hunger cue like a meal, and until now
  // nothing reminded anyone about one. Each gets its own reminder at its own
  // time, from the SAME parser that places it in the app's day — so a push can
  // never fire at a time the screen does not show.
  //
  // OFF BY DEFAULT, and that is the important part. These are opt-in per
  // remedy: a client on six remedies who was opted IN would get six extra
  // pushes a day on top of supplements, and the reliable result of that is a
  // muted app — which costs them the two reminders that were working.
  //
  // Capped as a set, not just individually: past REMEDY_REMINDER_MAX the app
  // offers the earliest few rather than the whole list, because a notifications
  // screen with a dozen switches is a screen nobody configures.
  const remedyReminders: DerivedReminder[] = [];
  const seenRemedy = new Set<string>();
  for (const r of opts?.remedies ?? []) {
    const slug = asStr(r.slug);
    if (!slug || seenRemedy.has(slug)) continue;
    seenRemedy.add(slug);
    const slots = remedySlots(asStr(r.timing));
    if (!slots.length) continue;           // no placeable time → no reminder
    // One reminder at the FIRST time of day it is due. A remedy taken twice
    // does not need two pushes to be remembered.
    const slot = slots[0];
    remedyReminders.push({
      id: `remedy-${slug}-${slot}`,
      label: `${asStr(r.name) || slug} — ${REMEDY_SLOT_LABEL[slot].toLowerCase()}`,
      time: floorTime(REMEDY_SLOT_TIME[slot]),
      cadence: "daily",
      defaultOn: false,
    });
  }
  remedyReminders.sort((a, b) => a.time.localeCompare(b.time));
  capped.push(...remedyReminders.slice(0, REMEDY_REMINDER_MAX));

  // MSQ score-check nudge — transient (3 days per window), so it rides above
  // the standing-reminder cap rather than displacing a daily one.
  const lastMsq = opts?.lastMsqDate;
  if (lastMsq) {
    const today = opts?.todayIso ?? new Date().toISOString().slice(0, 10);
    const daysSince = Math.floor(
      (new Date(`${today}T00:00:00Z`).getTime() - new Date(`${lastMsq}T00:00:00Z`).getTime()) / 86_400_000,
    );
    if (daysSince >= MSQ_RETAKE_DAYS && daysSince < MSQ_RETAKE_DAYS + MSQ_NUDGE_DAYS) {
      capped.push({
        id: "msq",
        label: "Your 3-week score check is open — 5 minutes to see if your number dropped",
        time: "09:30",
        cadence: "daily",
      });
    }
  }

  // Food diary — only while the coach's diary is running, and OFF by default.
  // The coach starts a diary and tells the client herself; the system never
  // pushes about it unless the client switches these on in the diary card
  // (decision 2026-10-23: no auto-chasing). Transient like the MSQ nudge, so
  // it rides above the standing cap.
  const diary = parseDiaryConfig(client.food_diary);
  const diaryToday = opts?.todayIso ?? new Date().toISOString().slice(0, 10);
  if (diary && diaryPhase(diary, diaryToday) === "running") {
    for (const r of DIARY_REMINDERS) {
      capped.push({ id: r.id, label: r.label, time: r.time, cadence: "daily", defaultOn: false });
    }
  }

  // Blood pressure — only on the days the coach asked for, ON by default
  // (Shivani, 12 Dec 2026). Rides above the standing cap like a dose day.
  const bp = parseBpTracking(client.bp_tracking);
  if (bp && bpPhase(bp, diaryToday) === "running") {
    for (const r of BP_REMINDERS) {
      capped.push({ id: r.id, label: r.label, time: r.time, cadence: "daily", early: true });
    }
  }

  return capped;
}

/** Overlay the client's saved overrides (on/off + pinned time) onto a derived set. */
export function effectiveReminders(
  derived: DerivedReminder[],
  overrides: ReminderOverrides,
): EffectiveReminder[] {
  return derived.map((d) => {
    const o = overrides[d.id] ?? {};
    const on = typeof o.on === "boolean" ? o.on : d.defaultOn !== false;
    const timeCustom = !!(o.time_custom && o.time);
    // Floor applies to derived AND client-pinned times — never before 07:30,
    // except a reminder marked `early`.
    const want = timeCustom ? (o.time as string) : d.time;
    const time = d.early ? want : floorTime(want);
    return { ...d, on, timeCustom, time };
  });
}
