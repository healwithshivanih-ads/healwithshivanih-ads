/**
 * Play sales and refunds reach ochre-funnel (play-sale-notify.ts): the body,
 * the secret header, retries, and which places the daily sweep re-sends.
 */
import { describe, expect, it } from "vitest";
import type { GuidedSubscriber } from "./guided-tier";
import { notifyPlaySale, playSaleBody, playSalesToResend, resendRecentPlaySales } from "./play-sale-notify";

const ENV = { CALM_GUT_PLAY_SALE_URL: "https://funnel.test/api/calm-gut/play-sale", CALM_GUT_PLAY_SALE_SECRET: "s3cret" };
const NOW = new Date("2026-12-12T06:40:00Z");

function sub(over: Partial<GuidedSubscriber> = {}): GuidedSubscriber {
  return {
    subscriber_id: "gs-1",
    product: "course",
    courses: ["calm-gut"],
    display_name: "Asha Rao",
    email: "asha@example.com",
    phone: "9800000000",
    app_token: "tok123",
    protocol_slug: "",
    dietary_preference: "",
    extra_protocols: [],
    start_date: "2026-12-10",
    payment_id: "play-GPA.1234-5678-9012-34567",
    amount_paisa: 299_900,
    source: "play",
    status: "active",
    timezone: "Asia/Kolkata",
    purchased_at: "2026-12-10T05:00:00.000Z",
    created_at: "2026-12-10T05:00:00.000Z",
    updated_at: "2026-12-10T05:00:00.000Z",
    version: 1,
    ...over,
  };
}

function fakeFetch(replies: Array<{ status: number; body?: unknown } | Error>) {
  const calls: { url: string; init: RequestInit }[] = [];
  const impl = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const r = replies[Math.min(calls.length - 1, replies.length - 1)];
    if (r instanceof Error) throw r;
    return new Response(JSON.stringify(r.body ?? {}), { status: r.status });
  }) as unknown as typeof fetch;
  return { impl, calls };
}

describe("playSaleBody", () => {
  it("carries the buyer, an absolute app link and the amount", () => {
    const b = playSaleBody("sale", sub(), { GUIDED_APP_BASE_URL: "https://intake.example/" });
    expect(b).toMatchObject({
      kind: "sale",
      payment_id: "play-GPA.1234-5678-9012-34567",
      email: "asha@example.com",
      amount_paise: 299_900,
      test: false,
      app_url: "https://intake.example/app/tok123",
      started_on: "2026-12-10",
      occurred_at: "2026-12-10T05:00:00.000Z",
    });
  });
  it("marks a licence tester's free purchase as a test", () => {
    expect(playSaleBody("sale", sub({ amount_paisa: 0 }), {}).test).toBe(true);
  });
  it("dates a refund by when access ended", () => {
    const b = playSaleBody("refund", sub({ status: "refunded", refunded_at: "2026-12-11T01:00:00.000Z" }), {});
    expect(b.occurred_at).toBe("2026-12-11T01:00:00.000Z");
    expect(b.app_url).toBe("https://intake.theochretree.com/app/tok123");
  });
});

describe("notifyPlaySale", () => {
  it("does nothing when unconfigured", async () => {
    const f = fakeFetch([{ status: 200, body: { ok: true } }]);
    expect(await notifyPlaySale("sale", sub(), { env: {}, fetchImpl: f.impl })).toEqual({ ok: false, why: "not configured" });
    expect(f.calls).toHaveLength(0);
  });
  it("never sends a website purchase", async () => {
    const f = fakeFetch([{ status: 200, body: { ok: true } }]);
    const r = await notifyPlaySale("sale", sub({ source: "web", payment_id: "pay_abc" }), { env: ENV, fetchImpl: f.impl });
    expect(r.ok).toBe(false);
    expect(f.calls).toHaveLength(0);
  });
  it("posts with the secret header", async () => {
    const f = fakeFetch([{ status: 200, body: { ok: true } }]);
    expect(await notifyPlaySale("sale", sub(), { env: ENV, fetchImpl: f.impl })).toEqual({ ok: true });
    expect(f.calls[0].url).toBe(ENV.CALM_GUT_PLAY_SALE_URL);
    expect((f.calls[0].init.headers as Record<string, string>)["x-play-sale-secret"]).toBe("s3cret");
    expect(JSON.parse(String(f.calls[0].init.body)).kind).toBe("sale");
  });
  it("retries a network failure or 5xx, never throws", async () => {
    const f = fakeFetch([new Error("ECONNRESET"), { status: 200, body: { ok: true } }]);
    expect(await notifyPlaySale("sale", sub(), { env: ENV, fetchImpl: f.impl })).toEqual({ ok: true });
    const g = fakeFetch([{ status: 502 }]);
    const r = await notifyPlaySale("sale", sub(), { env: ENV, fetchImpl: g.impl });
    expect(r.ok).toBe(false);
    expect(g.calls).toHaveLength(2);
  });
  it("does not retry a 4xx", async () => {
    const f = fakeFetch([{ status: 401, body: { ok: false, error: "unauthorised" } }]);
    const r = await notifyPlaySale("sale", sub(), { env: ENV, fetchImpl: f.impl });
    expect(r).toEqual({ ok: false, why: "HTTP 401: unauthorised" });
    expect(f.calls).toHaveLength(1);
  });
});

describe("the daily re-send", () => {
  it("picks recent Play sales and recent Play refunds only", () => {
    const picked = playSalesToResend(
      [
        sub({ subscriber_id: "new" }),
        sub({ subscriber_id: "old", purchased_at: "2026-11-01T00:00:00.000Z" }),
        sub({ subscriber_id: "web", source: "web", payment_id: "pay_x" }),
        sub({ subscriber_id: "gift", source: "web", payment_id: "gift-1" }),
        sub({ subscriber_id: "guided", product: "guided" }),
        sub({
          subscriber_id: "refunded-old-sale",
          purchased_at: "2026-11-20T00:00:00.000Z",
          status: "refunded",
          refunded_at: "2026-11-21T00:00:00.000Z",
        }),
        sub({ subscriber_id: "refund-too-old", purchased_at: "2026-10-01T00:00:00.000Z", status: "refunded", refunded_at: "2026-10-02T00:00:00.000Z" }),
      ],
      NOW,
    ).map((x) => `${x.kind}:${x.sub.subscriber_id}`);
    expect(picked).toEqual(["sale:new", "refund:refunded-old-sale"]);
  });
  it("counts what went and what failed", async () => {
    const f = fakeFetch([{ status: 200, body: { ok: true } }, { status: 500 }]);
    const r = await resendRecentPlaySales([sub({ subscriber_id: "a" }), sub({ subscriber_id: "b" })], {
      env: ENV,
      now: NOW,
      fetchImpl: f.impl,
    });
    expect(r).toEqual({ configured: true, sent: 1, failed: 1 });
  });
  it("is a no-op when unconfigured", async () => {
    expect(await resendRecentPlaySales([sub()], { env: {}, now: NOW })).toEqual({ configured: false, sent: 0, failed: 0 });
  });
});
