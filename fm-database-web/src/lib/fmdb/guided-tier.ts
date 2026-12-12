/**
 * Guided tier — self-serve subscribers running a standard protocol.
 *
 * A guided subscriber is NOT a client. They bought the ₹6,999/yr (web) or
 * ₹7,999/yr (Play) self-guided programme: no coach-authored plan, no labs, no
 * WhatsApp access. Records live in their own bucket so the existing
 * clients/prospects scans never see them:
 *
 *     <plansRoot>/guided/<subscriberId>/subscriber.yaml
 *
 * On Fly that path sits on the Mutagen-synced volume, so a record written by
 * the enrolment endpoint at purchase time appears on the coach's Macs without
 * any manual step (same mechanism as intake submissions).
 *
 * Additive by construction — mirrors the discovery-tier discipline: no
 * existing resolver, scan or client file is touched. Package and discovery
 * clients are byte-for-byte unaffected.
 */

import { promises as fs } from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import yaml from "js-yaml";
import { getPlansRoot } from "./paths";
import { withFsRetry } from "./fs-retry";
import { dumpYaml } from "./yaml-dump";

/** What was bought. "guided" = the self-guided protocol tier (₹6,999/yr).
 *  "course" = a one-time audio course (Calm Gut) with no protocol. */
export type GuidedProduct = "guided" | "course";

export interface GuidedSubscriber {
  subscriber_id: string;
  /** Absent on records written before courses existed → "guided". */
  product: GuidedProduct;
  /** Audio courses this subscriber owns ("calm-gut"). A course buyer has one;
   *  a guided subscriber has none unless one is added later. */
  courses: string[];
  display_name: string;
  email: string;
  phone: string;
  app_token: string;
  /** Slug in guided-protocols.ts ("gut-reset" …). Empty for a course buyer. */
  protocol_slug: string;
  /** Dietary identity, captured at join. Used ONLY to render authored
   *  alternates + an acknowledgement chip — never to compute a personalised
   *  plan (adaptation is the assessment/package boundary). Allergies are
   *  deliberately NOT stored server-side (DPDP sensitive tier); the app
   *  renders a universal allergy-override line instead. */
  dietary_preference: "" | "vegetarian" | "vegetarian_egg" | "jain" | "non_vegetarian";
  /** Additional protocols bought later (₹2,499/₹2,999 each). */
  extra_protocols: string[];
  /** YYYY-MM-DD — the Monday week 1 begins (guided), or the payment day
   *  (course: week 1 opens the day they pay). */
  start_date: string;
  /** Razorpay/Play payment id — the enrolment idempotency key. */
  payment_id: string;
  amount_paisa: number;
  source: "web" | "play";
  /** Set only for a free place Shivani gave by hand (the Calm Gut beta):
   *  then payment_id holds the gift key ("gift-<uuid>") and amount is 0.
   *  Absent = paid. */
  reason?: "gift";
  /** YYYY-MM-DD, last open day inclusive, when this place is shorter than the
   *  year: a pilot place (her call, 12 Dec 2026: "they get it free only for
   *  8 weeks"). Absent = the full COURSE_ACCESS_MONTHS year. Written only on
   *  NEW gifts, so earlier gifts (her practice place, Google's reviewer
   *  place) keep their year. */
  access_last_day?: string;
  /** A refund the buyer asked for in the app that could not be completed
   *  automatically (it is done by hand within 2 working days). */
  refund_requested_at?: string;
  status: "active" | "refunded" | "upgraded";
  /** ISO time access ended for a refund (markGuidedRefunded). */
  refunded_at?: string;
  /** Set when status === "upgraded": the client id whose app_token this became. */
  upgraded_to?: string;
  timezone: string;
  purchased_at: string;
  created_at: string;
  updated_at: string;
  version: number;
}

export function guidedRoot(): string {
  return path.join(getPlansRoot(), "guided");
}

function subscriberFile(id: string): string {
  return path.join(guidedRoot(), id, "subscriber.yaml");
}

/** gd- + 10 hex — short, unambiguous, never collides with cl-* client ids. */
export function newSubscriberId(): string {
  return `gd-${crypto.randomBytes(5).toString("hex")}`;
}

/** 32-hex app token — same length class as client app_tokens (≥16 enforced
 *  by loadClientAppData). */
export function newGuidedToken(): string {
  return crypto.randomBytes(16).toString("hex");
}

/** Week 1 starts the next Monday — or today, when purchase lands on a Monday.
 *  Computed in the subscriber's timezone so a Sunday-night purchase in India
 *  doesn't start a week late. */
export function nextMondayYmd(now: Date, tz: string): string {
  // Day-of-week + date in the target tz.
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
  });
  const parts = fmt.formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const dowName = get("weekday"); // "Mon".."Sun"
  const DOW = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const dow = Math.max(0, DOW.indexOf(dowName));
  const daysAhead = dow === 0 ? 0 : 7 - dow;
  const base = new Date(now.getTime() + daysAhead * 86_400_000);
  const p2 = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(base);
  return p2; // en-CA gives YYYY-MM-DD
}

/** Today's date (YYYY-MM-DD) in a timezone. */
export function ymdInTz(now: Date, tz: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

/** A course starts the day it is paid for. The funnel sends that date
 *  (`started_on`, IST); trust it only when it is a real date within a few
 *  days of now — a replayed or malformed value falls back to today. */
export function courseStartYmd(startedOn: string | undefined, now: Date, tz: string): string {
  const today = ymdInTz(now, tz);
  if (!startedOn || !/^\d{4}-\d{2}-\d{2}$/.test(startedOn)) return today;
  const t = Date.parse(`${startedOn}T00:00:00Z`);
  const n = Date.parse(`${today}T00:00:00Z`);
  if (!Number.isFinite(t) || Math.abs(t - n) > 3 * 86_400_000) return today;
  return startedOn;
}

// ── a course place lasts a year ─────────────────────────────────────────────

/** How long a course place (bought OR gifted) stays open, in months from
 *  start_date. Decided 11 Dec 2026: "yours for a year". The ONE place this
 *  length lives; a programme client given the course inside their programme
 *  (client-courses.ts) is not a GuidedSubscriber and never reaches this. */
export const COURSE_ACCESS_MONTHS = 12;
/** A pilot place (a gift given from 12 Dec 2026) is free for this many weeks:
 *  long enough for all eight sessions, plus a week with the last one. */
export const PILOT_ACCESS_WEEKS = 8;
/** The year is counted in India time, whatever the phone's timezone. */
export const COURSE_ACCESS_TZ = "Asia/Kolkata";

/** The last day a course place is open, inclusive: the same day of the month,
 *  COURSE_ACCESS_MONTHS later (11 Dec 2026 → 11 Dec 2027; 29 Feb 2028 →
 *  28 Feb 2029). Null for a missing or malformed start. */
export function courseAccessLastDay(startYmd: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(startYmd || "");
  if (!m || !Number.isFinite(Date.parse(`${startYmd}T00:00:00Z`))) return null;
  const months = Number(m[2]) - 1 + COURSE_ACCESS_MONTHS;
  const y = Number(m[1]) + Math.floor(months / 12);
  const mo = months % 12; // 0-based
  const daysInMonth = new Date(Date.UTC(y, mo + 1, 0)).getUTCDate();
  const d = Math.min(Number(m[3]), daysInMonth);
  return `${y}-${String(mo + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function isYmd(v: unknown): v is string {
  return typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(Date.parse(`${v}T00:00:00Z`));
}

/** The last open day of a pilot place that starts on `startYmd`: start +
 *  PILOT_ACCESS_WEEKS weeks − 1 day (14 Dec → 7 Feb). Null if unreadable. */
export function pilotAccessLastDay(startYmd: string): string | null {
  if (!isYmd(startYmd)) return null;
  const t = Date.parse(`${startYmd}T00:00:00Z`) + (PILOT_ACCESS_WEEKS * 7 - 1) * 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
}

/** This place's last open day: its own `access_last_day` (a pilot place) or
 *  the end of its year. */
export function courseLastDay(sub: Pick<GuidedSubscriber, "start_date" | "access_last_day">): string | null {
  return sub.access_last_day && isYmd(sub.access_last_day) ? sub.access_last_day : courseAccessLastDay(sub.start_date);
}

/** Has this course place's year run out? Only a course buyer's place ends
 *  this way (the guided protocol tier is not touched). A start date that
 *  cannot be read keeps the place open: never shut a paying buyer out on a
 *  bad record. */
export function courseAccessEnded(
  sub: Pick<GuidedSubscriber, "product" | "start_date" | "access_last_day">,
  now: Date = new Date(),
): boolean {
  if (sub.product !== "course") return false;
  const last = courseLastDay(sub);
  if (!last) return false;
  return ymdInTz(now, COURSE_ACCESS_TZ) > last;
}

/** Why a course buyer's link no longer opens the course, or null when it
 *  does (or the record is not a course place). The page shows the matching
 *  closed screen (app/[token]/course-ended.tsx). */
export function courseEndReason(
  sub: Pick<GuidedSubscriber, "product" | "status" | "start_date" | "access_last_day"> | null | undefined,
  now: Date = new Date(),
): "refunded" | "year" | "pilot" | null {
  if (!sub || sub.product !== "course") return null;
  if (sub.status === "refunded") return "refunded";
  if (sub.status === "active" && courseAccessEnded(sub, now)) return sub.access_last_day ? "pilot" : "year";
  return null;
}

/** 1-indexed programme week for a YYYY-MM-DD "today" in the subscriber's tz.
 *  0 → not started yet. */
export function guidedWeek(startYmd: string, todayYmd: string): number {
  const s = Date.parse(`${startYmd}T00:00:00Z`);
  const t = Date.parse(`${todayYmd}T00:00:00Z`);
  if (!Number.isFinite(s) || !Number.isFinite(t) || t < s) return 0;
  return Math.floor((t - s) / (7 * 86_400_000)) + 1;
}

async function readYamlFile(p: string): Promise<Record<string, unknown> | null> {
  try {
    const raw = await fs.readFile(p, "utf8");
    const d = yaml.load(raw);
    return d && typeof d === "object" ? (d as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

async function subscriberDirs(): Promise<string[]> {
  try {
    const entries = await fs.readdir(guidedRoot());
    return entries.filter((e) => !e.startsWith("."));
  } catch {
    return []; // bucket doesn't exist yet — no subscribers
  }
}

function coerce(d: Record<string, unknown>): GuidedSubscriber | null {
  const s = (v: unknown): string => (typeof v === "string" ? v : "");
  const product: GuidedProduct = d.product === "course" ? "course" : "guided";
  const courses = Array.isArray(d.courses) ? (d.courses as unknown[]).map((x) => String(x)).filter(Boolean) : [];
  if (!s(d.subscriber_id) || !s(d.app_token)) return null;
  // A guided subscriber needs a protocol; a course buyer needs a course.
  if (product === "guided" && !s(d.protocol_slug)) return null;
  if (product === "course" && courses.length === 0) return null;
  const diet = ((): GuidedSubscriber["dietary_preference"] => {
    const v = s(d.dietary_preference);
    return v === "vegetarian" || v === "vegetarian_egg" || v === "jain" || v === "non_vegetarian" ? v : "";
  })();
  return {
    subscriber_id: s(d.subscriber_id),
    product,
    courses,
    display_name: s(d.display_name),
    email: s(d.email),
    phone: s(d.phone),
    app_token: s(d.app_token),
    protocol_slug: s(d.protocol_slug),
    dietary_preference: diet,
    extra_protocols: Array.isArray(d.extra_protocols)
      ? (d.extra_protocols as unknown[]).map((x) => String(x))
      : [],
    start_date: s(d.start_date),
    payment_id: s(d.payment_id),
    amount_paisa: typeof d.amount_paisa === "number" ? d.amount_paisa : 0,
    source: d.source === "play" ? "play" : "web",
    ...(d.reason === "gift" ? { reason: "gift" as const } : {}),
    ...(isYmd(d.access_last_day) ? { access_last_day: d.access_last_day } : {}),
    ...(typeof d.refund_requested_at === "string" && d.refund_requested_at ? { refund_requested_at: d.refund_requested_at } : {}),
    status: d.status === "refunded" ? "refunded" : d.status === "upgraded" ? "upgraded" : "active",
    ...(typeof d.upgraded_to === "string" && d.upgraded_to ? { upgraded_to: d.upgraded_to } : {}),
    timezone: s(d.timezone) || "Asia/Kolkata",
    purchased_at: s(d.purchased_at),
    created_at: s(d.created_at),
    updated_at: s(d.updated_at),
    version: typeof d.version === "number" ? d.version : 1,
  };
}

/** Token → subscriber. Mirrors resolveDiscoveryClientByToken's scan shape. */
export async function resolveGuidedSubscriberByToken(
  token: string,
): Promise<GuidedSubscriber | null> {
  if (!token || token.length < 16) return null;
  for (const id of await subscriberDirs()) {
    const d = await readYamlFile(subscriberFile(id));
    if (d && d.app_token === token) return coerce(d);
  }
  return null;
}

/** Every readable subscriber record (reminder cron). */
export async function listGuidedSubscribers(): Promise<GuidedSubscriber[]> {
  const out: GuidedSubscriber[] = [];
  for (const id of await subscriberDirs()) {
    const d = await readYamlFile(subscriberFile(id));
    const s = d ? coerce(d) : null;
    if (s) out.push(s);
  }
  return out;
}

/** payment_id → subscriber (enrolment idempotency). */
export async function findGuidedByPaymentId(paymentId: string): Promise<GuidedSubscriber | null> {
  if (!paymentId) return null;
  for (const id of await subscriberDirs()) {
    const d = await readYamlFile(subscriberFile(id));
    if (d && d.payment_id === paymentId) return coerce(d);
  }
  return null;
}

export interface CreateGuidedInput {
  /** Defaults to "guided". */
  product?: GuidedProduct;
  /** Course buyers: the course slug ("calm-gut"). */
  course?: string;
  /** Course buyers: the payment day (YYYY-MM-DD, IST) — week 1 opens then. */
  started_on?: string;
  display_name: string;
  email: string;
  phone: string;
  protocol_slug: string;
  dietary_preference?: GuidedSubscriber["dietary_preference"];
  payment_id: string;
  amount_paisa: number;
  source: "web" | "play";
  /** "gift" = a free place given by hand (payment_id is the gift key). */
  reason?: "gift";
  timezone?: string;
}

/** Create (or return the existing) subscriber for this payment. Idempotent on
 *  payment_id — a redelivered webhook never creates twice. */
export async function createGuidedSubscriber(
  input: CreateGuidedInput,
  now: Date = new Date(),
): Promise<{ subscriber: GuidedSubscriber; created: boolean }> {
  const existing = await findGuidedByPaymentId(input.payment_id);
  if (existing) return { subscriber: existing, created: false };

  const tz = input.timezone || "Asia/Kolkata";
  const iso = now.toISOString();
  const product: GuidedProduct = input.product === "course" ? "course" : "guided";
  if (product === "course" && !input.course) throw new Error("course buyer needs a course");
  const sub: GuidedSubscriber = {
    subscriber_id: newSubscriberId(),
    product,
    courses: product === "course" && input.course ? [input.course] : [],
    display_name: input.display_name.slice(0, 120),
    email: input.email.slice(0, 200).toLowerCase(),
    phone: input.phone.slice(0, 20),
    app_token: newGuidedToken(),
    protocol_slug: product === "course" ? "" : input.protocol_slug,
    dietary_preference: input.dietary_preference ?? "",
    extra_protocols: [],
    start_date: product === "course" ? courseStartYmd(input.started_on, now, tz) : nextMondayYmd(now, tz),
    payment_id: input.payment_id,
    amount_paisa: input.reason === "gift" ? 0 : input.amount_paisa,
    source: input.source,
    ...(input.reason === "gift" ? { reason: "gift" as const } : {}),
    status: "active",
    timezone: tz,
    purchased_at: iso,
    created_at: iso,
    updated_at: iso,
    version: 1,
  };
  // A gift is a pilot place: free for PILOT_ACCESS_WEEKS, not the year.
  if (sub.reason === "gift" && product === "course") {
    const last = pilotAccessLastDay(sub.start_date);
    if (last) sub.access_last_day = last;
  }
  const dir = path.dirname(subscriberFile(sub.subscriber_id));
  await withFsRetry(() => fs.mkdir(dir, { recursive: true }));
  await withFsRetry(() => fs.writeFile(subscriberFile(sub.subscriber_id), dumpYaml(sub), "utf8"));
  return { subscriber: sub, created: true };
}

/** Active guided-PROTOCOL subscriber with this email, if any (adoption
 *  lookup at client onboarding — the guided→1:1 upgrade path). A course
 *  buyer (product "course") is never adopted: adoption marks the record
 *  upgraded, which would take their course away. Their course link keeps
 *  working beside the client app until programme clients get the course
 *  in their own app. */
export async function findActiveGuidedByEmail(email: string): Promise<GuidedSubscriber | null> {
  const needle = email.trim().toLowerCase();
  if (!needle) return null;
  for (const id of await subscriberDirs()) {
    const d = await readYamlFile(subscriberFile(id));
    if (!d) continue;
    const s = coerce(d);
    if (s && s.status === "active" && s.product === "guided" && s.email === needle) return s;
  }
  return null;
}

/** Course buyers to switch off for a refund: by payment id / gift key, or by
 *  email (every ACTIVE course record on that address). Guided-protocol
 *  subscribers are never matched here. */
export async function findCourseSubscribersForRefund(q: {
  payment_id?: string;
  email?: string;
}): Promise<GuidedSubscriber[]> {
  const pid = (q.payment_id || "").trim();
  const email = (q.email || "").trim().toLowerCase();
  if (!pid && !email) return [];
  const out: GuidedSubscriber[] = [];
  for (const s of await listGuidedSubscribers()) {
    if (s.product !== "course") continue;
    if (pid ? s.payment_id === pid : s.email === email && s.status === "active") out.push(s);
  }
  return out;
}

/** Note an in-app refund request that is waiting to be done by hand. */
export async function markRefundRequested(subscriberId: string, now: Date = new Date()): Promise<void> {
  const f = subscriberFile(subscriberId);
  const d = await readYamlFile(f);
  if (!d) throw new Error(`guided subscriber not found: ${subscriberId}`);
  if (!d.refund_requested_at) d.refund_requested_at = now.toISOString();
  d.updated_at = now.toISOString();
  d.version = (typeof d.version === "number" ? d.version : 1) + 1;
  await withFsRetry(() => fs.writeFile(f, dumpYaml(d), "utf8"));
}

/** Switch a course buyer off (refunded). The token stops resolving, the
 *  course API refuses it, the reminder cron skips it. Returns false when it
 *  was already off. */
export async function markGuidedRefunded(subscriberId: string, now: Date = new Date()): Promise<boolean> {
  const f = subscriberFile(subscriberId);
  const d = await readYamlFile(f);
  if (!d) throw new Error(`guided subscriber not found: ${subscriberId}`);
  if (d.status === "refunded") return false;
  d.status = "refunded";
  d.refunded_at = now.toISOString();
  d.updated_at = now.toISOString();
  d.version = (typeof d.version === "number" ? d.version : 1) + 1;
  await withFsRetry(() => fs.writeFile(f, dumpYaml(d), "utf8"));
  return true;
}

/** Mark a subscriber upgraded to a client. Their token now lives on the
 *  client record (client resolution runs first), and the guided branch stops
 *  resolving it (status filter) — one identity, no seam. */
export async function markGuidedUpgraded(subscriberId: string, clientId: string): Promise<void> {
  const f = subscriberFile(subscriberId);
  const d = await readYamlFile(f);
  if (!d) throw new Error(`guided subscriber not found: ${subscriberId}`);
  d.status = "upgraded";
  d.upgraded_to = clientId;
  d.updated_at = new Date().toISOString();
  d.version = (typeof d.version === "number" ? d.version : 1) + 1;
  await withFsRetry(() => fs.writeFile(f, dumpYaml(d), "utf8"));
}
