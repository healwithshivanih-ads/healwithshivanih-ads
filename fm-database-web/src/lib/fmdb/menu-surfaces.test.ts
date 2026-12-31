/**
 * Every client surface that shows meals by day must agree, for a plan that
 * starts on ANY weekday, before and after the start date:
 *
 *   - Today (pickMenuCell, the server's pick for "today")
 *   - the day row on Today (sq-days upcomingDays)
 *   - the Everything tab's "Your week's menu" and the kitchen sheet
 *     (menu-dates appWeekMenusByDate)
 *   - the download: "next 7 days" and "print week N" (print-pack printDays),
 *     and the shopping-list date span printed with it
 *   - "what's for tomorrow" in the ask box (nextMenuDay)
 *
 * cl-911 (Dec 2026): a Friday start. The day row and the menu screen read the
 * stored Mon..Sun weeks, so from the first Monday they disagreed with Today.
 * They now all read menu-dates.ts; this test fails if any surface drifts.
 */
import { describe, expect, it } from "vitest";
import type { AppGrocery, AppWeekMenu } from "./client-app";
import {
  appWeekMenusByDate,
  menuCalendar,
  menuDaysFrom,
  nextMenuDay,
  pickMenuCell,
  type DatedTable,
} from "./menu-dates";
import { buildPrintPack, printDays } from "./print-pack";
import { upcomingDays } from "@/app/app/[token]/sq-days";

const DOWS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const UTC_DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DAY = 86_400_000;
const WEEKS = 3;
const utc = (ymd: string) => new Date(`${ymd}T00:00:00Z`);
const addDays = (ymd: string, n: number) => new Date(utc(ymd).getTime() + n * DAY).toISOString().slice(0, 10);
const label = (ymd: string) => `${utc(ymd).getUTCDate()} ${utc(ymd).toLocaleDateString("en-GB", { month: "short", timeZone: "UTC" })}`;

/** Stored weeks Mon..Sun, each dish naming its cell. */
function stored(): AppWeekMenu[] {
  return Array.from({ length: WEEKS }, (_, i) => ({
    week: i + 1,
    current: false,
    days: DOWS.map((dow) => ({ dow, slots: [{ slot: "Lunch", dish: `w${i + 1} ${dow}` }] })),
  }));
}
const tables = (m: AppWeekMenu[]): DatedTable[] => m.map((w) => ({ week: w.week }));
const planWeekOn = (start: string) => (ymd: string) =>
  Math.max(1, Math.floor((utc(ymd).getTime() - utc(start).getTime()) / DAY / 7) + 1);

/** What the server sends (client-app.ts) for a client viewing on `today`. */
function payload(start: string, today: string) {
  const notStarted = today < start;
  const ref = notStarted ? start : today;
  const weekMenus = stored();
  const t = tables(weekMenus);
  const weekOn = planWeekOn(start);
  const menuDays = menuDaysFrom(t, utc(ref), weekOn, 14);
  const calendar = menuCalendar(t, utc(start), weekOn);
  const last = calendar[calendar.length - 1].ymd;
  for (const md of menuDays) if (md.ymd > last) calendar.push(md);
  return { weekMenus, menuDays, menuCalendar: calendar, client: { notStarted }, ref, weekOn, t };
}

/** The meal Today shows on a date: the server's own pick. */
function todayDish(start: string, ymd: string): string {
  const t = tables(stored());
  const cell = pickMenuCell(t, utc(ymd), planWeekOn(start)(ymd))!;
  return `w${t[cell.index].week} ${DOWS[cell.di]}`;
}

// One start date per weekday: Mon 21 Dec .. Sun 27 Dec 2026.
const STARTS = Array.from({ length: 7 }, (_, i) => addDays("2026-12-21", i));

describe.each(STARTS)("plan starting %s", (start) => {
  const startDow = UTC_DOW[utc(start).getUTCDay()];

  it(`the plan week runs from ${startDow} and uses one stored week`, () => {
    const p = payload(start, start);
    const byDate = appWeekMenusByDate(p);
    expect(byDate.map((w) => w.week)).toEqual([1, 2, 3]);
    for (const w of byDate) {
      expect(w.days).toHaveLength(7);
      expect(w.days[0].dow).toBe(startDow);
      expect(new Set(w.days.map((d) => d.slots[0].dish.split(" ")[0]))).toEqual(new Set([`w${w.week}`]));
    }
  });

  // Viewed 3 days before the start through the end of week 3.
  const views = Array.from({ length: WEEKS * 7 + 3 }, (_, k) => addDays(start, k - 3));

  it.each(views)("viewed on %s, every surface shows Today's meal for each date", (today) => {
    const p = payload(start, today);
    const byDate = appWeekMenusByDate(p);
    const row = upcomingDays(p.weekMenus, 14, p.client.notStarted, p.menuDays);
    const print7 = printDays(p.weekMenus, null, p.menuDays);

    p.menuDays.forEach((md, k) => {
      if (md.planWeek! > WEEKS) return;
      const want = todayDish(start, md.ymd);
      // day row
      expect(row[k].slots[0].dish, `day row ${md.ymd}`).toBe(want);
      // menu screen / kitchen sheet
      const shown = byDate.flatMap((w) => w.days).find((d) => d.dateLabel === label(md.ymd));
      expect(shown?.slots[0].dish, `menu screen ${md.ymd}`).toBe(want);
      expect(shown?.dow).toBe(UTC_DOW[utc(md.ymd).getUTCDay()]);
      // download, next 7 days
      if (k < 7) {
        const pd = print7[k];
        expect(pd.ymd).toBe(md.ymd);
        expect(p.weekMenus[pd.wi].days[pd.di].slots[0].dish, `print ${md.ymd}`).toBe(want);
      }
      // tomorrow in the ask box
      const next = p.menuDays[k + 1];
      if (next && next.planWeek! <= WEEKS) {
        expect(nextMenuDay(p.weekMenus, p.menuDays, md.ymd)?.slots[0].dish, `tomorrow after ${md.ymd}`).toBe(todayDish(start, next.ymd));
      }
    });

    // "today" is marked on exactly the right day of the menu screen
    const marked = byDate.flatMap((w) => w.days).filter((d) => d.today);
    if (p.client.notStarted) expect(marked).toHaveLength(0);
    else if (today <= addDays(start, WEEKS * 7 - 1)) expect(marked.map((d) => d.dateLabel)).toEqual([label(today)]);
    // the week it opens on is the week holding today (or week 1 before the start)
    const cur = byDate.find((w) => w.current);
    expect(cur?.days.some((d) => d.dateLabel === label(p.ref))).toBe(true);
  });

  it("print week N prints plan week N's dates, with the shopping list span to match", () => {
    const p = payload(start, start);
    const grocery: AppGrocery = {
      weeks: [1, 2, 3].map((week) => ({ week, items: [{ item: "Moong", category: "Dals & legumes" }] })),
    } as unknown as AppGrocery;
    for (const n of [1, 2, 3]) {
      const days = printDays(p.weekMenus, n, p.menuDays, p.menuCalendar);
      expect(days.map((d) => d.ymd)).toEqual(Array.from({ length: 7 }, (_, k) => addDays(start, (n - 1) * 7 + k)));
      for (const d of days) expect(p.weekMenus[d.wi].days[d.di].slots[0].dish).toBe(todayDish(start, d.ymd!));
      const pack = buildPrintPack(p.weekMenus, grocery, n, p.menuDays, p.menuCalendar);
      const first = addDays(start, (n - 1) * 7);
      const last = addDays(first, 6);
      expect(pack.shops[0].span).toBe(
        `${UTC_DOW[utc(first).getUTCDay()]} ${label(first)} to ${UTC_DOW[utc(last).getUTCDay()]} ${label(last)}`,
      );
    }
  });
});
