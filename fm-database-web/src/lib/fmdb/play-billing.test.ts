/**
 * Google Play payment for the Calm Gut app (play-billing.ts), against a fake
 * Google: the service-account token, the purchase check, consume, refunds,
 * the voided-purchases sweep, and /api/app-course-play end to end on a temp
 * plans folder.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import crypto from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

vi.mock("@/lib/fmdb/rate-limit", () => ({ allowDaily: async () => ({ ok: true }) }));
vi.mock("server-only", () => ({}));

const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const SA = {
  client_email: "play@example.iam.gserviceaccount.com",
  private_key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  token_uri: "https://oauth2.example/token",
};

let tmp: string;
const OLD = { ...process.env };
beforeAll(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), "play-billing-"));
  process.env.FMDB_PLANS_DIR = tmp;
  process.env.COURSE_DEVICE_LIMIT = "1";
  process.env.GOOGLE_PLAY_SERVICE_ACCOUNT = JSON.stringify(SA);
  delete process.env.FLY_INTAKE_ONLY;
  delete process.env.COURSE_MAX_DEVICES;
});
afterAll(async () => {
  process.env = OLD;
  vi.unstubAllGlobals();
  await fs.rm(tmp, { recursive: true, force: true });
});

// ── fake Google ──────────────────────────────────────────────────────────
interface FakePurchase {
  purchaseState: number;
  orderId?: string;
  purchaseType?: number;
  consumptionState: number;
  purchaseTimeMillis: string;
}
const purchases = new Map<string, FakePurchase>();
const calls: string[] = [];
let voided: { orderId: string; purchaseToken: string }[] = [];
let refundStatus = 204;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const fakeFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input);
  const method = init?.method ?? "GET";
  calls.push(`${method} ${url.replace(/^https:\/\/[^/]+/, "")}`);
  if (url === SA.token_uri) {
    const assertion = new URLSearchParams(String(init?.body)).get("assertion") ?? "";
    const [h, c, sig] = assertion.split(".");
    const ok = crypto.createVerify("RSA-SHA256").update(`${h}.${c}`).verify(publicKey, Buffer.from(sig, "base64url"));
    return ok ? json({ access_token: "tok", expires_in: 3600 }) : json({ error: "bad sig" }, 400);
  }
  if ((init?.headers as Record<string, string>)?.Authorization !== "Bearer tok") return json({}, 401);
  const m = /purchases\/products\/calm_gut_course\/tokens\/([^/:?]+)(:consume)?$/.exec(url);
  if (m) {
    const p = purchases.get(decodeURIComponent(m[1]));
    if (!p) return json({ error: "not found" }, 404);
    if (m[2]) {
      p.consumptionState = 1;
      return new Response(null, { status: 204 });
    }
    return json(p);
  }
  if (/orders\/[^/]+:refund\?revoke=true$/.test(url)) return new Response(null, { status: refundStatus });
  if (/purchases\/voidedpurchases\?/.test(url)) {
    // Like Google: a start time 30 days old or more is a 400.
    const start = Number(new URL(url).searchParams.get("startTime"));
    if (!(Date.now() - start < 30 * 86_400_000)) return json({ error: { code: 400 } }, 400);
    return json({ voidedPurchases: voided });
  }
  return json({ error: "unknown" }, 404);
});
vi.stubGlobal("fetch", fakeFetch);

const billing = await import("./play-billing");
const tier = await import("./guided-tier");
const { POST } = await import("@/app/api/app-course-play/route");
const { istDate } = await import("./calm-gut-screen");

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the route reads headers + json only
type AnyReq = any;
async function buy(body: Record<string, unknown>) {
  const res = await POST(
    new Request("http://x/api/app-course-play", {
      method: "POST",
      headers: { "x-forwarded-proto": "https" },
      body: JSON.stringify(body),
    }) as AnyReq,
  );
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, unknown>, setCookie: res.headers.get("set-cookie") ?? "" };
}

let n = 0;
function newPurchase(over: Partial<FakePurchase> = {}): string {
  n += 1;
  const token = `tok-${n}-${Math.random().toString(36).slice(2, 8)}`;
  purchases.set(token, {
    purchaseState: 0,
    orderId: `GPA.0000-0000-0000-${String(n).padStart(5, "0")}`,
    consumptionState: 0,
    purchaseTimeMillis: String(Date.now()),
    ...over,
  });
  return token;
}
const screen = () => ({ passed: true, on: istDate() });

beforeEach(() => {
  calls.length = 0;
  voided = [];
  refundStatus = 204;
  billing.resetPlayTokenCache();
});

describe("Google purchase judgement", () => {
  it("only a paid purchase with an order id counts", () => {
    expect(billing.judgePurchase(null)).toEqual({ ok: false, reason: "not_found" });
    expect(billing.judgePurchase({ purchaseState: 2, orderId: "x" })).toEqual({ ok: false, reason: "pending" });
    expect(billing.judgePurchase({ purchaseState: 1, orderId: "x" })).toEqual({ ok: false, reason: "cancelled" });
    expect(billing.judgePurchase({ purchaseState: 0 })).toEqual({ ok: false, reason: "no_order" });
    const v = billing.judgePurchase({ purchaseState: 0, orderId: "GPA.1", purchaseType: 0, purchaseTimeMillis: "1765440000000" });
    expect(v).toMatchObject({ ok: true, orderId: "GPA.1", test: true });
  });

  it("reads the service account from raw or base64 JSON, and refuses junk", () => {
    expect(billing.readServiceAccount({ GOOGLE_PLAY_SERVICE_ACCOUNT: JSON.stringify(SA) })?.client_email).toBe(SA.client_email);
    const b64 = Buffer.from(JSON.stringify(SA)).toString("base64");
    expect(billing.readServiceAccount({ GOOGLE_PLAY_SERVICE_ACCOUNT: b64 })?.client_email).toBe(SA.client_email);
    expect(billing.readServiceAccount({ GOOGLE_PLAY_SERVICE_ACCOUNT: "nope" })).toBeNull();
    expect(billing.readServiceAccount({})).toBeNull();
  });
});

describe("/api/app-course-play", () => {
  it("a paid purchase creates a Play place, consumes it and signs the phone in", async () => {
    const t = newPurchase();
    const r = await buy({ purchaseToken: t, name: "Asha Iyer", email: "Asha@Example.com", phone: "+91 98", screen: screen() });
    expect(r.status).toBe(200);
    expect(r.body.ok).toBe(true);
    expect(String(r.body.url)).toMatch(/^\/app\/[a-f0-9]+$/);
    expect(r.setCookie).toMatch(/ochre_course_home=/);
    expect(r.setCookie).toMatch(/ochre_course_device=/);
    expect(purchases.get(t)?.consumptionState).toBe(1);
    const sub = await tier.findGuidedByPaymentId(billing.playPaymentId(purchases.get(t)!.orderId!));
    expect(sub).toMatchObject({ source: "play", email: "asha@example.com", amount_paisa: 299_900, courses: ["calm-gut"], status: "active" });
  });

  it("a retry finds the same place; another email with the same token is refused", async () => {
    const t = newPurchase();
    const a = await buy({ purchaseToken: t, name: "Ravi", email: "ravi@example.com", screen: screen() });
    const b = await buy({ purchaseToken: t, name: "Ravi", email: "ravi@example.com", screen: screen() });
    expect(b.body.url).toBe(a.body.url);
    const c = await buy({ purchaseToken: t, name: "Mallory", email: "mallory@example.com", screen: screen() });
    expect(c.status).toBe(409);
    expect(c.body.error).toBe("mismatch");
  });

  it("no safety check, a stale one, a pending or unknown purchase: no place", async () => {
    const t = newPurchase();
    expect((await buy({ purchaseToken: t, name: "A", email: "a@example.com" })).body.error).toBe("screen");
    expect((await buy({ purchaseToken: t, name: "A", email: "a@example.com", screen: { passed: true, on: "2020-01-01" } })).body.error).toBe("screen");
    const pending = newPurchase({ purchaseState: 2 });
    const p = await buy({ purchaseToken: pending, name: "A", email: "a@example.com", screen: screen() });
    expect(p.status).toBe(202);
    expect(p.body.error).toBe("pending");
    expect((await buy({ purchaseToken: "never-bought", name: "A", email: "a@example.com", screen: screen() })).body.error).toBe("not_found");
    expect(purchases.get(t)?.consumptionState).toBe(0);
  });

  it("a licence tester's purchase is a place at ₹0 (never a sale, never refundable)", async () => {
    const t = newPurchase({ purchaseType: 0 });
    await buy({ purchaseToken: t, name: "Tester", email: "tester@example.com", screen: screen() });
    const sub = await tier.findGuidedByPaymentId(billing.playPaymentId(purchases.get(t)!.orderId!));
    expect(sub?.amount_paisa).toBe(0);
  });

  it("without the service account the endpoint refuses (fails closed)", async () => {
    const keep = process.env.GOOGLE_PLAY_SERVICE_ACCOUNT;
    delete process.env.GOOGLE_PLAY_SERVICE_ACCOUNT;
    try {
      const r = await buy({ purchaseToken: newPurchase(), name: "A", email: "a@example.com", screen: screen() });
      expect(r.status).toBe(503);
    } finally {
      process.env.GOOGLE_PLAY_SERVICE_ACCOUNT = keep;
    }
  });
});

describe("refunds", () => {
  it("the Refund button refunds a Play order through Google with revoke", async () => {
    const t = newPurchase();
    await buy({ purchaseToken: t, name: "R", email: "r@example.com", screen: screen() });
    const sub = (await tier.findGuidedByPaymentId(billing.playPaymentId(purchases.get(t)!.orderId!)))!;
    expect(billing.isPlayPayment(sub)).toBe(true);
    expect(await billing.requestPlayRefund(sub)).toEqual({ ok: true });
    expect(calls.some((c) => c.includes(`orders/${encodeURIComponent(purchases.get(t)!.orderId!)}:refund?revoke=true`))).toBe(true);
    refundStatus = 403;
    expect(await billing.requestPlayRefund(sub)).toMatchObject({ ok: false, reached: false });
  });

  it("a website payment is never sent to Google", async () => {
    const { subscriber } = await tier.createGuidedSubscriber({
      product: "course", course: "calm-gut", display_name: "W", email: "w@example.com", phone: "",
      protocol_slug: "", payment_id: "pay_web123", amount_paisa: 249_900, source: "web",
    });
    expect(billing.isPlayPayment(subscriber)).toBe(false);
    expect(await billing.requestPlayRefund(subscriber)).toMatchObject({ ok: false });
  });

  it("the daily sweep ends access for purchases Google voided, once", async () => {
    const t = newPurchase();
    await buy({ purchaseToken: t, name: "V", email: "v@example.com", screen: screen() });
    const orderId = purchases.get(t)!.orderId!;
    voided = [{ orderId, purchaseToken: t }];
    const first = await billing.syncVoidedPlayPurchases();
    expect(first.ended).toHaveLength(1);
    expect((await tier.findGuidedByPaymentId(billing.playPaymentId(orderId)))?.status).not.toBe("active");
    expect((await billing.syncVoidedPlayPurchases()).ended).toHaveLength(0);
  });

  it("the sweep does nothing without the service account", async () => {
    expect(await billing.syncVoidedPlayPurchases({ env: {} })).toEqual({ configured: false, voided: 0, ended: [] });
  });
});
