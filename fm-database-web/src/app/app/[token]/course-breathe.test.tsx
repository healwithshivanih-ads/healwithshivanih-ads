/**
 * Calm Gut slow breathing: the module is there for every course listener,
 * paces about six breaths a minute, says only the checked facts, and has
 * nothing to buy or join (the Play app may not point to outside payment).
 * Same harness as ochre-course.test.tsx (renderToStaticMarkup, no DOM).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { buildAppCourse } from "@/lib/fmdb/course-app";
import { CALM_GUT } from "@/lib/fmdb/courses";
import { emptyCourseRecord } from "@/lib/fmdb/course-store";
import { CALM_GUT_BREATHE } from "@/lib/fmdb/course-readings";
import { CourseProvider, CourseSessionsScreen, CourseTodayScreen } from "./ochre-course";
import { BREATH_COUNTS, CALM_GUT_PACE, CourseBreatheOverlay } from "./course-breathe";

const noop = () => {};

function wrap(node: React.ReactNode, todayUtc = "2026-12-15T06:00:00Z") {
  const c = buildAppCourse(CALM_GUT, "2026-12-08", emptyCourseRecord("calm-gut"), { tz: "Asia/Kolkata", now: new Date(todayUtc), only: true });
  return renderToStaticMarkup(
    <CourseProvider course={c} token={"t".repeat(32)} clientId="gd-0000000001">
      {node}
    </CourseProvider>,
  );
}

const overlay = () => wrap(<CourseBreatheOverlay onClose={noop} />);

describe("Calm Gut slow breathing is there any time", () => {
  it("Today has a slow-breathing row, every week", () => {
    for (const day of ["2026-12-08T06:00:00Z", "2027-02-10T06:00:00Z"]) {
      const html = wrap(<CourseTodayScreen openPlayer={noop} openLog={noop} openScore={noop} openBreathe={noop} />, day);
      expect(html).toContain(CALM_GUT_BREATHE.rowTitle);
    }
  });
  it("Sessions lists it under Any time", () => {
    const html = wrap(<CourseSessionsScreen openPlayer={noop} openBreathe={noop} />);
    const anyTime = html.slice(html.indexOf("Any time"));
    expect(anyTime).toContain(CALM_GUT_BREATHE.title);
  });
  it("the course app opens it as its own overlay", () => {
    const src = readFileSync(path.join(__dirname, "ochre-app.tsx"), "utf8");
    expect(src).toMatch(/overlay\.type === "course-breathe"[^\n]*<CourseBreatheOverlay/);
    expect(src.match(/openBreathe=\{\(\) => setOverlay\(\{ type: "course-breathe" \}\)\}/g)?.length).toBe(2);
  });
});

describe("the breathing screen", () => {
  it("paces about six breaths a minute, 4 s in and 6 s out, for 3 to 5 breaths", () => {
    const secs = CALM_GUT_PACE.reduce((s, p) => s + p.secs, 0);
    expect(CALM_GUT_PACE.map((p) => [p.action, p.secs])).toEqual([["expand", 4], ["shrink", 6]]);
    expect(60 / secs).toBe(6);
    expect([...BREATH_COUNTS]).toEqual([3, 4, 5]);
  });
  it("is a hold-to-breathe circle a keyboard and screen reader can use", () => {
    const html = overlay();
    expect(html).toMatch(/<button[^>]*class="cg-br-circle[^"]*"[^>]*aria-label="Hold to breathe in, let go to breathe out"/);
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain("0 of 3 breaths");
    expect(html).toContain('role="switch"'); // let the circle lead, for anyone who cannot hold
    const src = readFileSync(path.join(__dirname, "course-breathe.tsx"), "utf8");
    expect(src).toContain("onKeyDown");
    expect(src).toContain("navigator.vibrate");
    const css = readFileSync(path.join(__dirname, "..", "app.css"), "utf8");
    const reduced = css.slice(css.indexOf("Calm Gut slow breathing"));
    expect(reduced).toMatch(/prefers-reduced-motion: reduce[\s\S]*\.cg-br-core/);
    expect(reduced).not.toContain("Fraunces");
  });
  it("says the three checked facts and cites them", () => {
    const html = overlay();
    expect(html).toMatch(/vagus nerve is the main line between your gut and your brain/);
    expect(html).toMatch(/About 80% of its fibres/);
    expect(html).toMatch(/slower than 10 breaths a minute/);
    expect(html).toMatch(/People with IBS tend to have lower vagal activity/);
    for (const src of ["Bonaz", "Zaccaro", "Liu"]) expect(html).toContain(src);
  });
  it("claims nothing for the exercise, the app or the course", () => {
    const text = [CALM_GUT_BREATHE.intro, ...CALM_GUT_BREATHE.why, CALM_GUT_BREATHE.done, CALM_GUT_BREATHE.rowMeta].join(" ");
    expect(text).not.toMatch(/\b(cure|heal|treat|fix)/i);
    expect(text).not.toMatch(/\b(this|it|Calm Gut|the app)\b[^.]*\b(raises?|boosts?|improves?|increases?)\b[^.]*HRV/i);
    expect(text).not.toMatch(/eases?\b/i);
    expect(CALM_GUT_BREATHE.honest).toMatch(/isn't shown to change your HRV or your gut symptoms/);
  });
  it("has no buy, join or payment link, names no supplement and says people, not women", () => {
    const html = overlay();
    expect(html).not.toMatch(/<a\b/i);
    expect(html).not.toMatch(/href=/i);
    expect(html).not.toMatch(/\b(buy|join|price|pay|subscribe|upgrade|programme|checkout|whatsapp)\b|₹/i);
    expect(html).not.toMatch(/\bwomen\b/i);
    expect(html).not.toMatch(/supplement|probiotic|magnesium|capsule/i);
    expect(html).not.toMatch(/Shivani|Sequoya/);
  });
});
