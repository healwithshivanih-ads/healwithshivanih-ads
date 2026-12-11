/**
 * The Calm Gut store app's sign-in (course-signin.ts), end to end through
 * /api/app-course-signin on a temp plans folder, with the code email captured.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

const sent: { to: string; subject: string; text: string }[] = [];
vi.mock("nodemailer", () => ({
  default: { createTransport: () => ({ sendMail: async (m: { to: string; subject: string; text: string }) => void sent.push(m) }) },
}));
vi.mock("@/lib/fmdb/rate-limit", () => ({ allowDaily: async () => ({ ok: true }) }));
vi.mock("server-only", () => ({}));

let tmp: string;
const OLD = { ...process.env };
beforeAll(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), "course-signin-"));
  process.env.FMDB_PLANS_DIR = tmp;
  process.env.GMAIL_USER = "ops@example.test";
  process.env.GMAIL_APP_PASSWORD = "x";
  process.env.COURSE_DEVICE_LIMIT = "1";
  delete process.env.FLY_INTAKE_ONLY;
  delete process.env.COURSE_MAX_DEVICES;
  delete process.env.COURSE_REVIEW_EMAIL;
  delete process.env.COURSE_REVIEW_CODE;
});
afterAll(async () => {
  process.env = OLD;
  await fs.rm(tmp, { recursive: true, force: true });
});

const tier = await import("./guided-tier");
const dev = await import("./course-devices");
const signin = await import("./course-signin");
const { POST } = await import("@/app/api/app-course-signin/route");

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the route reads headers + json only
type AnyReq = any;
async function call(body: Record<string, unknown>, cookie: string | null = null) {
  const headers: Record<string, string> = { "x-forwarded-proto": "https" };
  if (cookie) headers.cookie = `${dev.COURSE_DEVICE_COOKIE}=${cookie}`;
  const res = await POST(new Request("http://x/api/app-course-signin", { method: "POST", headers, body: JSON.stringify(body) }) as AnyReq);
  const setCookie = res.headers.get("set-cookie") ?? "";
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, unknown>, setCookie };
}
const codeFrom = (text: string) => /is (\d{6})\./.exec(text)?.[1] ?? "";
function ymdDaysAgo(n: number): string {
  return tier.ymdInTz(new Date(Date.now() - n * 86_400_000), "Asia/Kolkata");
}
/** Move a place's start date (the enrolment clamps it to about today). */
async function setStart(subscriberId: string, ymd: string) {
  const f = path.join(tmp, "guided", subscriberId, "subscriber.yaml");
  await fs.writeFile(f, (await fs.readFile(f, "utf8")).replace(/^start_date: .*$/m, `start_date: '${ymd}'`));
}

let token = "";
let email = "";
beforeEach(async () => {
  sent.length = 0;
  email = `buyer.${Math.random().toString(36).slice(2, 8)}@example.com`;
  const { subscriber } = await tier.createGuidedSubscriber({
    product: "course",
    course: "calm-gut",
    display_name: "Priya Rao",
    email,
    phone: "",
    protocol_slug: "",
    payment_id: `pay_${Math.random().toString(36).slice(2)}`,
    amount_paisa: 249900,
    source: "web",
  });
  token = subscriber.app_token;
});

describe("store app sign-in", () => {
  it("a buyer gets a code by email and lands on their own course with both cookies", async () => {
    const s = await call({ action: "send", email: `  ${email.toUpperCase()} ` });
    expect(s.body.ok).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe(email);
    expect(sent[0].text).toContain("to sign in to Calm Gut");
    const v = await call({ action: "verify", email, code: codeFrom(sent[0].text) });
    expect(v.body).toMatchObject({ ok: true, url: `/app/${token}` });
    expect(v.setCookie).toContain(`${dev.COURSE_DEVICE_COOKIE}=`);
    expect(v.setCookie).toContain(`${signin.COURSE_HOME_COOKIE}=${token}`);
    expect(v.setCookie.toLowerCase()).toContain("httponly");
  });

  it("an email with no place gets the same answer and no email", async () => {
    const s = await call({ action: "send", email: "stranger@example.com" });
    expect(s.body).toEqual({ ok: true });
    expect(sent).toHaveLength(0);
    const v = await call({ action: "verify", email: "stranger@example.com", code: "123456" });
    expect(v.body.ok).toBe(false);
    expect(v.setCookie).toBe("");
  });

  it("a wrong code says how many tries are left and sets nothing", async () => {
    await call({ action: "send", email });
    const right = codeFrom(sent[0].text);
    const wrong = right === "000000" ? "000001" : "000000";
    const v = await call({ action: "verify", email, code: wrong });
    expect(v.body).toMatchObject({ ok: false, error: "wrong", triesLeft: 4 });
    expect(v.setCookie).toBe("");
  });

  it("a refunded place cannot sign in", async () => {
    const subs = await tier.listGuidedSubscribers();
    const sub = subs.find((x) => x.app_token === token)!;
    await tier.markGuidedRefunded(sub.subscriber_id);
    await call({ action: "send", email });
    expect(sent).toHaveLength(0);
  });

  it("a place whose year is over still signs in, and lands on its link (which says the year has ended)", async () => {
    const sub = (await tier.listGuidedSubscribers()).find((x) => x.app_token === token)!;
    await setStart(sub.subscriber_id, ymdDaysAgo(400));
    expect(tier.courseEndReason((await tier.listGuidedSubscribers()).find((x) => x.app_token === token))).toBe("year");
    await call({ action: "send", email });
    expect(sent).toHaveLength(1);
    const v = await call({ action: "verify", email, code: codeFrom(sent[0].text) });
    expect(v.body).toMatchObject({ ok: true, url: `/app/${token}` });
  });

  it("an open place wins over an ended one on the same email", async () => {
    const old = (await tier.listGuidedSubscribers()).find((x) => x.app_token === token)!;
    await setStart(old.subscriber_id, ymdDaysAgo(400));
    const { subscriber: fresh } = await tier.createGuidedSubscriber({
      product: "course",
      course: "calm-gut",
      display_name: "Priya Rao",
      email,
      phone: "",
      protocol_slug: "",
      payment_id: `gift-${Math.random().toString(36).slice(2)}`,
      amount_paisa: 0,
      reason: "gift",
      source: "web",
    });
    // Even when the ended record is the newer one, the open place is chosen.
    const f = path.join(tmp, "guided", old.subscriber_id, "subscriber.yaml");
    await fs.writeFile(f, (await fs.readFile(f, "utf8")).replace(/^created_at: .*$/m, "created_at: '2099-01-01T00:00:00.000Z'"));
    expect((await signin.findCourseBuyerByEmail(email))?.app_token).toBe(fresh.app_token);
  });

  it("the reviewers' demo login works only with both secrets set, and sends no email", async () => {
    const v0 = await call({ action: "verify", email, code: "424242" });
    expect(v0.body.ok).toBe(false);
    process.env.COURSE_REVIEW_EMAIL = email;
    process.env.COURSE_REVIEW_CODE = "424242";
    try {
      const s = await call({ action: "send", email });
      expect(s.body.ok).toBe(true);
      expect(sent).toHaveLength(0);
      expect((await call({ action: "verify", email, code: "424243" })).body.ok).toBe(false);
      const v = await call({ action: "verify", email, code: "424242" });
      expect(v.body).toMatchObject({ ok: true, url: `/app/${token}` });
    } finally {
      delete process.env.COURSE_REVIEW_EMAIL;
      delete process.env.COURSE_REVIEW_CODE;
    }
  });

  it("is off on the Mac unless the limit is switched on", async () => {
    delete process.env.COURSE_DEVICE_LIMIT;
    try {
      expect((await call({ action: "send", email })).status).toBe(404);
    } finally {
      process.env.COURSE_DEVICE_LIMIT = "1";
    }
  });
});

describe("course-signin helpers", () => {
  it("normalises emails and refuses junk", () => {
    expect(signin.normaliseEmail(" A@B.co ")).toBe("a@b.co");
    expect(signin.normaliseEmail("nope")).toBe("");
    expect(signin.normaliseEmail(42)).toBe("");
  });
  it("a review code must be exactly six digits to count", () => {
    const env = { COURSE_REVIEW_EMAIL: "r@x.co", COURSE_REVIEW_CODE: "12345" };
    expect(signin.isReviewLogin("r@x.co", "12345", env)).toBe(false);
    expect(signin.isReviewEmail("r@x.co", env)).toBe(false);
  });
});
