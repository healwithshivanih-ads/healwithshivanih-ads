/**
 * Which menu cell a calendar date shows — ONE rule for every surface.
 *
 * Menu weeks are stored Mon..Sun, but a client's plan weeks run from her own
 * start day (a Friday start runs Fri..Thu). The app's Today picks a date's
 * meals as: the column whose real date matches (menus that carry dates), else
 * the column for that weekday inside the client's plan week for that date.
 * The day row, the "next 7 days" print and the recipes attached for them used
 * to walk the stored weeks Mon..Sun instead, so from the first Monday they
 * showed the NEXT menu week (cl-911, 24 Dec 2026). They now all read the
 * dated list built here, so the same date shows the same meals everywhere.
 *
 * Pure functions only.
 */

import { fallbackWeekFor } from "./menu-weeks";

export interface DatedTable {
  week: number;
  /** real dates per Mon..Sun column ("8 Jun"), when the menu carries them */
  dayDates?: (string | null)[];
}

/** One calendar date and the menu cell it shows. */
export interface MenuDay {
  /** YYYY-MM-DD */
  ymd: string;
  /** menu week number (AppWeekMenu.week) */
  week: number;
  /** column, 0 = Mon .. 6 = Sun */
  di: number;
  /** the client's plan week on this date (tenure clock: pauses carry through) */
  planWeek?: number;
}

const DAY_MS = 86_400_000;
const ymdOf = (d: Date) => d.toISOString().slice(0, 10);

/** The menu cell a date shows, given the client's plan week on that date.
 *  Mirrors Today's pick exactly: real-date match first, then the plan week's
 *  table, then the nearest loaded week before it. Null with no menu. */
export function pickMenuCell(
  tables: readonly DatedTable[],
  dayUTC: Date,
  planWeek: number,
): { index: number; di: number } | null {
  if (!tables.length) return null;
  const label = `${dayUTC.getUTCDate()} ${dayUTC.toLocaleDateString("en-GB", { month: "short", timeZone: "UTC" })}`.toLowerCase();
  for (let i = 0; i < tables.length; i++) {
    const di = (tables[i].dayDates ?? []).findIndex((d) => !!d && d.toLowerCase() === label);
    if (di >= 0) return { index: i, di };
  }
  const di = (dayUTC.getUTCDay() + 6) % 7;
  let index = tables.findIndex((t) => t.week === planWeek);
  if (index < 0) {
    const fb = fallbackWeekFor(tables.map((t) => t.week), planWeek);
    index = tables.findIndex((t) => t.week === fb);
    if (index < 0) index = tables.length - 1;
  }
  return { index, di };
}

/** `count` consecutive dates from `fromUTC`, each with the cell it shows.
 *  `planWeekOn(ymd)` is the client's plan week on that date — the same
 *  tenure clock Today uses, so pauses and phase changes carry through. */
export function menuDaysFrom(
  tables: readonly DatedTable[],
  fromUTC: Date,
  planWeekOn: (ymd: string) => number,
  count: number,
): MenuDay[] {
  const out: MenuDay[] = [];
  for (let k = 0; k < count; k++) {
    const d = new Date(fromUTC.getTime() + k * DAY_MS);
    const ymd = ymdOf(d);
    const planWeek = planWeekOn(ymd);
    const cell = pickMenuCell(tables, d, planWeek);
    if (!cell) break;
    out.push({ ymd, week: tables[cell.index].week, di: cell.di, planWeek });
  }
  return out;
}

/** Every date of the plan, from its start date to the last day of the last
 *  plan week that has a menu, each with the cell it shows. The whole-week
 *  menu screen (Everything tab), the kitchen sheet and "print week N" read
 *  this, so a week there is the client's PLAN week (a Friday start: Fri..Thu,
 *  with dates) built by the same pick as Today and the day row. */
export function menuCalendar(
  tables: readonly DatedTable[],
  startUTC: Date,
  planWeekOn: (ymd: string) => number,
): MenuDay[] {
  if (!tables.length) return [];
  const lastWeek = Math.max(...tables.map((t) => t.week));
  // A plan week normally has 7 days; a travel pause freezes the clock, so allow
  // generous slack, but never loop forever on a clock that does not advance.
  const cap = lastWeek * 7 + 120;
  const out: MenuDay[] = [];
  for (let k = 0; k < cap; k++) {
    const d = new Date(startUTC.getTime() + k * DAY_MS);
    const ymd = ymdOf(d);
    const planWeek = planWeekOn(ymd);
    if (planWeek > lastWeek) break;
    const cell = pickMenuCell(tables, d, planWeek);
    if (!cell) break;
    out.push({ ymd, week: tables[cell.index].week, di: cell.di, planWeek });
  }
  return out;
}

/* ---- the one lookup every client surface uses ---------------------------- */

interface StoredWeek<D> {
  week: number;
  days: D[];
}

/** The stored menu day a dated entry points at. */
export function menuDayOf<D>(weekMenus: readonly StoredWeek<D>[], md: MenuDay | undefined | null): D | undefined {
  if (!md) return undefined;
  return weekMenus.find((w) => w.week === md.week)?.days[md.di];
}

const DOW_OF_UTC = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

interface DisplayDay {
  dow: string;
  dateLabel?: string;
  today?: boolean;
}

/** The menu laid out by PLAN week, in date order, each day dated — what the
 *  whole-week menu screen and the kitchen sheet show. Same shape as the stored
 *  weeks (`week` = the plan week), so those screens draw it unchanged. Days
 *  are copies of the stored days with their real weekday, date and "today".
 *  With no calendar (sample menu, no start date, older payload) the stored
 *  weeks come back as they are. */
export function datedWeekMenus<D extends DisplayDay, W extends StoredWeek<D> & { current: boolean }>(
  weekMenus: readonly W[],
  calendar: readonly MenuDay[] | null | undefined,
  todayYmd: string | null | undefined,
): W[] {
  if (!calendar?.length) return weekMenus as W[];
  const groups = new Map<number, MenuDay[]>();
  for (const md of calendar) {
    const pw = md.planWeek ?? md.week;
    if (!groups.has(pw)) groups.set(pw, []);
    groups.get(pw)!.push(md);
  }
  const out: W[] = [];
  for (const [pw, mds] of [...groups.entries()].sort((a, b) => a[0] - b[0])) {
    const base = weekMenus.find((w) => w.week === mds[0].week);
    if (!base) continue;
    const days: D[] = [];
    for (const md of mds) {
      const day = menuDayOf(weekMenus, md);
      if (!day) continue;
      const date = new Date(`${md.ymd}T00:00:00Z`);
      days.push({
        ...day,
        dow: DOW_OF_UTC[date.getUTCDay()],
        dateLabel: shortDateLabel(md.ymd),
        today: md.ymd === todayYmd ? true : undefined,
      });
    }
    if (!days.length) continue;
    out.push({ ...base, week: pw, current: mds.some((m) => m.ymd === todayYmd), days });
  }
  // Before the start date (or past the calendar) nothing is "today": the
  // first plan week is the one to show.
  if (out.length && !out.some((w) => w.current)) {
    const first = calendar[0].ymd;
    if (!todayYmd || todayYmd <= first) out[0] = { ...out[0], current: true };
    else out[out.length - 1] = { ...out[out.length - 1], current: true };
  }
  return out;
}

/** The day after `ymd` on the dated list (tomorrow's meals). */
export function nextMenuDay<D>(
  weekMenus: readonly StoredWeek<D>[],
  menuDays: readonly MenuDay[] | null | undefined,
  ymd: string | null | undefined,
): D | undefined {
  if (!menuDays?.length || !ymd) return undefined;
  const i = menuDays.findIndex((m) => m.ymd === ymd);
  return i >= 0 ? menuDayOf(weekMenus, menuDays[i + 1]) : undefined;
}

/** "25 Dec" for a YYYY-MM-DD (the weekday is printed beside it). */
export function shortDateLabel(ymd: string): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  return `${d.getUTCDate()} ${d.toLocaleDateString("en-GB", { month: "short", timeZone: "UTC" })}`;
}

/** The client app's whole-week menu, by plan week and date — the one call the
 *  menu screen, the kitchen sheet and print-a-week make. Before the start date
 *  nothing is "today". */
export function appWeekMenusByDate<D extends DisplayDay, W extends StoredWeek<D> & { current: boolean }>(data: {
  weekMenus: readonly W[];
  menuCalendar?: readonly MenuDay[] | null;
  menuDays?: readonly MenuDay[] | null;
  client?: { notStarted?: boolean } | null;
}): W[] {
  const todayYmd = data.client?.notStarted ? null : data.menuDays?.[0]?.ymd ?? null;
  return datedWeekMenus(data.weekMenus, data.menuCalendar, todayYmd);
}

/** Today's date on the dated list, or null before the plan starts. */
export function appTodayYmd(data: { menuDays?: readonly MenuDay[] | null; client?: { notStarted?: boolean } | null }): string | null {
  return data.client?.notStarted ? null : data.menuDays?.[0]?.ymd ?? null;
}
