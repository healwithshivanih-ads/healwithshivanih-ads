/**
 * Calm Gut end to end on a temp plans folder: enrolment (route) → the app
 * payload → the listener's writes (route) → what a new phone reads back.
 * Plus the boundary that matters most: resolveAppToken keeps refusing a
 * course token, so no package write route can ever take a gd- id.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

vi.mock("@/lib/fmdb/rate-limit", () => ({ allowDaily: async () => ({ ok: true }) }));
vi.mock("server-only", () => ({}));
const mailSent: { to: string; subject: string }[] = [];
vi.mock("nodemailer", () => ({
  default: { createTransport: () => ({ sendMail: async (m: { to: string; subject: string }) => void mailSent.push(m) }) },
}));

let tmp: string;
let audioDir: string;
const OLD = { ...process.env };

beforeAll(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), "course-test-"));
  audioDir = await fs.mkdtemp(path.join(os.tmpdir(), "course-audio-"));
  process.env.FMDB_PLANS_DIR = tmp;
  process.env.GUIDED_ENROLL_SECRET = "enroll-secret";
  process.env.COURSE_AUDIO_DIR = audioDir;
  process.env.COURSE_AUDIO_SECRET = "audio-secret";
  delete process.env.COURSE_AUDIO_S3_BUCKET;
  delete process.env.GUIDED_APP_BASE_URL;
  await fs.mkdir(path.join(tmp, "clients"), { recursive: true });
  await fs.mkdir(path.join(tmp, "published"), { recursive: true });
  await fs.mkdir(path.join(audioDir, "calm-gut", "d3"), { recursive: true });
  await fs.writeFile(path.join(audioDir, "calm-gut", "d3", "s1-music.m4a"), Buffer.from("0123456789abcdef"));
});
afterAll(async () => {
  process.env = OLD;
  await fs.rm(tmp, { recursive: true, force: true });
  await fs.rm(audioDir, { recursive: true, force: true });
});

const store = await import("./course-store");
const tier = await import("./guided-tier");
const { POST: enroll } = await import("@/app/api/guided-enroll/route");
const { POST: deactivate } = await import("@/app/api/guided-enroll/deactivate/route");
const refundLib = await import("./course-refund");
const { POST: course } = await import("@/app/api/app-course/route");
const { GET: stream } = await import("@/app/api/app-course/stream/[ticket]/route");
const { loadClientAppData } = await import("./client-app");
const { resolveAppToken } = await import("@/lib/server-actions/letter-token");

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- routes only read headers/json/nextUrl
type AnyReq = any;

function enrollReq(body: Record<string, unknown>, secret = "enroll-secret") {
  const r = new Request("https://app.example.test/api/guided-enroll", {
    method: "POST",
    headers: { "x-guided-secret": secret, "x-forwarded-proto": "https", host: "app.example.test" },
    body: JSON.stringify(body),
  }) as AnyReq;
  r.nextUrl = new URL(r.url);
  return r;
}
async function call(body: Record<string, unknown>) {
  const res = await course(new Request("http://x/api/app-course", { method: "POST", body: JSON.stringify(body) }) as AnyReq);
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

function todayIst(): string {
  return tier.ymdInTz(new Date(), "Asia/Kolkata");
}

const CONTRACT = {
  product: "course",
  course: "calm-gut",
  name: "Asha Rao",
  email: "Asha@Example.com",
  phone: "+919800000000",
  payment_id: "pay_TEST123",
  amount_paise: 199900,
};

let token = "";
let subId = "";

describe("enrolment: POST /api/guided-enroll with product=course", () => {
  it("refuses without the shared secret", async () => {
    const res = await enroll(enrollReq({ ...CONTRACT, started_on: todayIst() }, "wrong"));
    expect(res.status).toBe(401);
  });

  it("refuses an unknown course", async () => {
    const res = await enroll(enrollReq({ ...CONTRACT, course: "calm-gut-course", started_on: todayIst() }));
    expect(res.status).toBe(400);
  });

  it("creates a course subscriber with no protocol, starting on the payment day", async () => {
    const res = await enroll(enrollReq({ ...CONTRACT, started_on: todayIst() }));
    const j = (await res.json()) as Record<string, unknown>;
    expect(res.status).toBe(200);
    expect(j.ok).toBe(true);
    expect(j.created).toBe(true);
    expect(j.product).toBe("course");
    expect(j.start_date).toBe(todayIst());
    expect(j.protocol_slug).toBe("");
    expect(j.courses).toEqual(["calm-gut"]);
    expect(typeof j.token).toBe("string");
    expect(j.token).toBe(j.app_token);
    // Absolute, so the welcome email link works.
    expect(j.app_url).toBe(`https://app.example.test/app/${j.token}`);
    token = j.token as string;
    subId = j.subscriber_id as string;
    const sub = await tier.resolveGuidedSubscriberByToken(token);
    expect(sub?.product).toBe("course");
    expect(sub?.amount_paisa).toBe(199900);
    expect(sub?.email).toBe("asha@example.com");
  });

  it("is idempotent on payment_id: a retry returns the same token", async () => {
    const res = await enroll(enrollReq({ ...CONTRACT, started_on: todayIst() }));
    const j = (await res.json()) as Record<string, unknown>;
    expect(j.created).toBe(false);
    expect(j.token).toBe(token);
    const dirs = await fs.readdir(path.join(tmp, "guided"));
    expect(dirs).toHaveLength(1);
  });

  it("ignores a started_on far from today (falls back to today)", () => {
    const now = new Date("2026-12-08T06:00:00Z");
    expect(tier.courseStartYmd("2026-12-08", now, "Asia/Kolkata")).toBe("2026-12-08");
    expect(tier.courseStartYmd("2026-12-06", now, "Asia/Kolkata")).toBe("2026-12-06");
    expect(tier.courseStartYmd("2025-01-01", now, "Asia/Kolkata")).toBe("2026-12-08");
    expect(tier.courseStartYmd("garbage", now, "Asia/Kolkata")).toBe("2026-12-08");
  });

  it("a free place (gift): no Razorpay id, amount 0, marked gift, starts today, idempotent on the key", async () => {
    const body = {
      product: "course",
      course: "calm-gut",
      name: "Beta Friend",
      email: "beta@example.com",
      phone: "",
      payment_id: "gift-6f1c2a9e-1111-4c3b-9d2e-0a1b2c3d4e5f",
      amount_paise: 0,
      reason: "gift",
    };
    const first = (await (await enroll(enrollReq(body))).json()) as Record<string, unknown>;
    expect(first.ok).toBe(true);
    expect(first.created).toBe(true);
    expect(first.reason).toBe("gift");
    expect(first.start_date).toBe(todayIst());
    const again = (await (await enroll(enrollReq(body))).json()) as Record<string, unknown>;
    expect(again.created).toBe(false);
    expect(again.token).toBe(first.token);
    const sub = await tier.resolveGuidedSubscriberByToken(first.token as string);
    expect(sub?.reason).toBe("gift");
    expect(sub?.amount_paisa).toBe(0);
    expect(sub?.payment_id).toBe(body.payment_id);
    // gift_key works as the field name too, and amount is forced to 0
    const viaKey = (await (
      await enroll(enrollReq({ ...body, payment_id: undefined, gift_key: "gift-aaaaaaaa-2222", amount_paise: 99900 }))
    ).json()) as Record<string, unknown>;
    expect(viaKey.ok).toBe(true);
    expect((await tier.resolveGuidedSubscriberByToken(viaKey.token as string))?.amount_paisa).toBe(0);
    // the app treats a gift buyer exactly like a paying one
    const data = await loadClientAppData(first.token as string);
    expect(data?.course?.only).toBe(true);
  });

  it("refuses a gift without a gift- key, a gift for the guided tier, and a paid call using a gift- key", async () => {
    const base = { product: "course", course: "calm-gut", email: "g@example.com", amount_paise: 0 };
    expect((await enroll(enrollReq({ ...base, reason: "gift", payment_id: "pay_X1" }))).status).toBe(400);
    expect((await enroll(enrollReq({ ...base, reason: "gift" }))).status).toBe(400);
    expect(
      (await enroll(enrollReq({ payment_id: "gift-bbbbbbbb-3333", reason: "gift", protocol_slug: "gut-reset", email: "g@example.com" }))).status,
    ).toBe(400);
    expect((await enroll(enrollReq({ ...base, payment_id: "gift-cccccccc-4444" }))).status).toBe(400);
  });

  it("the guided product still requires a known protocol", async () => {
    const res = await enroll(enrollReq({ payment_id: "pay_G1", email: "x@y.z", protocol_slug: "nope" }));
    expect(res.status).toBe(400);
  });
});

describe("a course buyer who later becomes a client keeps the course", () => {
  it("is not adopted by the guided→1:1 upgrade lookup", async () => {
    expect(await tier.findActiveGuidedByEmail("asha@example.com")).toBeNull();
  });
});

describe("the boundary: package write routes still refuse a course token", () => {
  it("resolveAppToken does not resolve it", async () => {
    const r = await resolveAppToken(token);
    expect(r.ok).toBe(false);
  });
});

describe("the app payload for a course-only buyer", () => {
  it("is the course: tier guided, course.only, week 1 open, the rest locked", async () => {
    const data = await loadClientAppData(token, { deviceTz: "Asia/Kolkata" });
    expect(data).not.toBeNull();
    expect(data!.tier).toBe("guided");
    expect(data!.course?.only).toBe(true);
    expect(data!.course?.day).toBe(0);
    expect(data!.course?.week).toBe(1);
    expect(data!.course?.currentSessionId).toBe("s1");
    const open = data!.course!.tracks.filter((t) => t.unlocked).map((t) => t.id);
    expect(open).toEqual(["s1", "daily", "daily-short", "night", "flare", "r1"]);
    expect(data!.course!.tracks.find((t) => t.id === "s2")!.unlocksLabel).toMatch(/^Opens /);
    expect(data!.course!.scoreDue).toBe(0);
    // No coach access, no plan surfaces.
    expect(data!.coach.whatsappNumber).toBe("");
    expect(data!.supplements).toEqual([]);
    expect(data!.guidedWeekly).toBeNull();
  });

  it("a refunded buyer's link stops working", async () => {
    const f = path.join(tmp, "guided", subId, "subscriber.yaml");
    const raw = await fs.readFile(f, "utf8");
    await fs.writeFile(f, raw.replace("status: active", "status: refunded"));
    expect(await loadClientAppData(token)).toBeNull();
    expect((await call({ token, action: "history" })).status).toBe(401);
    await fs.writeFile(f, raw);
  });
});

describe("a course place lasts a year (COURSE_ACCESS_MONTHS)", () => {
  function ymdMonthsAgo(months: number, extraDays = 0): string {
    const [y, m, d] = todayIst().split("-").map(Number);
    const t = new Date(Date.UTC(y, m - 1 - months, d) - extraDays * 86_400_000);
    return t.toISOString().slice(0, 10);
  }
  async function withStart(ymd: string, fn: () => Promise<void>) {
    const f = path.join(tmp, "guided", subId, "subscriber.yaml");
    const raw = await fs.readFile(f, "utf8");
    await fs.writeFile(f, raw.replace(/^start_date: .*$/m, `start_date: '${ymd}'`));
    try {
      await fn();
    } finally {
      await fs.writeFile(f, raw);
    }
  }

  it("on the last day of the year the course still opens", async () => {
    // Today is exactly 12 months after the start: the last open day.
    const start = ymdMonthsAgo(tier.COURSE_ACCESS_MONTHS);
    if (tier.courseAccessLastDay(start) !== todayIst()) return; // 29 Feb / month-end: covered by the unit test
    await withStart(start, async () => {
      expect(await loadClientAppData(token)).not.toBeNull();
      expect(await store.resolveCourseToken(token)).not.toBeNull();
      expect((await call({ token, action: "history" })).status).toBe(200);
    });
  });

  it("the day after, the link stops: no app payload, no course API", async () => {
    await withStart(ymdMonthsAgo(tier.COURSE_ACCESS_MONTHS, 1), async () => {
      expect(await loadClientAppData(token)).toBeNull();
      expect(await store.resolveCourseToken(token)).toBeNull();
      expect((await call({ token, action: "history" })).status).toBe(401);
      const sub = await tier.resolveGuidedSubscriberByToken(token);
      expect(tier.courseEndReason(sub)).toBe("year");
    });
  });
});

describe("POST /api/app-course", () => {
  beforeEach(() => {
    process.env.COURSE_AUDIO_DIR = audioDir;
  });

  it("refuses a bad token and unknown actions", async () => {
    expect((await call({ token: "x".repeat(32), action: "history" })).status).toBe(401);
    expect((await call({ token, action: "delete-everything" })).status).toBe(400);
  });

  it("gives a short-lived link for an open track, and none for a locked one", async () => {
    const ok = await call({ token, action: "audio", track: "s1", version: "music" });
    expect(ok.status).toBe(200);
    expect(String(ok.body.url)).toMatch(/^\/api\/app-course\/stream\//);
    const locked = await call({ token, action: "audio", track: "s2", version: "music" });
    expect(locked.status).toBe(403);
    expect((await call({ token, action: "audio", track: "nope" })).status).toBe(400);
  });

  it("an intro streams its voice file even if music is asked for, and never counts as a listen", async () => {
    const r1 = await call({ token, action: "audio", track: "r1", version: "music" });
    expect(r1.status).toBe(200);
    const ticket = String(r1.body.url).split("/").pop()!;
    const key = JSON.parse(Buffer.from(ticket.split(".")[0], "base64url").toString()).k;
    expect(key).toBe("calm-gut/d2/r1-voice.m4a");
    const hi = await call({ token, action: "audio", track: "r1", version: "voice", lang: "hi" });
    const hiTicket = String(hi.body.url).split("/").pop()!;
    expect(JSON.parse(Buffer.from(hiTicket.split(".")[0], "base64url").toString()).k).toBe("calm-gut/h1/r1-hi-voice.m4a");
    expect((await call({ token, action: "audio", track: "r2" })).status).toBe(403);
    const listen = await call({ token, action: "listen", track: "r1", version: "voice", date: todayIst() });
    expect(listen.body.counted).toBe(false);
    const rec = await store.readCourseRecord(subId, "calm-gut");
    expect(rec.listens.some((l) => l.track === "r1")).toBe(false);
  });

  it("the stream serves the file with Range, and refuses a forged ticket", async () => {
    const { body } = await call({ token, action: "audio", track: "s1", version: "music" });
    const ticket = String(body.url).split("/").pop()!;
    const full = await stream(new Request("http://x") as AnyReq, { params: Promise.resolve({ ticket }) });
    expect(full.status).toBe(200);
    expect(full.headers.get("accept-ranges")).toBe("bytes");
    expect(await full.text()).toBe("0123456789abcdef");
    const part = await stream(new Request("http://x", { headers: { range: "bytes=0-1" } }) as AnyReq, {
      params: Promise.resolve({ ticket }),
    });
    expect(part.status).toBe(206);
    expect(part.headers.get("content-range")).toBe("bytes 0-1/16");
    expect(await part.text()).toBe("01");
    const bad = await stream(new Request("http://x") as AnyReq, { params: Promise.resolve({ ticket: ticket.slice(0, -3) + "AAA" }) });
    expect(bad.status).toBe(403);
  });

  it("saves the daily log (cleaned) and reads it back", async () => {
    const today = todayIst();
    const r = await call({
      token,
      action: "log",
      date: today,
      bloating: 14,
      meals: "good",
      bowel: "explosive",
      stress: "3",
      sleep: "okay",
      note: "  dal at lunch\u0007  ",
      clientId: "cl-001",
    });
    expect(r.status).toBe(200);
    expect(r.body.day).toMatchObject({ bloating: 10, meals: "good", stress: 3, sleep: "okay", note: "dal at lunch" });
    expect((r.body.day as Record<string, unknown>).bowel).toBeUndefined();
    const file = JSON.parse(await fs.readFile(path.join(tmp, "guided", subId, "course-calm-gut.json"), "utf8"));
    expect(file.days[today].meals).toBe("good");
    // Nothing went under clients/.
    expect(await fs.readdir(path.join(tmp, "clients"))).toEqual([]);
  });

  it("a date far from today is filed under today", async () => {
    const r = await call({ token, action: "log", date: "2020-01-01", stress: 2 });
    expect(r.body.date).toBe(todayIst());
  });

  it("a listen ticks 'I listened today' and starts the streak", async () => {
    const r = await call({ token, action: "listen", track: "daily", version: "voice", date: todayIst() });
    expect(r.status).toBe(200);
    expect(r.body.streak).toBe(1);
    const data = await loadClientAppData(token);
    expect(data!.course!.history.days[todayIst()].listened).toBe(true);
    expect(data!.course!.tracks.find((t) => t.id === "daily")!.listened).toBe(true);
  });

  it("the symptom check needs all five answers, scores 0–50, one per checkpoint", async () => {
    expect((await call({ token, action: "score", answers: { bloating: 5 } })).status).toBe(400);
    const answers = { bloating: 7, pain: 5, bowel: 6, worry: 8, life: 4 };
    const r = await call({ token, action: "score", answers });
    expect(r.status).toBe(200);
    expect(r.body.week).toBe(0);
    expect(r.body.total).toBe(30);
    await call({ token, action: "score", answers: { ...answers, life: 0 } });
    const rec = await store.readCourseRecord(subId, "calm-gut");
    expect(rec.scores).toHaveLength(1);
    expect(rec.scores[0].total).toBe(26);
    const data = await loadClientAppData(token);
    expect(data!.course!.scoreDue).toBeNull();
  });

  it("saves the reminder choice", async () => {
    const r = await call({ token, action: "reminders", daily_time: "7:05", unlock: false });
    expect(r.body.reminders).toEqual({ daily_time: "07:05", unlock: false });
    const bad = await call({ token, action: "reminders", daily_time: "25:00" });
    expect(bad.body.reminders).toEqual({ daily_time: null, unlock: true });
  });

  it("history is what a new phone gets", async () => {
    const r = await call({ token, action: "history" });
    expect(r.status).toBe(200);
    expect(Object.keys(r.body.days as object)).toContain(todayIst());
    expect((r.body.scores as unknown[]).length).toBe(1);
  });

  it("says audio isn't ready when no storage is configured", async () => {
    delete process.env.COURSE_AUDIO_DIR;
    const r = await call({ token, action: "audio", track: "s1", version: "music" });
    expect(r.status).toBe(503);
  });
});

describe("store helpers", () => {
  it("streak counts back from today, with yesterday as a grace day", () => {
    const days = { "2026-12-08": { listened: true }, "2026-12-09": { listened: true }, "2026-12-11": { listened: true } };
    expect(store.listeningStreak(days, "2026-12-11")).toBe(1);
    expect(store.listeningStreak(days, "2026-12-10")).toBe(2);
    expect(store.listeningStreak(days, "2026-12-13")).toBe(0);
  });
  it("acceptLogDate allows tomorrow (time zones) and the past week only", () => {
    expect(store.acceptLogDate("2026-12-09", "2026-12-08")).toBe("2026-12-09");
    expect(store.acceptLogDate("2026-12-02", "2026-12-08")).toBe("2026-12-02");
    expect(store.acceptLogDate("2026-12-01", "2026-12-08")).toBe("2026-12-08");
    expect(store.acceptLogDate("2026-12-10", "2026-12-08")).toBe("2026-12-08");
  });
});

describe("refund: POST /api/guided-enroll/deactivate", () => {
  function deReq(body: Record<string, unknown>, secret = "enroll-secret") {
    return new Request("https://app.example.test/api/guided-enroll/deactivate", {
      method: "POST",
      headers: { "x-guided-secret": secret },
      body: JSON.stringify(body),
    }) as AnyReq;
  }
  async function newBuyer(payment_id: string, email: string) {
    const r = await enroll(enrollReq({ ...CONTRACT, payment_id, email, started_on: todayIst() }));
    return ((await r.json()) as Record<string, unknown>).token as string;
  }

  it("refuses without the secret, and without a key", async () => {
    expect((await deactivate(deReq({ payment_id: "pay_X" }, "wrong"))).status).toBe(401);
    expect((await deactivate(deReq({}))).status).toBe(400);
    expect((await deactivate(deReq({ payment_id: "pay_nobody" }))).status).toBe(404);
  });

  it("switches a buyer off by payment id: the app closes, the course API refuses, a repeat is harmless", async () => {
    const t = await newBuyer("pay_REFUND1", "refund1@example.com");
    expect(await loadClientAppData(t)).not.toBeNull();
    const r = await deactivate(deReq({ payment_id: "pay_REFUND1", reason: "7-day refund" }));
    const j = (await r.json()) as Record<string, unknown>;
    expect(r.status).toBe(200);
    expect(j.turned_off).toBe(1);
    expect(await loadClientAppData(t)).toBeNull();
    expect((await tier.resolveGuidedSubscriberByToken(t))?.status).toBe("refunded");
    expect((await call({ token: t, action: "history" })).status).toBe(401);
    const again = (await (await deactivate(deReq({ payment_id: "pay_REFUND1" }))).json()) as Record<string, unknown>;
    expect(again.turned_off).toBe(0);
  });

  it("works with a gift key, and by email (active course records only)", async () => {
    const g = await enroll(enrollReq({ ...CONTRACT, payment_id: "gift-refund-0000-1111", email: "gift.r@example.com", amount_paise: 0, reason: "gift" }));
    const gt = ((await g.json()) as Record<string, unknown>).token as string;
    expect((await deactivate(deReq({ gift_key: "gift-refund-0000-1111" }))).status).toBe(200);
    expect(await loadClientAppData(gt)).toBeNull();
    const t = await newBuyer("pay_REFUND2", "Refund2@Example.com");
    const r = (await (await deactivate(deReq({ email: "refund2@example.com" }))).json()) as Record<string, unknown>;
    expect(r.turned_off).toBe(1);
    expect(await loadClientAppData(t)).toBeNull();
  });
});

describe("in-app refund request (paid buyers, first 7 days)", () => {
  const realFetch = globalThis.fetch;
  let funnelCalls: { url: string; body: Record<string, unknown>; secret: string | null }[] = [];
  let funnelReply: { status: number; body: Record<string, unknown> } = { status: 200, body: { ok: true } };
  beforeAll(() => {
    process.env.CALM_GUT_REFUND_URL = "https://funnel.example.test/api/calm-gut/refund";
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      funnelCalls.push({ url, body: JSON.parse(String(init.body)), secret: (init.headers as Record<string, string>)["x-guided-secret"] });
      return new Response(JSON.stringify(funnelReply.body), { status: funnelReply.status });
    }) as typeof fetch;
  });
  afterAll(() => {
    globalThis.fetch = realFetch;
    delete process.env.CALM_GUT_REFUND_URL;
  });
  beforeEach(() => {
    funnelCalls = [];
    funnelReply = { status: 200, body: { ok: true } };
  });
  async function buyer(pid: string, extra: Record<string, unknown> = {}) {
    const r = await enroll(enrollReq({ ...CONTRACT, payment_id: pid, email: `${pid}@example.com`, started_on: todayIst(), ...extra }));
    const j = (await r.json()) as Record<string, unknown>;
    return { token: j.token as string, id: j.subscriber_id as string };
  }

  it("offers it to a paid buyer for 7 days, never to a gift", async () => {
    const b = await buyer("pay_RF_OFFER");
    const data = await loadClientAppData(b.token);
    expect(data!.course!.refund).toMatchObject({ eligible: true, amountLabel: "₹1,999", pendingSince: null });
    const g = await buyer("gift-rf-offer-0001", { reason: "gift", amount_paise: 0 });
    expect((await loadClientAppData(g.token))!.course!.refund).toBeNull();
    expect((await call({ token: g.token, action: "refund" })).status).toBe(403);
    const sub = (await tier.resolveGuidedSubscriberByToken(b.token))!;
    expect(refundLib.refundOffer(sub, new Date(Date.parse(sub.purchased_at) + 7 * 86_400_000 - 1000)).eligible).toBe(true);
    expect(refundLib.refundOffer(sub, new Date(Date.parse(sub.purchased_at) + 7 * 86_400_000 + 1000)).eligible).toBe(false);
  });

  it("funnel says ok: the funnel gets the payment id with the secret, and access ends once", async () => {
    const b = await buyer("pay_RF_OK");
    const r = await call({ token: b.token, action: "refund" });
    expect(r.body).toMatchObject({ ok: true, status: "refunded" });
    expect(funnelCalls).toHaveLength(1);
    expect(funnelCalls[0]).toMatchObject({ url: "https://funnel.example.test/api/calm-gut/refund", secret: "enroll-secret" });
    expect(funnelCalls[0].body).toMatchObject({ payment_id: "pay_RF_OK", course: "calm-gut" });
    expect(await loadClientAppData(b.token)).toBeNull();
    expect((await tier.resolveGuidedSubscriberByToken(b.token))?.status).toBe("refunded");
    // The funnel also calling deactivate is harmless.
    const again = (await (await deactivate(new Request("https://x/api/guided-enroll/deactivate", { method: "POST", headers: { "x-guided-secret": "enroll-secret" }, body: JSON.stringify({ payment_id: "pay_RF_OK" }) }) as AnyReq)).json()) as Record<string, unknown>;
    expect(again.turned_off).toBe(0);
  });

  it("funnel answers ok:false: noted, access stays, and NO email (the funnel already put a to-do on her phone)", async () => {
    process.env.GMAIL_USER = "ops@example.test";
    process.env.GMAIL_APP_PASSWORD = "x";
    mailSent.length = 0;
    funnelReply = { status: 409, body: { ok: false, reason: "pending_manual" } };
    const b = await buyer("pay_RF_FAIL");
    const r = await call({ token: b.token, action: "refund" });
    expect(r.body).toMatchObject({ ok: true, status: "pending" });
    const data = await loadClientAppData(b.token);
    expect(data).not.toBeNull();
    expect(data!.course!.refund!.pendingSince).toBeTruthy();
    expect((await tier.resolveGuidedSubscriberByToken(b.token))?.status).toBe("active");
    expect(mailSent).toHaveLength(0);
  });

  it("funnel says too_late: nothing pending, access unchanged, no email", async () => {
    process.env.GMAIL_USER = "ops@example.test";
    process.env.GMAIL_APP_PASSWORD = "x";
    mailSent.length = 0;
    funnelReply = { status: 409, body: { ok: false, reason: "too_late" } };
    const b = await buyer("pay_RF_LATE");
    expect((await call({ token: b.token, action: "refund" })).body).toMatchObject({ ok: true, status: "too_late" });
    const sub = await tier.resolveGuidedSubscriberByToken(b.token);
    expect(sub?.status).toBe("active");
    expect(sub?.refund_requested_at).toBeUndefined();
    expect(mailSent).toHaveLength(0);
    delete process.env.GMAIL_USER;
    delete process.env.GMAIL_APP_PASSWORD;
  });

  it("a 5xx from the funnel counts as unreachable: pending, and one email", async () => {
    process.env.GMAIL_USER = "ops@example.test";
    process.env.GMAIL_APP_PASSWORD = "x";
    mailSent.length = 0;
    funnelReply = { status: 503, body: { ok: false, error: "down" } };
    const b = await buyer("pay_RF_503");
    expect((await call({ token: b.token, action: "refund" })).body).toMatchObject({ ok: true, status: "pending" });
    expect(mailSent).toHaveLength(1);
    delete process.env.GMAIL_USER;
    delete process.env.GMAIL_APP_PASSWORD;
  });

  it("funnel unreachable: noted, access stays, Shivani is emailed once", async () => {
    process.env.GMAIL_USER = "ops@example.test";
    process.env.GMAIL_APP_PASSWORD = "x";
    mailSent.length = 0;
    const saved = globalThis.fetch;
    globalThis.fetch = (async () => {
      throw new Error("ECONNREFUSED");
    }) as typeof fetch;
    try {
      const b = await buyer("pay_RF_DOWN");
      expect((await call({ token: b.token, action: "refund" })).body).toMatchObject({ ok: true, status: "pending" });
      expect(mailSent).toHaveLength(1);
      expect(mailSent[0].subject).toMatch(/refund to do by hand/i);
      await call({ token: b.token, action: "refund" }); // a second tap: no second email
      expect(mailSent).toHaveLength(1);
      expect((await tier.resolveGuidedSubscriberByToken(b.token))?.status).toBe("active");
    } finally {
      globalThis.fetch = saved;
      delete process.env.GMAIL_USER;
      delete process.env.GMAIL_APP_PASSWORD;
    }
  });

  it("reached = the funnel answered with JSON; an HTML error page or no answer is not reached", async () => {
    const sub = (await tier.resolveGuidedSubscriberByToken((await buyer("pay_RF_REACH")).token))!;
    const env = { CALM_GUT_REFUND_URL: "https://f.test/r", GUIDED_ENROLL_SECRET: "s" };
    const answer = (status: number, body: string) => (async () => new Response(body, { status })) as unknown as typeof fetch;
    expect(await refundLib.requestFunnelRefund(sub, { env, fetchImpl: answer(200, '{"ok":true}') })).toEqual({ ok: true });
    expect(await refundLib.requestFunnelRefund(sub, { env, fetchImpl: answer(409, '{"ok":false,"reason":"in_progress"}') })).toMatchObject({ ok: false, reached: true, reason: "in_progress" });
    expect(await refundLib.requestFunnelRefund(sub, { env, fetchImpl: answer(503, '{"ok":false}') })).toMatchObject({ ok: false, reached: false });
    // Only the one shared secret signs the call.
    let sentSecret = "";
    await refundLib.requestFunnelRefund(sub, {
      env: { ...env, COURSE_REFUND_SECRET: "other" },
      fetchImpl: (async (_u: string, init: RequestInit) => {
        sentSecret = (init.headers as Record<string, string>)["x-guided-secret"];
        return new Response('{"ok":true}');
      }) as unknown as typeof fetch,
    });
    expect(sentSecret).toBe("s");
    // The funnel's reason picks the words.
    expect(refundLib.refundOutcome({ ok: false, why: "", reached: true, reason: "too_late" })).toBe("too_late");
    expect(refundLib.refundOutcome({ ok: false, why: "", reached: true, reason: "gift" })).toBe("not_refundable");
    expect(refundLib.refundOutcome({ ok: false, why: "", reached: true, reason: "pending_manual" })).toBe("pending");
    expect(refundLib.refundOutcome({ ok: false, why: "", reached: true, reason: "something_new" })).toBe("pending");
    expect(await refundLib.requestFunnelRefund(sub, { env, fetchImpl: answer(502, "<html>Bad gateway</html>") })).toMatchObject({ ok: false, reached: false });
    expect(await refundLib.requestFunnelRefund(sub, { env: {} })).toMatchObject({ ok: false, reached: false });
  });

  it("formats rupees", () => {
    expect(refundLib.rupees(199900)).toBe("₹1,999");
    expect(refundLib.rupees(249950)).toBe("₹2,499.50");
  });
});
