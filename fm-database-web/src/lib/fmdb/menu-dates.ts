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
    const cell = pickMenuCell(tables, d, planWeekOn(ymd));
    if (!cell) break;
    out.push({ ymd, week: tables[cell.index].week, di: cell.di });
  }
  return out;
}

/** "25 Dec" for a YYYY-MM-DD (the weekday is printed beside it). */
export function shortDateLabel(ymd: string): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  return `${d.getUTCDate()} ${d.toLocaleDateString("en-GB", { month: "short", timeZone: "UTC" })}`;
}
