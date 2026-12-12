/**
 * Google Play payment for the Calm Gut store app (11 Dec 2026, Shivani:
 * "lets build the google pay payment and price it such that it covers our
 * cost").
 *
 * Inside the Android app the course is sold through Google Play billing,
 * never Razorpay (Google's payments policy). The app asks Google's pay sheet
 * for the one product, gets a purchase token, and sends it here; the server
 * asks Google whether that purchase is real before it creates a place.
 *
 *   Product      CALM_GUT_PLAY_SKU, a one-time CONSUMABLE product, so one
 *                Google account can buy for a second person later. The
 *                server consumes it only after the place exists.
 *   Price        ₹2,999 (CALM_GUT_PLAY_PRICE_PAISA), set in Play Console.
 *                The website is ₹2,499; after GST, Razorpay's fee and
 *                Google's 15%, the app nets about the same as the website.
 *   Payment id   "play-<orderId>" on the subscriber record (idempotent: a
 *                retried call finds the same place).
 *   Refunds      the in-app Refund button (7 days) refunds through Google's
 *                Orders API with revoke; refunds Google makes itself (a buyer
 *                asking Play, a chargeback) come back through the voided-
 *                purchases list and end access (syncVoidedPlayPurchases,
 *                daily from the cron runner).
 *   Safety net   Google refunds any purchase nobody acknowledges or consumes
 *                within 3 days, so if a place failed to be created, the buyer
 *                gets the money back on their own.
 *
 * Auth: a Google Cloud service account with access to this app in Play
 * Console ("View financial data" + "Manage orders"), its JSON key in the Fly
 * secret GOOGLE_PLAY_SERVICE_ACCOUNT (raw JSON or base64). Unset = the
 * server refuses every Play purchase (fails closed) and the app shows no
 * join button.
 *
 * No SDK: a signed JWT for an OAuth token, then plain REST calls.
 */

import crypto from "node:crypto";
import { listGuidedSubscribers, markGuidedRefunded, type GuidedSubscriber } from "./guided-tier";
import type { FunnelRefundResult } from "./course-refund";
import { CALM_GUT_PLAY_SKU, PLAY_PACKAGE } from "./play-billing-shared";

export { CALM_GUT_PLAY_PRICE_PAISA, CALM_GUT_PLAY_SKU, PLAY_BILLING_METHOD, PLAY_PACKAGE } from "./play-billing-shared";

const SCOPE = "https://www.googleapis.com/auth/androidpublisher";
const API = "https://androidpublisher.googleapis.com/androidpublisher/v3/applications";

type Env = Record<string, string | undefined>;

interface ServiceAccount {
  client_email: string;
  private_key: string;
  token_uri: string;
}

/** The service account from GOOGLE_PLAY_SERVICE_ACCOUNT (JSON or base64 JSON), or null. */
export function readServiceAccount(env: Env = process.env): ServiceAccount | null {
  const raw = (env.GOOGLE_PLAY_SERVICE_ACCOUNT || "").trim();
  if (!raw) return null;
  const text = raw.startsWith("{") ? raw : Buffer.from(raw, "base64").toString("utf8");
  try {
    const j = JSON.parse(text) as Partial<ServiceAccount>;
    if (!j.client_email || !j.private_key) return null;
    return {
      client_email: j.client_email,
      private_key: j.private_key,
      token_uri: j.token_uri || "https://oauth2.googleapis.com/token",
    };
  } catch {
    return null;
  }
}

export function playBillingConfigured(env: Env = process.env): boolean {
  return readServiceAccount(env) !== null;
}

function b64url(buf: Buffer | string): string {
  return Buffer.from(buf).toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
}

/** The signed JWT a service account swaps for an access token. */
export function serviceAccountJwt(sa: ServiceAccount, now: Date = new Date()): string {
  const iat = Math.floor(now.getTime() / 1000);
  const head = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = b64url(JSON.stringify({ iss: sa.client_email, scope: SCOPE, aud: sa.token_uri, iat, exp: iat + 3600 }));
  const signer = crypto.createSign("RSA-SHA256");
  signer.update(`${head}.${claims}`);
  return `${head}.${claims}.${b64url(signer.sign(sa.private_key))}`;
}

let cached: { token: string; until: number; email: string } | null = null;

async function accessToken(sa: ServiceAccount, fetchImpl: typeof fetch, now: Date): Promise<string> {
  if (cached && cached.email === sa.client_email && cached.until > now.getTime()) return cached.token;
  const res = await fetchImpl(sa.token_uri, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: serviceAccountJwt(sa, now),
    }).toString(),
  });
  const j = (await res.json().catch(() => null)) as { access_token?: string; expires_in?: number } | null;
  if (!res.ok || !j?.access_token) throw new Error(`Google token refused (HTTP ${res.status})`);
  cached = { token: j.access_token, until: now.getTime() + Math.max(60, (j.expires_in ?? 3600) - 120) * 1000, email: sa.client_email };
  return j.access_token;
}

/** For tests: forget the cached Google token. */
export function resetPlayTokenCache(): void {
  cached = null;
}

export interface PlayClientOpts {
  env?: Env;
  fetchImpl?: typeof fetch;
  now?: Date;
}

async function call(
  method: "GET" | "POST",
  url: string,
  opts: PlayClientOpts,
): Promise<{ status: number; json: Record<string, unknown> | null }> {
  const sa = readServiceAccount(opts.env);
  if (!sa) throw new Error("GOOGLE_PLAY_SERVICE_ACCOUNT is not set");
  const f = opts.fetchImpl ?? fetch;
  const token = await accessToken(sa, f, opts.now ?? new Date());
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15_000);
  try {
    const res = await f(url, { method, headers: { Authorization: `Bearer ${token}` }, signal: ctrl.signal });
    const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    return { status: res.status, json };
  } finally {
    clearTimeout(timer);
  }
}

/** Google's ProductPurchase, the fields we use. */
export interface ProductPurchase {
  /** 0 purchased, 1 cancelled, 2 pending (e.g. cash at a shop, not paid yet). */
  purchaseState?: number;
  /** 0 not yet consumed, 1 consumed. */
  consumptionState?: number;
  orderId?: string;
  purchaseTimeMillis?: string;
  /** Present for licence-tester (0) and promo-code (1) purchases; absent for a real sale. */
  purchaseType?: number;
  regionCode?: string;
}

export async function getProductPurchase(
  purchaseToken: string,
  sku: string = CALM_GUT_PLAY_SKU,
  opts: PlayClientOpts = {},
): Promise<ProductPurchase | null> {
  const r = await call(
    "GET",
    `${API}/${PLAY_PACKAGE}/purchases/products/${encodeURIComponent(sku)}/tokens/${encodeURIComponent(purchaseToken)}`,
    opts,
  );
  if (r.status === 404 || r.status === 400 || r.status === 410) return null;
  if (r.status !== 200 || !r.json) throw new Error(`Google purchase check failed (HTTP ${r.status})`);
  return r.json as ProductPurchase;
}

/** Mark the purchase used, so the same Google account can buy again later. */
export async function consumeProductPurchase(
  purchaseToken: string,
  sku: string = CALM_GUT_PLAY_SKU,
  opts: PlayClientOpts = {},
): Promise<boolean> {
  const r = await call(
    "POST",
    `${API}/${PLAY_PACKAGE}/purchases/products/${encodeURIComponent(sku)}/tokens/${encodeURIComponent(purchaseToken)}:consume`,
    opts,
  );
  return r.status >= 200 && r.status < 300;
}

export type PurchaseVerdict =
  | { ok: true; orderId: string; test: boolean; purchasedAt: Date | null }
  | { ok: false; reason: "not_found" | "pending" | "cancelled" | "no_order" };

/** What a ProductPurchase means for us. Pure. */
export function judgePurchase(p: ProductPurchase | null): PurchaseVerdict {
  if (!p) return { ok: false, reason: "not_found" };
  if (p.purchaseState === 2) return { ok: false, reason: "pending" };
  if (p.purchaseState !== 0) return { ok: false, reason: "cancelled" };
  if (!p.orderId) return { ok: false, reason: "no_order" };
  const ms = Number(p.purchaseTimeMillis);
  return { ok: true, orderId: p.orderId, test: p.purchaseType === 0, purchasedAt: Number.isFinite(ms) && ms > 0 ? new Date(ms) : null };
}

/** The subscriber payment id for a Play order. */
export function playPaymentId(orderId: string): string {
  return `play-${orderId}`;
}

export function isPlayPayment(sub: Pick<GuidedSubscriber, "payment_id" | "source">): boolean {
  return sub.source === "play" || sub.payment_id.startsWith("play-");
}

/**
 * The in-app Refund button for a Play buyer: refund the order in full through
 * Google and revoke it (Google takes the purchase back). Same answer shape as
 * the website's funnel refund, so the course API treats both alike. Never throws.
 */
export async function requestPlayRefund(
  sub: GuidedSubscriber,
  opts: PlayClientOpts = {},
): Promise<FunnelRefundResult> {
  const orderId = sub.payment_id.replace(/^play-/, "");
  if (!orderId || orderId === sub.payment_id) return { ok: false, why: "not a Play order", reached: false };
  try {
    const r = await call("POST", `${API}/${PLAY_PACKAGE}/orders/${encodeURIComponent(orderId)}:refund?revoke=true`, opts);
    if (r.status >= 200 && r.status < 300) return { ok: true };
    return { ok: false, why: `Google refund HTTP ${r.status}`, reached: false };
  } catch (e) {
    return { ok: false, why: e instanceof Error ? e.message : "Google refund failed", reached: false };
  }
}

export interface VoidedPurchase {
  orderId?: string;
  purchaseToken?: string;
  voidedTimeMillis?: string;
}

/** Purchases Google has voided (refunded, charged back, revoked) since `since`. */
export async function listVoidedPurchases(since: Date, opts: PlayClientOpts = {}): Promise<VoidedPurchase[]> {
  const out: VoidedPurchase[] = [];
  let page = "";
  for (let i = 0; i < 20; i++) {
    const q = new URLSearchParams({ startTime: String(since.getTime()), type: "0" });
    if (page) q.set("token", page);
    const r = await call("GET", `${API}/${PLAY_PACKAGE}/purchases/voidedpurchases?${q}`, opts);
    if (r.status !== 200 || !r.json) throw new Error(`Google voided list failed (HTTP ${r.status})`);
    out.push(...((r.json.voidedPurchases as VoidedPurchase[] | undefined) ?? []));
    page = ((r.json.tokenPagination as { nextPageToken?: string } | undefined)?.nextPageToken) ?? "";
    if (!page) break;
  }
  return out;
}

/** Which active Play places a voided list ends. Pure. */
export function placesToEnd(voided: VoidedPurchase[], subs: GuidedSubscriber[]): GuidedSubscriber[] {
  const ids = new Set(voided.map((v) => (v.orderId ? playPaymentId(v.orderId) : "")).filter(Boolean));
  return subs.filter((s) => s.status === "active" && isPlayPayment(s) && ids.has(s.payment_id));
}

/** How far back the daily check looks. Google keeps 30 days of voided
 *  purchases and answers 400 ("must be within [30] days") to a start time a
 *  hair older than that — which exactly 30 days always is by the time the
 *  request lands (seen live 12 Dec 2026). 29 days, checked daily, misses nothing. */
export const VOIDED_LOOKBACK_MS = 29 * 86_400_000;

/**
 * Daily: end access for every Play place Google has voided (a refund through
 * Play or Play Console, a chargeback). Idempotent: markGuidedRefunded skips a
 * place already ended. Not configured → does nothing.
 */
export async function syncVoidedPlayPurchases(
  opts: PlayClientOpts = {},
): Promise<{ configured: boolean; voided: number; ended: string[] }> {
  if (!playBillingConfigured(opts.env)) return { configured: false, voided: 0, ended: [] };
  const now = opts.now ?? new Date();
  const voided = await listVoidedPurchases(new Date(now.getTime() - VOIDED_LOOKBACK_MS), opts);
  if (voided.length === 0) return { configured: true, voided: 0, ended: [] };
  const ended: string[] = [];
  for (const s of placesToEnd(voided, await listGuidedSubscribers())) {
    if (await markGuidedRefunded(s.subscriber_id, now)) ended.push(s.subscriber_id);
  }
  return { configured: true, voided: voided.length, ended };
}
