/**
 * A Calm Gut place lasts a year (decided 11 Dec 2026, "yours for a year"):
 * the one constant, the cut-off day in IST, and the screen shown after it.
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import {
  COURSE_ACCESS_MONTHS,
  COURSE_ACCESS_TZ,
  courseAccessEnded,
  courseAccessLastDay,
  courseEndReason,
  courseLastDay,
  PILOT_ACCESS_WEEKS,
  pilotAccessLastDay,
} from "./guided-tier";
import { CourseEndedScreen, courseEndDateLabel } from "@/app/app/[token]/course-ended";

const buyer = (start_date: string) => ({ product: "course" as const, status: "active" as const, start_date });

describe("the length of a course place", () => {
  it("is twelve months, counted in India time", () => {
    expect(COURSE_ACCESS_MONTHS).toBe(12);
    expect(COURSE_ACCESS_TZ).toBe("Asia/Kolkata");
  });

  it("the last open day is the same date a year on, kept inside short months", () => {
    expect(courseAccessLastDay("2026-12-11")).toBe("2027-12-11");
    expect(courseAccessLastDay("2027-01-31")).toBe("2028-01-31");
    expect(courseAccessLastDay("2028-02-29")).toBe("2029-02-28");
    expect(courseAccessLastDay("")).toBeNull();
    expect(courseAccessLastDay("11-12-2026")).toBeNull();
  });
});

describe("the cut-off day (start 11 Dec 2026)", () => {
  const sub = buyer("2026-12-11");
  it("is open all of 11 Dec 2027 in India, up to 23:59:59 IST", () => {
    expect(courseAccessEnded(sub, new Date("2027-12-11T00:00:00+05:30"))).toBe(false);
    expect(courseAccessEnded(sub, new Date("2027-12-11T23:59:59+05:30"))).toBe(false);
  });
  it("closes at midnight IST on 12 Dec 2027, though it is still 11 Dec in UTC", () => {
    const istMidnight = new Date("2027-12-12T00:00:00+05:30");
    expect(istMidnight.toISOString().slice(0, 10)).toBe("2027-12-11");
    expect(courseAccessEnded(sub, istMidnight)).toBe(true);
    expect(courseEndReason(sub, istMidnight)).toBe("year");
  });
  it("is open on the first day and through the year", () => {
    expect(courseAccessEnded(sub, new Date("2026-12-11T09:00:00+05:30"))).toBe(false);
    expect(courseEndReason(sub, new Date("2027-06-01T09:00:00+05:30"))).toBeNull();
  });
});

describe("what the rule never touches", () => {
  const later = new Date("2030-01-01T00:00:00+05:30");
  it("an older gift (no access_last_day) is a course place like any other: it keeps the year", () => {
    expect(courseAccessEnded({ ...buyer("2026-12-11") }, later)).toBe(true);
  });
  it("the guided protocol tier is not a course place", () => {
    expect(courseAccessEnded({ product: "guided", start_date: "2026-12-14" }, later)).toBe(false);
    expect(courseEndReason({ product: "guided", status: "active", start_date: "2026-12-14" }, later)).toBeNull();
  });
  it("an unreadable start date keeps the place open", () => {
    expect(courseAccessEnded(buyer(""), later)).toBe(false);
  });
  it("a refund still reads as a refund, before or after the year", () => {
    expect(courseEndReason({ ...buyer("2026-12-11"), status: "refunded" }, later)).toBe("refunded");
    expect(courseEndReason(null, later)).toBeNull();
  });
});

describe("the year-ended screen", () => {
  const html = renderToStaticMarkup(<CourseEndedScreen reason="year" lastDay="2027-12-11" />);
  const text = html.replace(/<[^>]+>/g, " ");

  it("says the year has ended, and when", () => {
    expect(text).toContain("Your Calm Gut year has ended");
    expect(text).toContain("11 December 2027");
    expect(text).toContain("No more reminders");
  });

  it("has no price, no buy or renew line, no website and nothing to tap (Play reader-app rule)", () => {
    expect(text).not.toMatch(/₹|\bRs\.?\b|\bINR\b|price|buy|renew|subscribe|purchase|join again|offer/i);
    // What the person reads: no web address (the contact email is not a site).
    expect(text).not.toMatch(/https?:|www\.|grow\.|\.com\//i);
    expect(text.replace("hello@theochretree.com", "")).not.toMatch(/theochretree|\.com/i);
    // Nothing to tap: no link, button or form (the font <link> is not a link).
    expect(html).not.toMatch(/<a\b|<button\b|<form\b|href="(?!https:\/\/fonts\.googleapis\.com)/i);
  });

  it("the refund screen keeps its own words", () => {
    const r = renderToStaticMarkup(<CourseEndedScreen />);
    expect(r).toContain("This course has ended");
    expect(r).not.toContain("year has ended");
  });

  it("formats the date, or leaves it out when unreadable", () => {
    expect(courseEndDateLabel("2029-02-28")).toBe("28 February 2029");
    expect(courseEndDateLabel("nope")).toBe("");
    const noDate = renderToStaticMarkup(<CourseEndedScreen reason="year" lastDay={null} />);
    expect(noDate).toContain("Your Calm Gut year has ended");
    expect(noDate).not.toContain("ran until");
  });
});

describe("a pilot place: free for 8 weeks (her call, 12 Dec 2026)", () => {
  const pilot = { ...buyer("2026-12-14"), access_last_day: "2027-02-07" };

  it("is 8 weeks: start + 55 days, last day included", () => {
    expect(PILOT_ACCESS_WEEKS).toBe(8);
    expect(pilotAccessLastDay("2026-12-14")).toBe("2027-02-07");
    expect(pilotAccessLastDay("nope")).toBeNull();
    expect(courseLastDay(pilot)).toBe("2027-02-07");
    expect(courseLastDay(buyer("2026-12-14"))).toBe("2027-12-14");
  });

  it("is open all of its last day in India, and closed the next", () => {
    expect(courseAccessEnded(pilot, new Date("2027-02-07T23:59:59+05:30"))).toBe(false);
    expect(courseEndReason(pilot, new Date("2027-02-07T23:59:59+05:30"))).toBeNull();
    expect(courseAccessEnded(pilot, new Date("2027-02-08T00:00:00+05:30"))).toBe(true);
    expect(courseEndReason(pilot, new Date("2027-02-08T00:00:00+05:30"))).toBe("pilot");
  });

  it("a refund still reads as a refund", () => {
    expect(courseEndReason({ ...pilot, status: "refunded" }, new Date("2030-01-01"))).toBe("refunded");
  });

  it("an unreadable access_last_day falls back to the year", () => {
    expect(courseLastDay({ ...pilot, access_last_day: "soon" })).toBe("2027-12-14");
  });

  it("the pilot-ended screen thanks them, gives the date, and sells nothing", () => {
    const html = renderToStaticMarkup(<CourseEndedScreen reason="pilot" lastDay="2027-02-07" />);
    const text = html.replace(/<[^>]+>/g, " ");
    expect(text).toContain("Your Calm Gut pilot has ended");
    expect(text).toContain("8 free weeks ran until 7 February 2027");
    expect(text).not.toContain("year has ended");
    expect(text).not.toMatch(/₹|\bRs\.?\b|\bINR\b|price|buy|renew|subscribe|purchase|join again|offer/i);
    expect(html).not.toMatch(/<a\b|<button\b|<form\b|href="(?!https:\/\/fonts\.googleapis\.com)/i);
  });
});
