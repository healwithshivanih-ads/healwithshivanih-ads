/**
 * POST /api/cron/app-reminders — fire plan-derived, time-of-day push reminders.
 *
 * Fired every minute by scripts/cron-runner.js.
 *
 * For each client with a published plan: re-derive the reminder set from the
 * CURRENT plan (so a republished plan regenerates automatically), overlay the
 * client's saved on/off + pinned-time overrides, and for each enabled reminder
 * whose local-IST time has arrived today (and hasn't fired yet) send a web-push
 * via sendPushToClient. Idempotent per (client, reminder, day) via the Mac-only
 * _reminders_fired.yaml.
 *
 * Cheap: skips any client without an enabled push subscription before touching
 * the plan, and skips any reminder not due this minute.
 *
 * Catch-up: a reminder fires at its time OR up to CATCHUP_WINDOW_MIN late (so a
 * sleeping Mac that wakes mid-morning still nudges once), but never blasts a
 * long-past reminder. A reminder only lands if the client has push on; if
 * delivery is unavailable we DON'T mark it fired (so it can still arrive if they
 * enable push later within the window).
 *
 * Auth: x-cron-secret must match CRON_SECRET — same pattern as all /api/cron/*.
 */
import { BP_REMINDERS, bpFor } from "@/lib/fmdb/bp-tracking";
import { loadBp } from "@/lib/fmdb/bp-store";
import { NextRequest, NextResponse } from "next/server";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import yaml from "js-yaml";
import { getPlansRoot } from "@/lib/fmdb/paths";
import { gateForClient } from "@/lib/fmdb/contact-gate-server";
import { deriveReminders, effectiveReminders, reminderDueOn } from "@/lib/fmdb/reminders-derive";
import { lastTakenBySupplement } from "@/lib/fmdb/daily-ticks";
import { remediesForReminders } from "@/lib/fmdb/remedy-reminder-source";
import { readOverrides, readFired, writeFired } from "@/lib/fmdb/reminders-server";
import { sendPushToClient, pushStatus } from "@/lib/fmdb/push-server";
import { loadClientAppData } from "@/lib/fmdb/client-app";
import { clientDir } from "@/lib/fmdb/client-thread";
import { leftWords, lowRows } from "@/lib/fmdb/supply-rows";
import { courseAccessEnded, listGuidedSubscribers } from "@/lib/fmdb/guided-tier";
import { getCourse } from "@/lib/fmdb/courses";
import { readCourseRecord, readCourseFired, writeCourseFired } from "@/lib/fmdb/course-store";
import { coursePushStatus, sendCoursePush } from "@/lib/fmdb/course-push";
import { dueCourseReminders } from "@/lib/fmdb/course-reminders";

export const dynamic = "force-dynamic";

const IST_TZ = "Asia/Kolkata";
const CATCHUP_WINDOW_MIN = 180;
/** The running-low push goes at 10:00 the client's time (catch-up as above). */
const SUPPLY_PUSH_MIN = 10 * 60;

type Dict = Record<string, unknown>;

/** client.yaml#timezone when it's a valid IANA name, else IST. Reminder times
 *  are wall-clock ("08:00 breakfast") — a US client gets them at HER 08:00,
 *  not at India's. */
function clientTz(client: Dict): string {
  const tz = typeof client.timezone === "string" ? client.timezone.trim() : "";
  if (!tz) return IST_TZ;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return tz;
  } catch {
    return IST_TZ;
  }
}

function todayInTz(tz: string): string {
  return new Date().toLocaleDateString("sv-SE", { timeZone: tz });
}

/** Newest MSQ submission date, from app-msq session filenames
 *  ("YYYY-MM-DD-NNN-app-msq.yaml"). Filename scan only — this runs every
 *  minute across the roster, and parsing every session YAML to catch the
 *  rare coach-entered MSQ isn't worth the I/O; a coach entry just means the
 *  nudge stays quiet, never that it fires wrongly early. */
async function lastMsqDate(clientId: string): Promise<string | null> {
  try {
    const names = await fs.readdir(path.join(getPlansRoot(), "clients", clientId, "sessions"));
    let latest: string | null = null;
    for (const n of names) {
      const m = /^(\d{4}-\d{2}-\d{2})-\d+-app-msq\.yaml$/.exec(n);
      if (m && (!latest || m[1] > latest)) latest = m[1];
    }
    return latest;
  } catch {
    return null;
  }
}

function nowInTz(tz: string): { minutes: number; weekday: number } {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: tz,
    hour: "2-digit",
    minute: "2-digit",
    weekday: "short",
    hour12: false,
  }).formatToParts(new Date());
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const hour = parseInt(get("hour"), 10) % 24;
  const minute = parseInt(get("minute"), 10);
  const wk: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return { minutes: hour * 60 + minute, weekday: wk[get("weekday")] ?? -1 };
}

function parseHHMM(t: string): number | null {
  const m = t.match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = parseInt(m[1], 10);
  const min = parseInt(m[2], 10);
  if (h > 23 || min > 59) return null;
  return h * 60 + min;
}

/** Authoritative published plan for a client (the Mac holds the source of truth). */
async function publishedPlanForClient(clientId: string): Promise<Dict | null> {
  const dir = path.join(getPlansRoot(), "published");
  let files: string[];
  try {
    files = await fs.readdir(dir);
  } catch {
    return null;
  }
  for (const f of files) {
    if (!f.endsWith(".yaml")) continue;
    try {
      const d = yaml.load(await fs.readFile(path.join(dir, f), "utf-8")) as Dict | null;
      if (d && d.client_id === clientId) return d;
    } catch {
      /* skip malformed */
    }
  }
  return null;
}

/** Cheap gate: has this client ever tapped on the order sheet? */
function hasSupplyLog(clientId: string): boolean {
  const dir = clientDir(clientId);
  if (!dir) return false;
  try {
    return fsSync.readdirSync(dir).some((n) => /^_supply\.[a-z0-9]+\.jsonl$/.test(n));
  } catch {
    return false;
  }
}

async function readClientYaml(clientId: string): Promise<Dict> {
  try {
    const raw = await fs.readFile(
      path.join(getPlansRoot(), "clients", clientId, "client.yaml"),
      "utf-8",
    );
    return (yaml.load(raw) as Dict) ?? {};
  } catch {
    return {};
  }
}

export async function POST(req: NextRequest) {
  const secret = req.headers.get("x-cron-secret") || "";
  const expected = process.env.CRON_SECRET || "";
  if (!expected || secret !== expected) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }

  const today = todayInTz(IST_TZ); // response metadata only; per-client math below

  const clientsDir = path.join(getPlansRoot(), "clients");
  let clientIds: string[] = [];
  try {
    const entries = await fs.readdir(clientsDir, { withFileTypes: true });
    clientIds = entries.filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return NextResponse.json({ ok: true, today, sent: 0, detail: { note: "no clients dir" } });
  }

  const sent: Array<{ clientId: string; id: string }> = [];
  const skipped: Array<{ clientId: string; id: string; reason: string }> = [];

  for (const clientId of clientIds) {
    // Gate on push before any plan I/O — no subscription means nothing to fire.
    if (!(await pushStatus(clientId)).enabled) continue;

    const plan = await publishedPlanForClient(clientId);
    if (!plan) continue;
    const client = await readClientYaml(clientId);
    // The plan above is still on disk for a lapsed client — the renewal
    // sweep never unpublishes it — so a daily "take your supplements" push
    // kept firing a month after the programme ended (cl-004, 2026-09-13).
    // The send door (contact-gate.ts) decides: "plan" reaches active /
    // ending / maintenance / onboarding only. Asked once here, before any
    // reminder I/O; sendPushToClient asks again per push.
    const gate = await gateForClient(clientId, "plan");
    if (!gate.ok) {
      skipped.push({ clientId, id: "*", reason: gate.reason });
      continue;
    }
    // Reminder times fire on the CLIENT's wall clock (client.yaml#timezone,
    // IST default) — and the idempotence day-stamp uses her day, not IST's.
    const tz = clientTz(client);
    const clientToday = todayInTz(tz);
    const { minutes: nowMin } = nowInTz(tz);

    const { token, overrides } = await readOverrides(clientId);
    const reminders = effectiveReminders(
      deriveReminders(plan, client, {
        lastMsqDate: await lastMsqDate(clientId),
        todayIso: clientToday,
        // Same source the app uses — see remedy-reminder-source.ts.
        remedies: await remediesForReminders(plan),
        // A non-daily supplement's rhythm counts from the last day she ticked it.
        lastTaken: await lastTakenBySupplement(clientId),
      }),
      overrides,
    );
    const fired = await readFired(clientId);
    let dirty = false;
    const url = token ? `/app/${token}` : "/";

    for (const r of reminders) {
      if (!r.on) continue;
      if (!reminderDueOn(r, clientToday)) continue;

      const remMin = parseHHMM(r.time);
      if (remMin === null) continue;
      const lateBy = nowMin - remMin;
      if (lateBy < 0 || lateBy > CATCHUP_WINDOW_MIN) continue;
      if (fired[r.id] === clientToday) continue;
      // Already taken that reading: nothing to remind about.
      const bp = BP_REMINDERS.find((x) => x.id === r.id);
      if (bp && bpFor(loadBp(clientId), clientToday, bp.slot)) continue;

      const ok = await sendPushToClient(clientId, {
        title: "The Ochre Tree 🌿",
        body: r.label,
        url,
        tag: `reminder:${r.id}`,
      }, { purpose: "plan" });
      if (ok) {
        fired[r.id] = clientToday;
        dirty = true;
        sent.push({ clientId, id: r.id });
      } else {
        skipped.push({ clientId, id: r.id, reason: "push_unavailable" });
      }
    }

    // Running low (src/lib/fmdb/supply.ts): once a day, only for a client who
    // has tapped "It's arrived" at least once, one push per pack — keyed on
    // the run-out day, so a new pack can remind again. The client's own
    // reminder about the client's own supply; never a coach message.
    const supplyLate = nowMin - SUPPLY_PUSH_MIN;
    if (
      token &&
      supplyLate >= 0 &&
      supplyLate <= CATCHUP_WINDOW_MIN &&
      fired["supply-check"] !== clientToday &&
      hasSupplyLog(clientId)
    ) {
      try {
        const data = await loadClientAppData(token);
        let allSent = true;
        for (const { row, st } of data ? lowRows(data, clientToday) : []) {
          const key = `supply:${row.id}:${st.runsOutOn}`;
          if (fired[key]) continue;
          const ok = await sendPushToClient(
            clientId,
            { title: "The Ochre Tree 🌿", body: `${row.name}: ${leftWords(st)}. Order now so it arrives in time.`, url, tag: `supply:${row.id}` },
            { purpose: "plan" },
          );
          if (ok) {
            fired[key] = clientToday;
            sent.push({ clientId, id: key });
          } else {
            allSent = false;
            skipped.push({ clientId, id: key, reason: "push_unavailable" });
          }
        }
        if (allSent) fired["supply-check"] = clientToday;
        dirty = true;
      } catch (e) {
        skipped.push({ clientId, id: "supply", reason: (e as Error)?.message ?? "supply check failed" });
      }
    }

    if (dirty) {
      await writeFired(clientId, fired).catch((e) =>
        console.error(`[app-reminders] ${clientId}: failed to persist fired:`, e?.message),
      );
    }
  }

  // Course listeners (Calm Gut — guided/<id>, not clients/). Only the
  // reminders they chose in the app: a daily one at their time and "a new
  // session is open". Push must be on; refunded / upgraded records are out.
  for (const sub of await listGuidedSubscribers()) {
    if (sub.status !== "active" || sub.courses.length === 0) continue;
    // The year is over: no more reminders, and nothing tells them so.
    if (courseAccessEnded(sub)) continue;
    if (!(await coursePushStatus(sub.subscriber_id)).enabled) continue;
    const tz = clientTz({ timezone: sub.timezone });
    const subToday = todayInTz(tz);
    const { minutes: nowMin } = nowInTz(tz);
    const fired = await readCourseFired(sub.subscriber_id);
    let dirty = false;
    for (const slug of sub.courses) {
      const course = getCourse(slug);
      if (!course) continue;
      const record = await readCourseRecord(sub.subscriber_id, slug);
      for (const r of dueCourseReminders({ course, startYmd: sub.start_date, record, fired, todayYmd: subToday, nowMin })) {
        const ok = await sendCoursePush(sub.subscriber_id, {
          title: r.title,
          body: r.body,
          url: `/app/${sub.app_token}`,
          tag: r.key,
        });
        if (ok) {
          fired[r.key] = subToday;
          dirty = true;
          sent.push({ clientId: sub.subscriber_id, id: r.key });
        } else {
          skipped.push({ clientId: sub.subscriber_id, id: r.key, reason: "push_unavailable" });
        }
      }
    }
    if (dirty) {
      await writeCourseFired(sub.subscriber_id, fired).catch((e) =>
        console.error(`[app-reminders] ${sub.subscriber_id}: failed to persist course fired:`, e?.message),
      );
    }
  }

  return NextResponse.json({
    ok: true,
    today,
    sent: sent.length,
    skipped: skipped.length,
    detail: { sent, skipped },
  });
}
