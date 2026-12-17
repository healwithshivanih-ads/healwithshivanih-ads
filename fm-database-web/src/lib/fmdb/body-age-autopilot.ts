/**
 * Body age orders on autopilot (her ask, 15 Dec 2026): "bookings come in, remind me to top up the wallet (if
 * needed) and book the appointments (you do that), then keep a reminder to check the reports, and once they are
 * on the system, download them, process the body age report, get me to approve it and send it to the client."
 *
 * Who does what:
 *   - The scheduled Claude run (twice a day, `/body-age-orders autopilot`) books with ThyroNXT and downloads the
 *     complete reports: no API exists for either. It records them with scripts/body-age-orders.py.
 *   - This module, from the Mac's 5-minute `body-age-orders` cron: watches the practice mailbox for Thyrocare's
 *     "Reports for your Thyrocare order <id>" email, builds the report the moment both people's results are on
 *     their records, and asks the coach ONLY for her two steps: a wallet top-up and the report approval.
 *   - The coach approves on /m/report-orders/<id>/approve (phone login): one tap emails the report and, when the buyer
 *     asked for it, sends the WhatsApp copy from the official number.
 *
 * Each ask goes once (stamped in `coach_asked` on the order): WhatsApp to her own phone with the UTILITY template
 * `body_age_coach_step_v1` from the official number, a push to her devices, and an email when WhatsApp did not go.
 * Never to a buyer.
 */
import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { loadBodyAgeOrders, patchBodyAgeOrder, type BodyAgeOrder } from "./body-age-orders";

export const COACH_STEP_TEMPLATE = "body_age_coach_step_v1";
const LEDGER_URL = "https://thyronxt.thyrocare.com/agent/ledger";
/** A build takes a minute (Chrome): a second cron tick must not start another one meanwhile. */
const BUILD_LOCK_MS = 15 * 60_000;
/** The mailbox is read at most this often, and only while a report is due. */
const MAIL_EVERY_MS = 30 * 60_000;

export interface CoachTask {
  /** Stamped on the order once she has been asked: the same ask never goes twice. */
  key: string;
  /** What she has to do, as one short phrase (it is a WhatsApp template blank: no new lines). */
  what: string;
  link: string;
}

export function coachBase(): string {
  return (process.env.COACH_PUBLIC_URL || "https://fmcoach.shivanihari.com").replace(/\/$/, "");
}

function who(o: BodyAgeOrder): string {
  const names = o.people.map((p) => p.full_name.split(" ")[0]).join(" and ");
  return `${names}, ${o.report_kind === "deeper" ? "deeper" : "standard"} report${o.people.length > 1 ? " for two" : ""}`;
}

function emailed(o: BodyAgeOrder): boolean {
  return o.status === "report_sent" || Boolean(o.report_built?.sent_at);
}

/** Pure: what the coach must be asked now, for one order. */
export function coachTasks(o: BodyAgeOrder): CoachTask[] {
  if (o.test || o.status === "cancelled" || o.status === "pending") return [];
  const asked = o.coach_asked ?? {};
  const out: CoachTask[] = [];
  const short = o.wallet_short?.inr;
  if (o.status === "paid" && short && short > 0) {
    out.push({ key: `wallet:${short}`, what: `top up the Thyrocare wallet by ₹${short.toLocaleString("en-IN")} so the visit can be booked`, link: LEDGER_URL });
  }
  const b = o.report_built;
  if (o.status === "results_in" && b && !emailed(o)) {
    const link = `${coachBase()}/m/report-orders/${o.order_id}/approve`;
    if (b.ready) out.push({ key: `approve:${b.report_no}`, what: "approve the body age report so it goes to the buyer", link });
    else out.push({ key: `blocked:${b.report_no}`, what: `look at the body age report before it can go: ${(b.blockers[0] ?? "it is not ready").replace(/\s+/g, " ")}`, link });
  }
  return out.filter((t) => !asked[t.key]);
}

export interface DueFollowup {
  order_id: string;
  kind: "credit" | "retest";
  code: string;
}

const FOLLOWUP_WHAT: Record<DueFollowup["kind"], string> = {
  credit: "approve the reminder email that the report price for their Foundation session ends soon",
  retest: "approve the reminder email that their second body age reading is due",
};

/**
 * Pure: the after-report reminders (body-age-orders.py `followups`, 17 Dec 2026) as asks for her. Each is drafted for
 * her yes: the link opens the email on her phone with one button. The key carries the words' code, so a changed draft
 * asks again and the same draft never asks twice.
 */
export function followupTasks(o: BodyAgeOrder, due: DueFollowup[]): CoachTask[] {
  const asked = o.coach_asked ?? {};
  return due
    .filter((d) => d.order_id === o.order_id)
    .map((d) => ({ key: `followup:${d.kind}:${d.code}`, what: FOLLOWUP_WHAT[d.kind], link: `${coachBase()}/m/report-orders/${o.order_id}/followup/${d.kind}` }))
    .filter((t) => !asked[t.key]);
}

/** Pure: the order should be built now (results in, nothing built for them yet, no build running). */
export function needsBuild(o: BodyAgeOrder, nowMs: number): boolean {
  if (o.test || o.status !== "results_in" || !o.client_ids?.length) return false;
  if (o.report_built && o.report_built.for_collected === (o.collected_on ?? "")) return false;
  const started = Date.parse(o.report_building_at ?? "");
  return !(Number.isFinite(started) && nowMs - started < BUILD_LOCK_MS);
}

/** Pure: the laboratory order numbers in the free text the chat records ("VL485DB6 (Vandana) + VLA44968 (...)"). */
export function labIds(o: BodyAgeOrder): string[] {
  return [...new Set((o.lab_order_id ?? "").toUpperCase().match(/\bV[A-Z0-9]{7}\b/g) ?? [])];
}

/** Pure: orders whose report may be in the mailbox (visit day reached, results not on the records yet). */
export function reportDue(o: BodyAgeOrder, todayYmd: string): boolean {
  return !o.test && (o.status === "booked" || o.status === "collected") && Boolean(o.booked_for) && o.booked_for! <= todayYmd && labIds(o).length > 0;
}

async function build(o: BodyAgeOrder): Promise<void> {
  await patchBodyAgeOrder(o.order_id, { report_building_at: new Date().toISOString() });
  const { buildBodyAgeReport, buildBodyAgeReportForTwo } = await import("@/lib/server-actions/body-age-report");
  const ids = o.client_ids ?? [];
  const res = ids.length > 1 ? await buildBodyAgeReportForTwo(o.order_id, true) : await buildBodyAgeReport(ids[0], o.report_kind, true);
  const built: NonNullable<BodyAgeOrder["report_built"]> = res.ok
    ? { report_no: res.reportNo, ready: res.ready, blockers: res.blockers, soon: res.soon, at: new Date().toISOString(), for_collected: o.collected_on ?? "" }
    : { report_no: `failed-${Date.now()}`, ready: false, blockers: [res.error], soon: [], at: new Date().toISOString(), for_collected: o.collected_on ?? "" };
  await patchBodyAgeOrder(o.order_id, { report_built: built, report_building_at: undefined });
}

async function whatsappCoach(t: CoachTask, o: BodyAgeOrder): Promise<boolean> {
  const url = (process.env.WHATSAPP_SERVER_URL ?? "").replace(/\/$/, "");
  const key = process.env.WHATSAPP_SERVER_API_KEY ?? "";
  const phone = (process.env.COACH_NOTIFY_PHONE ?? "").split(",")[0]?.replace(/[^\d+]/g, "") ?? "";
  if (!url || !key || phone.replace(/\D/g, "").length < 10) return false;
  try {
    const res = await fetch(`${url}/api/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-api-key": key },
      body: JSON.stringify({
        phone: phone.startsWith("+") ? phone : `+${phone}`, name: "Shivani", type: "template",
        templateName: COACH_STEP_TEMPLATE, templateLanguage: "en",
        templateParams: [t.what, who(o), t.link].map((s) => s.replace(/\s+/g, " ").trim()),
        origin: "api", originRef: "fm-coach",
      }),
      signal: AbortSignal.timeout(25_000),
    });
    const body = (await res.json().catch(() => ({}))) as { ok?: boolean };
    return res.ok && body.ok !== false;
  } catch {
    return false;
  }
}

async function emailCoach(t: CoachTask, o: BodyAgeOrder): Promise<boolean> {
  const user = process.env.GMAIL_USER;
  const pass = (process.env.GMAIL_APP_PASSWORD || "").replace(/\s+/g, "");
  const to = (process.env.COACH_DIGEST_EMAIL || "").trim();
  if (!user || !pass || !to) return false;
  const nodemailer = await import("nodemailer");
  await nodemailer.default.createTransport({ service: "gmail", auth: { user, pass } }).sendMail({
    from: `${process.env.COACH_NAME || "Shivani Hari"} <${user}>`,
    to,
    subject: `Body age order: ${t.what.split(":")[0]}`,
    text: `${who(o)}\n\nYour step: ${t.what}.\n\n${t.link}\n\nEverything else on this order is done for you.`,
  });
  return true;
}

/** Ask the coach once. True when at least one channel reached her. */
async function ask(t: CoachTask, o: BodyAgeOrder): Promise<boolean> {
  const wa = await whatsappCoach(t, o);
  let pushed = 0;
  try {
    const { sendPushToCoach } = await import("./coach-push");
    pushed = (await sendPushToCoach({ title: "Body age order: your step", body: `${who(o)}: ${t.what}`, url: t.link, tag: `body-age-${t.key}` })).sent;
  } catch {
    /* push is extra */
  }
  const mailed = wa ? false : await emailCoach(t, o).catch(() => false);
  return wa || mailed || pushed > 0;
}

async function checkMail(orders: BodyAgeOrder[], nowMs: number): Promise<string[]> {
  const today = new Date(nowMs + 5.5 * 3600_000).toISOString().slice(0, 10);
  const due = orders.filter((o) => reportDue(o, today));
  if (!due.length) return [];
  const fs = await import("node:fs/promises");
  const path = await import("node:path");
  const { getPlansRoot } = await import("./paths");
  const stamp = path.join(getPlansRoot(), "body-age-orders", ".mail-checked");
  const last = await fs.stat(stamp).then((s) => s.mtimeMs).catch(() => 0);
  if (nowMs - last < MAIL_EVERY_MS) return [];
  await fs.writeFile(stamp, new Date(nowMs).toISOString());
  const { runShim } = await import("./shim");
  const res = (await runShim("body-age-report-mail.py", { lab_ids: due.flatMap(labIds), since_days: 14 }, 60_000)) as {
    ok: boolean;
    found?: Record<string, string>;
  };
  const noted: string[] = [];
  for (const o of due) {
    const hits = Object.fromEntries(labIds(o).filter((id) => res.found?.[id]).map((id) => [id, res.found![id]]));
    if (Object.keys(hits).length && JSON.stringify(hits) !== JSON.stringify(o.report_mail ?? {})) {
      await patchBodyAgeOrder(o.order_id, { report_mail: hits });
      noted.push(o.order_id);
    }
  }
  return noted;
}

/** One cron tick: mailbox, builds, asks. Never throws: a failure is logged and the next tick tries again. */
/** An order whose welcome or visit message may be due: the Python decides (it holds the wording and the sent log). */
export function mayNeedMessage(o: BodyAgeOrder): boolean {
  return !o.test && (o.status === "paid" || o.status === "booked") && (o.client_ids ?? []).length > 0;
}

/** Her standing yes (15 Dec 2026): welcome + visit go in their pinned wording, via body-age-orders.py auto-send. */
/** The "patterns so far" note (scripts/report-patterns.py, her yes 17 Dec 2026): refreshed after a report is built. $0. */
async function refreshPatterns(): Promise<void> {
  try {
    const { PYTHON, SCRIPTS_DIR } = await import("./shim");
    await promisify(execFile)(PYTHON, [path.join(SCRIPTS_DIR, "report-patterns.py")], { timeout: 120_000, maxBuffer: 4 << 20 });
  } catch (e) {
    console.error("[body-age-autopilot] patterns note not refreshed:", e);
  }
}

async function dueFollowups(): Promise<DueFollowup[]> {
  const { PYTHON, SCRIPTS_DIR } = await import("./shim");
  const { stdout } = await promisify(execFile)(PYTHON, [path.join(SCRIPTS_DIR, "body-age-orders.py"), "followups"], { timeout: 120_000 });
  const parsed = JSON.parse(stdout.trim().split("\n").pop() || "{}") as { due?: DueFollowup[] };
  return parsed.due ?? [];
}

async function autoSend(): Promise<string[]> {
  const { PYTHON, SCRIPTS_DIR } = await import("./shim");
  const { stdout } = await promisify(execFile)(PYTHON, [path.join(SCRIPTS_DIR, "body-age-orders.py"), "auto-send"], { timeout: 180_000 });
  const parsed = JSON.parse(stdout.trim().split("\n").pop() || "{}") as { sent?: string[] };
  return parsed.sent ?? [];
}

export async function runBodyAgeAutopilot(nowMs = Date.now()): Promise<{ mail: string[]; built: string[]; asked: string[]; sent: string[]; failed: string[] }> {
  const out = { mail: [] as string[], built: [] as string[], asked: [] as string[], sent: [] as string[], failed: [] as string[] };
  let orders = await loadBodyAgeOrders();
  if (orders.some(mayNeedMessage)) {
    try {
      out.sent = await autoSend();
    } catch (e) {
      console.error("[body-age-autopilot] auto-send failed:", e);
      out.failed.push("auto-send");
    }
  }
  try {
    out.mail = await checkMail(orders, nowMs);
  } catch (e) {
    console.error("[body-age-autopilot] mailbox check failed:", e);
  }
  for (const o of orders.filter((x) => needsBuild(x, nowMs))) {
    try {
      await build(o);
      out.built.push(o.order_id);
    } catch (e) {
      console.error(`[body-age-autopilot] ${o.order_id}: build failed:`, e);
      out.failed.push(o.order_id);
    }
  }
  if (out.built.length) {
    orders = await loadBodyAgeOrders();
    await refreshPatterns();
  }
  let due: DueFollowup[] = [];
  if (orders.some((o) => !o.test && o.status === "report_sent")) {
    try {
      due = await dueFollowups();
    } catch (e) {
      console.error("[body-age-autopilot] follow-up check failed:", e);
    }
  }
  for (const o of orders) {
    for (const t of [...coachTasks(o), ...followupTasks(o, due)]) {
      if (await ask(t, o)) {
        await patchBodyAgeOrder(o.order_id, { coach_asked: { ...(o.coach_asked ?? {}), [t.key]: new Date().toISOString() } });
        o.coach_asked = { ...(o.coach_asked ?? {}), [t.key]: new Date().toISOString() };
        out.asked.push(`${o.order_id}:${t.key}`);
      } else {
        out.failed.push(`${o.order_id}:${t.key}`);
      }
    }
  }
  return out;
}
