/**
 * Tell ochre-funnel about a Calm Gut place bought (or refunded) through Google
 * Play. A website buyer reaches the funnel through Razorpay's webhook; a Play
 * buyer never does, so without this the funnel has no contact, no welcome
 * email and no revenue for them.
 *
 *   POST CALM_GUT_PLAY_SALE_URL   (ochre-funnel /api/calm-gut/play-sale)
 *   x-play-sale-secret: CALM_GUT_PLAY_SALE_SECRET (set on both apps + the Mac)
 *   { kind: "sale" | "refund", payment_id: "play-<orderId>", name, email, phone,
 *     amount_paise, test, app_url, started_on, occurred_at }
 *   → 2xx { ok: true }. The funnel queues the work and is idempotent on
 *     (kind, payment_id), so sending twice is harmless.
 *
 * When it is sent:
 *   sale   — /api/app-course-play, the moment the place exists (Fly).
 *   refund — the in-app Refund button (/api/app-course, Fly).
 *   both   — the daily 06:40 play-voided cron on the Mac re-sends every Play
 *            sale of the last 7 days and every Play refund of the last 30, so
 *            a call that failed (funnel down, timeout) still lands next day.
 *
 * Never throws: a failure here must never cost a buyer their place.
 * Unconfigured (URL or secret unset) → does nothing.
 */
import type { GuidedSubscriber } from "./guided-tier";

type Env = Record<string, string | undefined>;
export type PlaySaleKind = "sale" | "refund";

export const PLAY_SALE_RESEND_DAYS = 7;
export const PLAY_REFUND_RESEND_DAYS = 30;
const DEFAULT_APP_BASE = "https://intake.theochretree.com";

export function playSaleConfig(env: Env = process.env): { url: string; secret: string } | null {
  const url = (env.CALM_GUT_PLAY_SALE_URL ?? "").trim();
  const secret = (env.CALM_GUT_PLAY_SALE_SECRET ?? "").trim();
  return url && secret ? { url, secret } : null;
}

function isPlay(sub: Pick<GuidedSubscriber, "payment_id" | "source">): boolean {
  return sub.source === "play" || sub.payment_id.startsWith("play-");
}

/** What the funnel is sent. Pure. A licence tester's purchase is stored at 0. */
export function playSaleBody(
  kind: PlaySaleKind,
  sub: GuidedSubscriber,
  env: Env = process.env,
  now: Date = new Date(),
): Record<string, unknown> {
  const base = (env.GUIDED_APP_BASE_URL || DEFAULT_APP_BASE).replace(/\/$/, "");
  return {
    kind,
    payment_id: sub.payment_id,
    subscriber_id: sub.subscriber_id,
    course: sub.courses[0] ?? "calm-gut",
    name: sub.display_name,
    email: sub.email,
    phone: sub.phone,
    amount_paise: sub.amount_paisa,
    test: sub.amount_paisa === 0,
    app_url: `${base}/app/${sub.app_token}`,
    started_on: sub.start_date,
    occurred_at: kind === "refund" ? (sub.refunded_at ?? now.toISOString()) : sub.purchased_at,
  };
}

export interface NotifyOpts {
  env?: Env;
  now?: Date;
  fetchImpl?: typeof fetch;
  /** Attempts before giving up (the daily sweep is the real retry). */
  attempts?: number;
}

export async function notifyPlaySale(
  kind: PlaySaleKind,
  sub: GuidedSubscriber,
  opts: NotifyOpts = {},
): Promise<{ ok: boolean; why?: string }> {
  if (!isPlay(sub)) return { ok: false, why: "not a Play purchase" };
  const cfg = playSaleConfig(opts.env);
  if (!cfg) return { ok: false, why: "not configured" };
  const body = JSON.stringify(playSaleBody(kind, sub, opts.env, opts.now));
  let why = "";
  for (let i = 0; i < (opts.attempts ?? 2); i++) {
    try {
      const res = await (opts.fetchImpl ?? fetch)(cfg.url, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-play-sale-secret": cfg.secret },
        body,
        signal: AbortSignal.timeout(10_000),
      });
      const j = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
      if (res.ok && j?.ok === true) return { ok: true };
      why = `HTTP ${res.status}${j?.error ? `: ${j.error}` : ""}`;
      // A 4xx will not change on a retry.
      if (res.status >= 400 && res.status < 500) break;
    } catch (e) {
      why = e instanceof Error ? e.message : "request failed";
    }
  }
  console.error(`[play-sale-notify] ${kind} ${sub.payment_id} not passed to the funnel: ${why}`);
  return { ok: false, why };
}

/** Which Play places the daily sweep re-sends, and as what. Pure. */
export function playSalesToResend(
  subs: GuidedSubscriber[],
  now: Date,
): { kind: PlaySaleKind; sub: GuidedSubscriber }[] {
  const within = (iso: string | undefined, days: number) => {
    const t = iso ? Date.parse(iso) : NaN;
    return Number.isFinite(t) && now.getTime() - t <= days * 86_400_000;
  };
  const out: { kind: PlaySaleKind; sub: GuidedSubscriber }[] = [];
  for (const s of subs) {
    if (s.product !== "course" || !isPlay(s)) continue;
    if (within(s.purchased_at, PLAY_SALE_RESEND_DAYS)) out.push({ kind: "sale", sub: s });
    if (s.status === "refunded" && within(s.refunded_at, PLAY_REFUND_RESEND_DAYS)) out.push({ kind: "refund", sub: s });
  }
  return out;
}

export async function resendRecentPlaySales(
  subs: GuidedSubscriber[],
  opts: NotifyOpts = {},
): Promise<{ configured: boolean; sent: number; failed: number }> {
  if (!playSaleConfig(opts.env)) return { configured: false, sent: 0, failed: 0 };
  let sent = 0;
  let failed = 0;
  for (const { kind, sub } of playSalesToResend(subs, opts.now ?? new Date())) {
    const r = await notifyPlaySale(kind, sub, { ...opts, attempts: 1 });
    if (r.ok) sent++;
    else failed++;
  }
  return { configured: true, sent, failed };
}
