/**
 * One date, one set of meals: Today, the day row and the "next 7 days" print
 * must agree for any start weekday, before and after the start date.
 *
 * cl-911 (24 Dec 2026): plan started Friday 25 Dec; menu weeks are stored
 * Mon..Sun. The app showed menu week 1 until Thu 31 Dec, but the print moved to
 * week 2 on Monday 28 Dec (sprouted moong chilla instead of week 1's Monday).
 */
import { describe, expect, it } from "vitest";
import type { AppWeekMenu } from "./client-app";
import { menuDaysFrom, pickMenuCell, type DatedTable, type MenuDay } from "./menu-dates";
import { buildPrintPack, printDays } from "./print-pack";
import { upcomingDays } from "@/app/app/[token]/sq-days";

const DOWS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const DAY = 86_400_000;
const utc = (ymd: string) => new Date(`${ymd}T00:00:00Z`);

/** Two stored menu weeks, undated, dish names saying which cell they are. */
function menus(): AppWeekMenu[] {
  return [1, 2].map((n) => ({
    week: n,
    current: false,
    days: DOWS.map((dow) => ({ dow, slots: [{ slot: "Lunch", dish: `w${n} ${dow}` }] })),
  }));
}
const tables = (m: AppWeekMenu[]): DatedTable[] => m.map((w) => ({ week: w.week }));

/** The plan-week clock with no pauses: week 1 = the start date + 6 days. */
const planWeekOn = (startYmd: string) => (ymd: string) =>
  Math.max(1, Math.floor((utc(ymd).getTime() - utc(startYmd).getTime()) / DAY / 7) + 1);

/** What the app does for "today": before the start date it shows the start
 *  date (client-app.ts refUTC), then the real date. */
function appView(todayYmd: string, startYmd: string) {
  const ref = todayYmd < startYmd ? startYmd : todayYmd;
  const m = menus();
  const t = tables(m);
  const weekOn = planWeekOn(startYmd);
  const days: MenuDay[] = menuDaysFrom(t, utc(ref), weekOn, 14);
  /** the meal Today shows on a given date (the app opened that day) */
  const todayOn = (ymd: string) => {
    const c = pickMenuCell(t, utc(ymd), weekOn(ymd))!;
    return m[c.index].days[c.di].slots[0].dish;
  };
  return { m, days, todayOn };
}

const printed = (todayYmd: string, startYmd: string) => {
  const { m, days } = appView(todayYmd, startYmd);
  return buildPrintPack(m, null, null, days).days.map((d) => `${d.dow} ${d.dateLabel}: ${d.slots[0].dish}`);
};

describe("menu dates: Friday start (cl-911, 25 Dec 2026)", () => {
  const START = "2026-12-25";

  it("printed before the start (24 Dec): Fri..Thu, all from menu week 1", () => {
    expect(printed("2026-12-24", START)).toEqual([
      "Fri 25 Dec: w1 Fri",
      "Sat 26 Dec: w1 Sat",
      "Sun 27 Dec: w1 Sun",
      "Mon 28 Dec: w1 Mon",
      "Tue 29 Dec: w1 Tue",
      "Wed 30 Dec: w1 Wed",
      "Thu 31 Dec: w1 Thu",
    ]);
  });

  it("printed after the start (Mon 28 Dec): runs into week 2 only on Fri 1 Jan", () => {
    expect(printed("2026-12-28", START)).toEqual([
      "Mon 28 Dec: w1 Mon",
      "Tue 29 Dec: w1 Tue",
      "Wed 30 Dec: w1 Wed",
      "Thu 31 Dec: w1 Thu",
      "Fri 1 Jan: w2 Fri",
      "Sat 2 Jan: w2 Sat",
      "Sun 3 Jan: w2 Sun",
    ]);
  });

  it("every printed date shows what Today shows on that date", () => {
    for (const printedOn of ["2026-12-20", "2026-12-24", "2026-12-25", "2026-12-28", "2026-12-31"]) {
      const { m, days, todayOn } = appView(printedOn, START);
      for (const p of printDays(m, null, days)) {
        expect(m[p.wi].days[p.di].slots[0].dish).toBe(todayOn(p.ymd!));
      }
    }
  });

  it("the day row agrees, and before the start it begins on the start day", () => {
    const before = appView("2026-12-24", START);
    const row = upcomingDays(before.m, 14, true, before.days);
    expect(row[0]).toMatchObject({ label: "Fri 25 Dec", isToday: false, week: 1, dow: "Fri" });
    expect(row.slice(0, 7).map((d) => `${d.week} ${d.dow}`)).toEqual(["1 Fri", "1 Sat", "1 Sun", "1 Mon", "1 Tue", "1 Wed", "1 Thu"]);

    const after = appView("2026-12-28", START);
    const row2 = upcomingDays(after.m, 14, false, after.days);
    expect(row2[0]).toMatchObject({ label: "Today", isToday: true, week: 1, dow: "Mon" });
    expect(row2[4]).toMatchObject({ week: 2, dow: "Fri", label: "Fri 1 Jan" });
  });

  it("the print's shopping list covers only the menu week the printed days are in", () => {
    const { m, days } = appView("2026-12-24", START);
    const grocery = { weeks: [1, 2].map((week) => ({ week, items: [{ item: `veg w${week}`, category: "Veg" }] })) };
    const pack = buildPrintPack(m, grocery as never, null, days);
    expect(pack.shops.map((s) => s.week)).toEqual([1]);
  });
});

describe("menu dates: Monday start (4 Jan 2027)", () => {
  const START = "2027-01-04";

  it("printed before the start (1 Jan): Mon..Sun of week 1", () => {
    expect(printed("2027-01-01", START)).toEqual([
      "Mon 4 Jan: w1 Mon",
      "Tue 5 Jan: w1 Tue",
      "Wed 6 Jan: w1 Wed",
      "Thu 7 Jan: w1 Thu",
      "Fri 8 Jan: w1 Fri",
      "Sat 9 Jan: w1 Sat",
      "Sun 10 Jan: w1 Sun",
    ]);
  });

  it("printed after the start (Thu 7 Jan): week 2 begins on Monday 11 Jan", () => {
    expect(printed("2027-01-07", START)).toEqual([
      "Thu 7 Jan: w1 Thu",
      "Fri 8 Jan: w1 Fri",
      "Sat 9 Jan: w1 Sat",
      "Sun 10 Jan: w1 Sun",
      "Mon 11 Jan: w2 Mon",
      "Tue 12 Jan: w2 Tue",
      "Wed 13 Jan: w2 Wed",
    ]);
  });

  it("every printed date shows what Today shows on that date", () => {
    for (const printedOn of ["2027-01-01", "2027-01-04", "2027-01-07", "2027-01-10"]) {
      const { m, days, todayOn } = appView(printedOn, START);
      for (const p of printDays(m, null, days)) {
        expect(m[p.wi].days[p.di].slots[0].dish).toBe(todayOn(p.ymd!));
      }
    }
  });
});

describe("pickMenuCell", () => {
  it("a menu that carries real dates is followed by date, whatever the plan week", () => {
    const t: DatedTable[] = [
      { week: 1, dayDates: ["21 Dec", "22 Dec", "23 Dec", "24 Dec", "25 Dec", "26 Dec", "27 Dec"] },
      { week: 2, dayDates: ["28 Dec", "29 Dec", "30 Dec", "31 Dec", "1 Jan", "2 Jan", "3 Jan"] },
    ];
    expect(pickMenuCell(t, utc("2026-12-29"), 1)).toEqual({ index: 1, di: 1 });
  });

  it("past the last loaded week it stays on the most recent week", () => {
    expect(pickMenuCell([{ week: 1 }, { week: 2 }], utc("2027-01-20"), 5)).toEqual({ index: 1, di: 2 });
  });
});
