/**
 * The day row on Today (coach's request, 21 Nov 2026): today and the next
 * six days of the menu, so a client can prep tonight's dinner in the morning,
 * plan two or three days at a time, and see a day's groceries on tap.
 *
 * Pure functions only; sq-day.tsx draws them.
 */

import type { AppWeekMenu, WeekMenuSlot } from "@/lib/fmdb/client-app";
import { shortDateLabel, type MenuDay } from "@/lib/fmdb/menu-dates";

export interface SqDay {
  /** "Today", or "Sun 22 Nov" / "Sun" */
  label: string;
  /** short form for the row: "Today", "Sun 22" */
  chip: string;
  isToday: boolean;
  /** the menu week and day this is, so a swap sticks for it */
  week: number;
  dow: string;
  slots: WeekMenuSlot[];
}

/** Today and the next thirteen days that have a menu, in order: this week and
 *  next, so a client can plan and swap next week's meals and shop for them.
 *  Before the plan starts there is no "today": the row starts on the plan's
 *  first day and stays put until the start date (coach, 7 Dec 2026). */
export function upcomingDays(
  menus: AppWeekMenu[],
  max = 14,
  notStarted = false,
  menuDays?: readonly MenuDay[] | null,
): SqDay[] {
  const out: SqDay[] = [];
  // The dated list (menu-dates.ts) is the rule: each date on the menu cell
  // Today shows for it. A Friday start's plan week runs Fri..Thu, so walking
  // the stored Mon..Sun weeks would show next week's Monday (cl-911).
  if (menuDays?.length) {
    for (const md of menuDays) {
      if (out.length >= max) break;
      const w = menus.find((m) => m.week === md.week);
      const d = w?.days[md.di];
      if (!w || !d || d.slots.length === 0) continue;
      const isToday = !notStarted && out.length === 0 && md === menuDays[0];
      const date = d.dateLabel ?? shortDateLabel(md.ymd);
      out.push({
        label: isToday ? "Today" : `${d.dow} ${date}`,
        chip: isToday ? "Today" : `${d.dow} ${date.split(" ")[0]}`,
        isToday,
        week: w.week,
        dow: d.dow,
        slots: d.slots,
      });
    }
    return out;
  }
  const start = notStarted ? (menus.length ? 0 : -1) : menus.findIndex((w) => w.current);
  if (start < 0) return out;
  for (let wi = start; wi < menus.length && out.length < max; wi++) {
    const days = menus[wi].days;
    const from = wi === start && !notStarted ? Math.max(0, days.findIndex((d) => d.today)) : 0;
    for (let di = from; di < days.length && out.length < max; di++) {
      const d = days[di];
      if (d.slots.length === 0) continue;
      const isToday = !notStarted && out.length === 0 && !!d.today;
      const date = d.dateLabel ? ` ${d.dateLabel}` : "";
      out.push({
        label: isToday ? "Today" : `${d.dow}${date}`,
        chip: isToday ? "Today" : `${d.dow}${d.dateLabel ? " " + d.dateLabel.split(" ")[0] : ""}`,
        isToday,
        week: menus[wi].week,
        dow: d.dow,
        slots: d.slots,
      });
    }
  }
  // Two weeks of undated days would show "Mon" twice: an undated day past the
  // first week says which week it is.
  const first = out[0]?.week;
  for (const d of out)
    if (d.week !== first && !d.isToday && !/\d/.test(d.chip)) {
      d.chip = `${d.chip} W${d.week}`;
      d.label = `Week ${d.week}, ${d.label}`;
    }
  return out;
}

/** What the day's cooking needs: each meal's recipe ingredients, in meal
 *  order. Read from the recipes themselves, so the amounts are that day's,
 *  not the week's shopping totals. Meals with no written recipe are named
 *  so nothing is silently missing. */
export function dayGroceries(day: SqDay): { meal: string; dish: string; items: string[] }[] {
  return day.slots.flatMap((s) => [
    { meal: s.slot, dish: s.recipe?.title ?? s.dish, items: s.recipe?.ingredients ?? [] },
    ...(s.recipe?.more ?? []).filter((c) => c.ingredients.length > 0).map((c) => ({ meal: s.slot, dish: c.title, items: c.ingredients })),
  ]);
}

const PREP_RE = /\b(soak|soaked|overnight|ferment|marinate|sprout)/i;

/** A step that has to start ahead of time (soak, ferment, marinate) for a
 *  dish on this day: shown on the day before. */
export function prepFor(day: SqDay): { dish: string; step: string } | null {
  for (const s of day.slots) {
    const step = s.recipe?.method.find((m) => PREP_RE.test(m));
    if (step) return { dish: s.recipe?.title ?? s.dish, step };
  }
  return null;
}
