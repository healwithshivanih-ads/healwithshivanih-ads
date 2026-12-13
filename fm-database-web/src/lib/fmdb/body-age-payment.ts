/**
 * Marking a body age order paid, and telling the coach. Two verified doors lead here and both are safe to arrive
 * twice: the payment company's webhook, and the signed receipt the buyer's browser hands back after Checkout
 * (an HMAC only the holder of the key secret can produce, so it is not "the browser's word").
 *
 * The buyer is sent nothing from here (no automatic sends). The coach gets one plain email, and the order
 * keeps `coach_told_at` once it has gone to her; the Mac re-sends one that did not (tellCoachAboutMissedOrders).
 *
 * A real (not test) paid order also goes to ochre-funnel on the revenue feed (revenue-export.ts) as product
 * `body_age`, naming every buyer, so the mailing list can leave buyers out of the emails selling the report
 * (Shivani, 11 Dec 2026). Same outbox and daily retry as every other payment; it never sends anyone anything.
 * The email typed on the PAYMENT form counts as a buyer too (`other_emails`): the first real order was paid with an
 * address that was not on the order, and that address would have gone on getting the emails selling the report.
 */
import crypto from "node:crypto";
import { loadBodyAgeOrder, loadBodyAgeOrders, loadStagedBodyAgeOrder, patchBodyAgeOrder, type BodyAgeOrder } from "./body-age-orders";
import { buildPaymentEvent, emitRevenueEvent, type RevenueEventInput } from "./revenue-export";

/** Razorpay's Checkout receipt: HMAC-SHA256 of "<razorpay order id>|<payment id>" with the key secret. */
export function receiptIsGenuine(rzpOrderId: string, rzpPaymentId: string, signature: string, keySecret: string): boolean {
  if (!rzpOrderId || !rzpPaymentId || !signature || !keySecret) return false;
  const expected = crypto.createHmac("sha256", keySecret).update(`${rzpOrderId}|${rzpPaymentId}`).digest("hex");
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** The email on a payment, tidied; undefined when there is none (the payment company then sends void@razorpay.com). */
export function tidyPayerEmail(v: unknown): string | undefined {
  const e = typeof v === "string" ? v.trim().toLowerCase() : "";
  return /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(e) && e !== "void@razorpay.com" ? e : undefined;
}

/** Ask the payment company which email a payment was made with. Best effort and quick: it never holds up an order. */
export async function fetchPayerEmail(paymentId: string, keys: { keyId: string; keySecret: string }): Promise<string | undefined> {
  if (!/^pay_[A-Za-z0-9]+$/.test(paymentId)) return undefined;
  try {
    const res = await fetch(`https://api.razorpay.com/v1/payments/${paymentId}`, {
      headers: { Authorization: `Basic ${Buffer.from(`${keys.keyId}:${keys.keySecret}`).toString("base64")}` },
      signal: AbortSignal.timeout(4000),
    });
    return res.ok ? tidyPayerEmail(((await res.json()) as { email?: unknown }).email) : undefined;
  } catch {
    return undefined;
  }
}

export type SettleResult =
  | { ok: true; order: BodyAgeOrder; already: boolean }
  | { ok: false; skipped: string };

/** pending → paid for one order, once. The caller has ALREADY verified the payment. */
export async function settleBodyAgePayment(input: {
  orderId: string;
  rzpOrderId: string;
  rzpPaymentId: string;
  /** The email on the payment itself, when the door that got here knows it. */
  payerEmail?: string;
  nowIso?: string;
}): Promise<SettleResult> {
  const order = await loadBodyAgeOrder(input.orderId);
  if (!order) return { ok: false, skipped: "order not found" };
  if (!order.razorpay_order_id || order.razorpay_order_id !== input.rzpOrderId) {
    return { ok: false, skipped: "payment does not belong to this order" };
  }
  const payer = tidyPayerEmail(input.payerEmail);
  if (order.status !== "pending") {
    // Paid already (by the other door, or a redelivery) or moved on: no second coach email. The one thing this
    // door may add is the payment's email, if the first door did not know it.
    if (payer && order.razorpay_payment_id === input.rzpPaymentId && !buyerEmailsOf(order).includes(payer)) {
      const known = await patchBodyAgeOrder(order.order_id, { other_emails: [...(order.other_emails ?? []), payer] });
      const late = known && otherEmailsEvent(known);
      if (late) await emitRevenueEvent(late);
      return { ok: true, order: known ?? order, already: true };
    }
    return order.razorpay_payment_id ? { ok: true, order, already: true } : { ok: false, skipped: `status ${order.status}` };
  }
  const next = await patchBodyAgeOrder(order.order_id, {
    status: "paid",
    razorpay_payment_id: input.rzpPaymentId,
    ...(payer && !buyerEmailsOf(order).includes(payer) ? { other_emails: [payer] } : {}),
    paid_at: input.nowIso ?? new Date().toISOString(),
  });
  if (!next) return { ok: false, skipped: "order gone" };
  const told = await tellCoachOnce(next);
  const ev = bodyAgeRevenueEvent(next);
  if (ev) await emitRevenueEvent(ev); // never throws
  return { ok: true, order: told ?? next, already: false };
}

/** Digits with the country code, no `+` (the revenue contract's phone key); null when it cannot be told. */
function phoneE164(phone: string | undefined): string | null {
  const d = (phone ?? "").replace(/\D/g, "");
  if (d.length === 10) return `91${d}`;
  return d.length >= 11 ? d : null;
}

/**
 * The revenue-feed event for a paid order: product `body_age`, the payer as `client` (no client id: a buyer
 * is a prospect), and `buyers` = every address we know them by. Null for a test order or one with no payment id.
 */
export function bodyAgeRevenueEvent(order: BodyAgeOrder): RevenueEventInput | null {
  if (order.test || !order.razorpay_payment_id || order.people.length === 0) return null;
  const payer = order.people[0];
  const ev = buildPaymentEvent({
    product: "body_age",
    amountPaisa: order.amount_inr * 100,
    razorpayPaymentId: order.razorpay_payment_id,
    paidAt: order.paid_at ?? null,
    client: { client_id: null, email: payer.email.trim().toLowerCase(), phone_e164: phoneE164(payer.phone) },
  });
  return { ...ev, data: { ...ev.data, buyers: buyerEmailsOf(order) } };
}

/** Every address we know the buyers by: the ones on the order, then the payment's and any other found since. */
function buyerEmailsOf(order: BodyAgeOrder): string[] {
  const all = [...order.people.map((p) => p.email), ...(order.other_emails ?? [])];
  return [...new Set(all.map((e) => (e ?? "").trim().toLowerCase()).filter(Boolean))];
}

/**
 * The same payment again under an id of its own, for addresses learned after the first event went out. The other
 * side counts money by payment id, so it is not counted twice; it only marks the extra addresses as buyers. The id
 * follows the list, so the same list is sent once. Null when there is no extra address.
 */
export function otherEmailsEvent(order: BodyAgeOrder): RevenueEventInput | null {
  const extra = (order.other_emails ?? []).length ? bodyAgeRevenueEvent(order) : null;
  if (!extra) return null;
  const list = crypto.createHash("sha256").update(buyerEmailsOf(order).sort().join("|")).digest("hex").slice(0, 8);
  return { ...extra, event_id: `${extra.event_id}:others:${list}` };
}

/** The Mac's half: addresses the chat added to an order (scripts/body-age-orders.py also) reach the mailing list. */
export async function sendOtherEmails(): Promise<void> {
  for (const order of await loadBodyAgeOrders()) {
    const ev = order.status === "cancelled" ? null : otherEmailsEvent(order);
    if (ev) await emitRevenueEvent(ev); // once per list: the outbox and the receiver both drop a repeat
  }
}

export function coachEmail(order: BodyAgeOrder): { subject: string; text: string } {
  const who = order.people.map((p) => p.full_name).join(" and ");
  const what = `${order.report_kind === "deeper" ? "Body age report with deeper tests" : "Body age report"}${order.people.length === 2 ? ", for two" : ""}`;
  const lines = [
    `${order.test ? "TEST ORDER (no real money, do not book the laboratory).\n\n" : ""}${who} paid ₹${order.amount_inr.toLocaleString("en-IN")} for: ${what}.`,
    "",
    `Home visit asked for: ${order.visit.preferred_date}, ${order.visit.preferred_slot.replace("_", " ")}`,
    `Address: ${order.visit.address}, ${order.visit.pincode}`,
    ...(order.visit.notes ? [`Their note: ${order.visit.notes}`] : []),
    "",
    ...order.people.map((p) => `${p.full_name} · ${p.sex} · born ${p.date_of_birth} · ${p.phone} · ${p.email}`),
    "",
    `Order ${order.order_id}. Nothing has been sent to them. Say "body age orders" in a chat for the welcome messages and the booking sheet.`,
  ];
  return { subject: `${order.test ? "[TEST] " : ""}Body age report ordered: ${who}`, text: lines.join("\n") };
}

/**
 * One email to the coach herself (the ops mailbox to her digest address), never to the buyer. True only when it
 * went to HER address: without COACH_DIGEST_EMAIL it lands in the ops mailbox, which nobody reads. That is how the
 * first real order (13 Dec 2026) went unannounced, with no error anywhere.
 */
async function tellCoach(order: BodyAgeOrder): Promise<boolean> {
  const user = process.env.GMAIL_USER;
  const pass = (process.env.GMAIL_APP_PASSWORD || "").replace(/\s+/g, "");
  const coach = (process.env.COACH_DIGEST_EMAIL || "").trim();
  if (!user || !pass) {
    console.error(`[body-age-order] ${order.order_id}: coach NOT told, GMAIL_USER / GMAIL_APP_PASSWORD not set`);
    return false;
  }
  const { subject, text } = coachEmail(order);
  const nodemailer = await import("nodemailer");
  const transporter = nodemailer.default.createTransport({ service: "gmail", auth: { user, pass } });
  await transporter.sendMail({
    from: `${process.env.COACH_NAME || "Shivani Hari"} <${user}>`,
    to: coach || user,
    subject,
    text,
  });
  if (!coach) console.error(`[body-age-order] ${order.order_id}: COACH_DIGEST_EMAIL not set, alert went to the ops mailbox only`);
  return Boolean(coach);
}

/** Tell the coach and stamp `coach_told_at` on the order. Never throws; null = she was not told. */
async function tellCoachOnce(order: BodyAgeOrder): Promise<BodyAgeOrder | null> {
  try {
    if (!(await tellCoach(order))) return null;
    return await patchBodyAgeOrder(order.order_id, { coach_told_at: new Date().toISOString() });
  } catch (e) {
    console.error(`[body-age-order] ${order.order_id}: coach email failed:`, e);
    return null;
  }
}

/** How long the public server gets to send its own alert (and the stamp to sync) before the Mac steps in. */
const BACKSTOP_AFTER_MS = 5 * 60_000;

/** Pure: a real order, still only `paid`, that nobody has told the coach about. `elsewhere` = the synced copy. */
export function needsTelling(order: BodyAgeOrder, elsewhere: BodyAgeOrder | null, nowMs: number): boolean {
  if (order.test || order.status !== "paid" || order.coach_told_at || elsewhere?.coach_told_at) return false;
  const paid = Date.parse(order.paid_at ?? "");
  return !Number.isFinite(paid) || nowMs - paid >= BACKSTOP_AFTER_MS;
}

/**
 * The Mac's backstop (cron body-age-orders, every 5 minutes): email the coach about any paid order whose alert
 * never reached her. Orders settle on Fly, and the Mac's copy may have been taken before Fly stamped it, so the
 * synced copy (FMDB_STAGING_DIR) is read too. An email that fails is tried again on the next run.
 */
export async function tellCoachAboutMissedOrders(nowMs = Date.now()): Promise<{ told: string[]; failed: string[] }> {
  const out = { told: [] as string[], failed: [] as string[] };
  for (const order of await loadBodyAgeOrders()) {
    if (!needsTelling(order, await loadStagedBodyAgeOrder(order.order_id), nowMs)) continue;
    (await tellCoachOnce(order) ? out.told : out.failed).push(order.order_id);
  }
  return out;
}
