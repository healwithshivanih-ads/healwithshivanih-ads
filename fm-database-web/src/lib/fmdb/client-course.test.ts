/**
 * Calm Gut inside a programme client's own app (client.yaml#courses):
 * the switch's rules, the course API on a client's app link, and where the
 * client's listening data is saved.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

vi.mock("@/lib/fmdb/rate-limit", () => ({ allowDaily: async () => ({ ok: true }) }));
vi.mock("server-only", () => ({}));

let tmp: string;
let audioDir: string;
const OLD = { ...process.env };
const TOKEN_ON = "a".repeat(32);
const TOKEN_OFF = "b".repeat(32);
const TOKEN_OLD = "c".repeat(32);
const TOKEN_ACID = "d".repeat(32);
const TOKEN_LATE = "e".repeat(32);

function ymdDaysAgo(n: number): string {
  return new Date(Date.now() - n * 86_400_000).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
}

beforeAll(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), "client-course-"));
  audioDir = await fs.mkdtemp(path.join(os.tmpdir(), "client-course-audio-"));
  process.env.FMDB_PLANS_DIR = tmp;
  process.env.COURSE_AUDIO_DIR = audioDir;
  process.env.COURSE_AUDIO_SECRET = "audio-secret";
  delete process.env.COURSE_AUDIO_S3_BUCKET;
  delete process.env.FLY_INTAKE_ONLY;
  process.env.COURSE_DEVICE_LIMIT = "1"; // a client must not need a registered phone
  // s1 and s7 are rev d3 (12 Dec), s2 still d2: the focus tests stream s7 as the second session.
  await fs.mkdir(path.join(audioDir, "calm-gut", "d3"), { recursive: true });
  for (const s of ["s1", "s7"]) {
    await fs.writeFile(path.join(audioDir, "calm-gut", "d3", `${s}-music.m4a`), Buffer.from("0123456789abcdef"));
  }
  await fs.mkdir(path.join(audioDir, "calm-gut", "d2"), { recursive: true });
  await fs.writeFile(path.join(audioDir, "calm-gut", "d2", "s2-music.m4a"), Buffer.from("0123456789abcdef"));
  await fs.mkdir(path.join(tmp, "guided"), { recursive: true });
  for (const [id, token, courses] of [
    ["cl-on", TOKEN_ON, `courses:\n- slug: calm-gut\n  started_on: '${ymdDaysAgo(2)}'\n`],
    ["cl-off", TOKEN_OFF, ""],
    // Given the course inside their programme two years ago: a buyer's year
    // limit (COURSE_ACCESS_MONTHS) never applies to a programme client.
    ["cl-old", TOKEN_OLD, `courses:\n- slug: calm-gut\n  started_on: '${ymdDaysAgo(730)}'\n`],
    // Course focus: answered acidity on day 0, now on day 7 (week 2).
    ["cl-acid", TOKEN_ACID, `courses:\n- slug: calm-gut\n  started_on: '${ymdDaysAgo(7)}'\n`],
    // Course focus: no answer yet, now on day 8 (sessions 1 and 2 open).
    ["cl-late", TOKEN_LATE, `courses:\n- slug: calm-gut\n  started_on: '${ymdDaysAgo(8)}'\n`],
  ] as const) {
    await fs.mkdir(path.join(tmp, "clients", id), { recursive: true });
    await fs.writeFile(
      path.join(tmp, "clients", id, "client.yaml"),
      `client_id: ${id}\napp_token: ${token}\napp_shell: v2\ntimezone: Asia/Kolkata\n${courses}`,
    );
  }
  await fs.writeFile(
    path.join(tmp, "clients", "cl-acid", "course-calm-gut.json"),
    JSON.stringify({ course: "calm-gut", focus: { answer: "acidity", kept: ["s1"], set_on: ymdDaysAgo(7) } }),
  );
});
afterAll(async () => {
  process.env = OLD;
  await fs.rm(tmp, { recursive: true, force: true });
  await fs.rm(audioDir, { recursive: true, force: true });
});

const lib = await import("./client-courses");
const store = await import("./course-store");
const { POST: course } = await import("@/app/api/app-course/route");

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the route only reads headers/json
type AnyReq = any;
async function call(body: Record<string, unknown>) {
  const res = await course(new Request("http://x/api/app-course", { method: "POST", body: JSON.stringify(body) }) as AnyReq);
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

describe("client.yaml#courses", () => {
  it("keeps known courses with a real date, once each", () => {
    expect(
      lib.clientCourses({
        courses: [
          { slug: "calm-gut", started_on: "2026-11-22" },
          { slug: "calm-gut", started_on: "2026-12-01" },
          { slug: "no-such-course", started_on: "2026-11-22" },
          { slug: "calm-gut" },
          "junk",
        ],
      }),
    ).toEqual([{ slug: "calm-gut", started_on: "2026-11-22" }]);
    expect(lib.clientCourses({})).toEqual([]);
    expect(lib.clientCourses(null)).toEqual([]);
  });

  it("turning on starts today, pressing it again never restarts week 1, off removes it", () => {
    const on = lib.withClientCourse({}, "calm-gut", true, "2026-11-22");
    expect(on).toEqual([{ slug: "calm-gut", started_on: "2026-11-22" }]);
    expect(lib.withClientCourse({ courses: on }, "calm-gut", true, "2026-12-09")).toEqual(on);
    expect(lib.withClientCourse({ courses: on }, "calm-gut", false, "2026-12-09")).toEqual([]);
  });
});

describe("the course API on a client's own app link", () => {
  it("works for a client with the course on, and refuses one without it", async () => {
    const ok = await call({ token: TOKEN_ON, action: "audio", track: "s1", version: "music" });
    expect(ok.status).toBe(200);
    expect(String(ok.body.url)).toContain("/api/app-course/stream/");
    const off = await call({ token: TOKEN_OFF, action: "audio", track: "s1", version: "music" });
    expect(off.status).toBe(401);
  });

  it("a programme client is not held to a buyer's one-year place", async () => {
    const listener = await store.resolveCourseToken(TOKEN_OLD, "calm-gut");
    expect(listener?.kind).toBe("client");
    const r = await call({ token: TOKEN_OLD, action: "audio", track: "s1", version: "music" });
    expect(r.status).toBe(200);
  });

  it("week 2 is still locked two days in", async () => {
    const r = await call({ token: TOKEN_ON, action: "audio", track: "s2", version: "music" });
    expect(r.status).toBe(403);
  });

  it("saves the client's listening under clients/<id>/, never under guided/", async () => {
    const today = ymdDaysAgo(0);
    const r = await call({ token: TOKEN_ON, action: "listen", track: "s1", version: "music", date: today });
    expect(r.status).toBe(200);
    const saved = JSON.parse(await fs.readFile(path.join(tmp, "clients", "cl-on", "course-calm-gut.json"), "utf-8"));
    expect(saved.days[today].listened).toBe(true);
    expect(await fs.readdir(path.join(tmp, "guided"))).toEqual([]);
    const score = await call({ token: TOKEN_ON, action: "score", answers: { bloating: 5, pain: 4, bowel: 3, worry: 6, life: 2 } });
    expect(score.status).toBe(200);
    const h = await call({ token: TOKEN_ON, action: "history" });
    expect((h.body.scores as unknown[]).length).toBe(1);
  });

  it("phones, reminders, push and refunds belong to a buyer's link only", async () => {
    for (const action of ["device-claim", "device-code", "device-verify", "reminders", "push", "refund"]) {
      const r = await call({ token: TOKEN_ON, action });
      expect(r.status, action).toBe(403);
    }
  });

  it("course focus: an acidity answer opens 'Cool, calm chest' in week 2, and the audio link follows it", async () => {
    const s7 = await call({ token: TOKEN_ACID, action: "audio", track: "s7", version: "music" });
    expect(s7.status).toBe(200);
    const s2 = await call({ token: TOKEN_ACID, action: "audio", track: "s2", version: "music" });
    expect(s2.status).toBe(403);
    // Someone with no answer on the same day gets the standard week 2.
    expect((await call({ token: TOKEN_LATE, action: "audio", track: "s2", version: "music" })).status).toBe(200);
    expect((await call({ token: TOKEN_LATE, action: "audio", track: "s7", version: "music" })).status).toBe(403);
  });

  it("course focus: answering late never locks an open session, and is saved in the client's course record", async () => {
    const bad = await call({ token: TOKEN_LATE, action: "focus", answer: "nausea" });
    expect(bad.status).toBe(400);
    const r = await call({ token: TOKEN_LATE, action: "focus", answer: "acidity" });
    expect(r.status).toBe(200);
    expect(r.body.focus).toMatchObject({ answer: "acidity", kept: ["s1", "s2"] });
    // Session 2 was open: it stays open. Session 7 comes next week, not now.
    expect((await call({ token: TOKEN_LATE, action: "audio", track: "s2", version: "music" })).status).toBe(200);
    expect((await call({ token: TOKEN_LATE, action: "audio", track: "s7", version: "music" })).status).toBe(403);
    const saved = JSON.parse(await fs.readFile(path.join(tmp, "clients", "cl-late", "course-calm-gut.json"), "utf-8"));
    expect(saved.focus.answer).toBe("acidity");
    // Read back through the store, the record carries it to the app.
    expect((await store.readCourseRecord("client:cl-late", "calm-gut")).focus?.answer).toBe("acidity");
  });

  it("an owner id can never point outside its folder", () => {
    expect(() => store.ownerDir("client:../x")).toThrow();
    expect(() => store.ownerDir("../gd-x")).toThrow();
    expect(store.ownerDir("client:cl-on")).toBe(path.join(tmp, "clients", "cl-on"));
  });
});
