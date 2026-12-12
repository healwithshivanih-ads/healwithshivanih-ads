/**
 * Calm Gut course focus (Shivani, 12 Dec 2026): "What bothers you most?"
 * "Acidity and heartburn" opens "Cool, calm chest" in week 2, the rest one
 * week later in the same order; every other answer keeps the standard order;
 * changing the answer never locks a session that is already open.
 */
import { describe, expect, it } from "vitest";
import {
  CALM_GUT,
  courseSchedule,
  focusOrder,
  getCourseTrack,
  isTrackUnlocked,
  openSessionCount,
  sanitizeCourseFocus,
  sessionOrder,
  trackUnlockYmd,
  withCourseFocus,
  type CourseFocusId,
  type CourseFocusState,
} from "./courses";
import { buildAppCourse } from "./course-app";
import { dueCourseReminders } from "./course-reminders";
import { emptyCourseRecord, type CourseRecord } from "./course-store";

const STANDARD = ["s1", "s2", "s3", "s4", "s5", "s6", "s7", "s8"];
const ACIDITY = ["s1", "s7", "s2", "s3", "s4", "s5", "s6", "s8"];
const ANSWERS: CourseFocusId[] = ["bloating", "acidity", "bowel", "stress"];
const START = "2026-12-08";

function ymdPlus(start: string, days: number): string {
  return new Date(Date.parse(`${start}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

function appCourse(focus: CourseFocusState | null, day: number) {
  const record: CourseRecord = { ...emptyCourseRecord("calm-gut"), focus };
  return buildAppCourse(CALM_GUT, START, record, { tz: "UTC", now: new Date(`${ymdPlus(START, day)}T12:00:00Z`), only: true });
}

function openSessions(focus: CourseFocusState | null, day: number): string[] {
  const s = courseSchedule(CALM_GUT, focus);
  return CALM_GUT.tracks.filter((t) => t.kind === "session" && isTrackUnlocked(t, day, s)).map((t) => t.id);
}

describe("the question (DRAFT wording)", () => {
  it("asks one question with the four answers, and only acidity moves a session", () => {
    expect(CALM_GUT.focus?.question).toBe("What bothers you most?");
    expect(CALM_GUT.focus?.options.map((o) => o.label)).toEqual([
      "Bloating and a tight belly",
      "Acidity and heartburn",
      "Loose stools, urgency or constipation",
      "A gut that reacts to stress",
    ]);
    expect(CALM_GUT.focus?.options.filter((o) => o.bringForward).map((o) => [o.id, o.bringForward])).toEqual([["acidity", "s7"]]);
    expect(getCourseTrack(CALM_GUT, "s7")!.title).toBe("Cool, calm chest");
  });

  it("says people, names no supplement and carries no buy or join link", () => {
    const all = JSON.stringify(CALM_GUT.focus).toLowerCase();
    for (const w of ["women", "woman", "supplement", "http", "buy", "join", "₹", "price"]) expect(all).not.toContain(w);
  });
});

describe("default order is unchanged", () => {
  it("no answer, and every answer but acidity, keeps sessions 1 to 8 in weeks 1 to 8", () => {
    expect(sessionOrder(CALM_GUT, null)).toEqual(STANDARD);
    for (const a of ["bloating", "bowel", "stress"] as const) {
      expect(focusOrder(CALM_GUT, a)).toEqual(STANDARD);
      expect(sessionOrder(CALM_GUT, withCourseFocus(CALM_GUT, null, a, 0, START))).toEqual(STANDARD);
    }
  });

  it("the app payload with no answer is the same as before the focus existed", () => {
    const c = appCourse(null, 10);
    const sessions = c.tracks.filter((t) => t.kind === "session");
    expect(sessions.map((t) => t.id)).toEqual(STANDARD);
    expect(sessions.map((t) => t.week)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(c.tracks.map((t) => t.id)).toEqual(CALM_GUT.tracks.map((t) => t.id));
    for (const t of c.tracks) expect(t.title).toBe(getCourseTrack(CALM_GUT, t.id)!.title);
    expect(sessions.filter((t) => t.unlocked).map((t) => t.id)).toEqual(["s1", "s2"]);
    expect(c.currentSessionId).toBe("s2");
    expect(sessions.find((t) => t.id === "s7")!.unlocksOn).toBe(ymdPlus(START, 42));
    expect(c.focus?.answer).toBeNull();
  });

  it("the unlock checks give the same answer with and without the standard schedule", () => {
    const std = courseSchedule(CALM_GUT, null);
    for (const t of CALM_GUT.tracks) {
      for (const day of [-1, 0, 6, 7, 13, 14, 41, 42, 48, 49, 80]) {
        expect(isTrackUnlocked(t, day, std), `${t.id} day ${day}`).toBe(isTrackUnlocked(t, day));
      }
      expect(trackUnlockYmd(t, START, std)).toBe(trackUnlockYmd(t, START));
    }
  });
});

describe("acidity puts 'Cool, calm chest' second", () => {
  const acidity = withCourseFocus(CALM_GUT, null, "acidity", 0, START);

  it("answered on day 0: session 7 opens in week 2, the rest one week later, same order", () => {
    expect(acidity).toEqual({ answer: "acidity", kept: ["s1"], set_on: START });
    expect(sessionOrder(CALM_GUT, acidity)).toEqual(ACIDITY);
    const s = courseSchedule(CALM_GUT, acidity);
    expect(ACIDITY.map((id) => s[id])).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    // Its intro opens with it.
    expect(s.r7).toBe(2);
    expect(s.r2).toBe(3);
  });

  it("answered before the start day works the same", () => {
    expect(sessionOrder(CALM_GUT, withCourseFocus(CALM_GUT, null, "acidity", -2, START))).toEqual(ACIDITY);
  });

  it("the app lists it second, opens it on day 7 and names the week-2 intro for it", () => {
    const c = appCourse(acidity, 7);
    const sessions = c.tracks.filter((t) => t.kind === "session");
    expect(sessions.map((t) => t.id)).toEqual(ACIDITY);
    expect(sessions.map((t) => t.week)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(sessions.filter((t) => t.unlocked).map((t) => t.title)).toEqual(["Calm belly", "Cool, calm chest"]);
    expect(c.currentSessionId).toBe("s7");
    expect(sessions.find((t) => t.id === "s2")!.unlocksOn).toBe(ymdPlus(START, 14));
    const r7 = c.tracks.find((t) => t.id === "r7")!;
    expect(r7).toMatchObject({ unlocked: true, week: 2, title: "Week 2 intro" });
    expect(c.tracks.find((t) => t.id === "r2")).toMatchObject({ unlocked: false, week: 3 });
    expect(c.focus?.answer).toBe("acidity");
    // Day 6: still only week 1.
    expect(appCourse(acidity, 6).tracks.filter((t) => t.kind === "session" && t.unlocked).map((t) => t.id)).toEqual(["s1"]);
  });

  it("the 'new session' reminder names their week-2 session", () => {
    const record: CourseRecord = { ...emptyCourseRecord("calm-gut"), focus: acidity };
    const due = (day: number) =>
      dueCourseReminders({ course: CALM_GUT, startYmd: START, record, fired: {}, todayYmd: ymdPlus(START, day), nowMin: 9 * 60 }).map((r) => r.body);
    expect(due(7)).toEqual(['Week 2 is open: "Cool, calm chest".']);
    expect(due(14)).toEqual(['Week 3 is open: "Turning down the volume".']);
    expect(due(49)).toEqual(['Week 8 is open: "Your calm gut, going forward".']);
  });
});

describe("changing the answer never locks a session that is already open", () => {
  it("acidity on day 10 (sessions 1 and 2 open): both stay, session 7 comes next", () => {
    const f = withCourseFocus(CALM_GUT, null, "acidity", 10, ymdPlus(START, 10));
    expect(f.kept).toEqual(["s1", "s2"]);
    expect(sessionOrder(CALM_GUT, f)).toEqual(["s1", "s2", "s7", "s3", "s4", "s5", "s6", "s8"]);
    expect(openSessions(f, 10)).toEqual(["s1", "s2"]);
  });

  it("acidity then bloating in week 2: session 7 stays open, the rest go back to their order", () => {
    const a = withCourseFocus(CALM_GUT, null, "acidity", 0, START);
    const b = withCourseFocus(CALM_GUT, a, "bloating", 8, ymdPlus(START, 8));
    expect(b.kept).toEqual(["s1", "s7"]);
    expect(openSessions(b, 8)).toEqual(["s1", "s7"]);
    expect(sessionOrder(CALM_GUT, b)).toEqual(["s1", "s7", "s2", "s3", "s4", "s5", "s6", "s8"]);
  });

  it("for every answer, every pair of change days and every later day, nothing open closes", () => {
    // Only week boundaries change what is open; test each side of every one.
    const DAYS = [-1, 0, 6, 7, 13, 14, 20, 21, 27, 28, 34, 35, 41, 42, 48, 49, 55, 56, 70];
    for (const first of ANSWERS) {
      for (const second of ANSWERS) {
        for (const d1 of DAYS) {
          const f1 = withCourseFocus(CALM_GUT, null, first, d1, START);
          for (const d2 of DAYS.filter((d) => d >= d1)) {
            const f2 = withCourseFocus(CALM_GUT, f1, second, d2, START);
            const openAtChange = openSessions(f1, d2);
            for (const day of DAYS.filter((d) => d >= d2)) {
              const after = openSessions(f2, day);
              const miss = openAtChange.filter((id) => !after.includes(id));
              if (miss.length) expect.fail(`${first}@${d1} → ${second}@${d2}: ${miss.join(",")} closed on day ${day}`);
              // Still one session a week: the count never jumps.
              if (after.length !== openSessionCount(CALM_GUT, day)) expect.fail(`${first}@${d1} → ${second}@${d2}: ${after.length} open on day ${day}`);
            }
          }
        }
      }
    }
  });

  it("a saved focus is cleaned when read back", () => {
    expect(sanitizeCourseFocus(CALM_GUT, { answer: "acidity", kept: ["s1", "s1", "s99", 3], set_on: START })).toEqual({
      answer: "acidity",
      kept: ["s1"],
      set_on: START,
    });
    expect(sanitizeCourseFocus(CALM_GUT, { answer: "nausea", kept: [] })).toBeNull();
    expect(sanitizeCourseFocus(CALM_GUT, "acidity")).toBeNull();
    expect(sanitizeCourseFocus(CALM_GUT, null)).toBeNull();
  });
});
