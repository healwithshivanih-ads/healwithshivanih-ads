/**
 * Calm Gut "What bothers you most?" on the buyer's screens (course-focus.tsx).
 * Same harness as ochre-course.test.tsx (renderToStaticMarkup, no DOM).
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { buildAppCourse } from "@/lib/fmdb/course-app";
import { CALM_GUT, withCourseFocus } from "@/lib/fmdb/courses";
import { emptyCourseRecord } from "@/lib/fmdb/course-store";
import { CourseHelpScreen, CourseProvider, CourseSessionsScreen, CourseTodayScreen } from "./ochre-course";

const noop = () => {};
const START = "2026-12-08";

function course(todayUtc: string, answer: "acidity" | "bloating" | null) {
  const rec = emptyCourseRecord("calm-gut");
  if (answer) rec.focus = withCourseFocus(CALM_GUT, null, answer, 0, START);
  return buildAppCourse(CALM_GUT, START, rec, { tz: "Asia/Kolkata", now: new Date(todayUtc), only: true });
}

function wrap(c: ReturnType<typeof course>, node: React.ReactNode) {
  return renderToStaticMarkup(
    <CourseProvider course={c} token={"t".repeat(32)} clientId="gd-0000000001">
      {node}
    </CourseProvider>,
  );
}

const today = (c: ReturnType<typeof course>) => wrap(c, <CourseTodayScreen openPlayer={noop} openLog={noop} openScore={noop} openBreathe={noop} goTab={noop} />);

describe("asked on Today until answered", () => {
  it("day 0, no answer: the question and its four answers, alongside session 1", () => {
    const html = today(course("2026-12-08T06:00:00Z", null));
    expect(html).toContain('data-testid="course-focus-ask"');
    expect(html).toContain("What bothers you most?");
    for (const l of ["Bloating and a tight belly", "Acidity and heartburn", "Loose stools, urgency or constipation", "A gut that reacts to stress"]) {
      expect(html).toContain(l);
    }
    expect(html).toContain("Calm belly");
  });

  it("once answered it leaves Today and sits on Help, with the answer ticked", () => {
    const c = course("2026-12-08T06:00:00Z", "acidity");
    expect(today(c)).not.toContain("course-focus-ask");
    const help = wrap(c, <CourseHelpScreen />);
    expect(help).toContain('data-testid="course-focus-change"');
    expect(help).toMatch(/aria-checked="true"[^>]*>.*Acidity and heartburn/);
    expect(help).toContain("Sessions already open stay open");
  });

  it("Help does not ask before it is answered, and nothing shows once every session is open", () => {
    expect(wrap(course("2026-12-08T06:00:00Z", null), <CourseHelpScreen />)).not.toContain("course-focus-change");
    expect(today(course("2027-02-10T06:00:00Z", null))).not.toContain("course-focus-ask");
    expect(wrap(course("2027-02-10T06:00:00Z", "acidity"), <CourseHelpScreen />)).not.toContain("course-focus-change");
  });
});

describe("the screens follow the order", () => {
  it("acidity, week 2: Today's session is 'Cool, calm chest', next is 'Turning down the volume'", () => {
    const html = today(course("2026-12-15T06:00:00Z", "acidity"));
    expect(html).toContain("Cool, calm chest");
    expect(html).toContain("Next, Turning down the volume, opens");
  });

  it("acidity: the Sessions list shows 'Cool, calm chest' as week 2", () => {
    const html = wrap(course("2026-12-08T06:00:00Z", "acidity"), <CourseSessionsScreen openPlayer={noop} openBreathe={noop} />);
    const titles = [...html.matchAll(/<span class="cg-k">Week (\d)<\/span><span class="cg-t">([^<]+)<\/span>/g)].map((m) => `${m[1]} ${m[2]}`);
    expect(titles.slice(0, 3)).toEqual(["1 Calm belly", "2 Cool, calm chest", "3 Turning down the volume"]);
  });

  it("any other answer keeps the standard list", () => {
    const html = wrap(course("2026-12-08T06:00:00Z", "bloating"), <CourseSessionsScreen openPlayer={noop} openBreathe={noop} />);
    const titles = [...html.matchAll(/<span class="cg-k">Week (\d)<\/span><span class="cg-t">([^<]+)<\/span>/g)].map((m) => `${m[1]} ${m[2]}`);
    expect(titles.slice(0, 3)).toEqual(["1 Calm belly", "2 Turning down the volume", "3 The river"]);
    expect(titles[6]).toBe("7 Cool, calm chest");
  });
});
