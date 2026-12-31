/**
 * print-pack.ts — what /app/<token>/print puts on paper: the next seven days'
 * menu, every recipe on it, and the shopping list for those days.
 *
 * Clients asked to print the shopping list, the menu and the recipes (7 Dec
 * 2026). The kitchen sheet already prints a bilingual cook's copy, but it reads
 * only the per-client recipe PACK; a client whose dishes all come from the
 * recipe library (cl-911) got a menu with no recipes. This reads the recipes
 * the app itself attaches to each day's slots, so the paper copy is exactly what
 * the phone shows. Pure: no I/O, so it is unit-tested directly.
 */
import type { AppGrocery, AppWeekMenu, GroceryItem } from "./client-app";
import { shortDateLabel, type MenuDay } from "./menu-dates";

export type PrintSection = "menu" | "recipes" | "grocery";
export const PRINT_SECTIONS: readonly PrintSection[] = ["menu", "recipes", "grocery"];

export interface PrintDay {
  week: number;
  dow: string;
  dateLabel?: string;
  slots: { slot: string; dish: string }[];
}

export interface PrintRecipe {
  title: string;
  mins?: string;
  serves?: string;
  ingredients: string[];
  method: string[];
  /** foods left out of this recipe for this client */
  omits?: string[];
}

export interface PrintGroceryGroup {
  category: string;
  items: { item: string; qty?: string }[];
}

/** One menu week's shopping. The stored list is written per menu week, a
 *  week's worth of food; printed days that run across two weeks get two shops,
 *  each headed with its days, never one blended list (a blend kept the first
 *  week's amount for a food both weeks need, and listed "Ande" and "Eggs"). */
export interface PrintShop {
  week: number;
  /** "Mon 7 Dec to Sun 13 Dec": the days this shop is for */
  span: string;
  /** to buy, grouped the way the app groups them */
  grocery: PrintGroceryGroup[];
  /** pantry staples the household probably has: listed apart, to check */
  staples: { item: string; qty?: string }[];
}

export interface PrintPack {
  days: PrintDay[];
  recipes: PrintRecipe[];
  /** one per menu week the printed days touch, in order */
  shops: PrintShop[];
  weeks: number[];
  /** meals the client swapped on the printed days, with what each needs */
  swaps: SwappedMeal[];
}

/** A meal the client swapped (menu-swaps.ts) and what it needs. The stored
 *  shopping list was built from the plan's own meals, so a swapped-in meal's
 *  ingredients are listed with it: read from its recipe (and the recipes of
 *  its other dishes), one person's amounts. */
export interface SwappedMeal {
  week: number;
  dow: string;
  slot: string;
  /** the meal swapped in */
  dish: string;
  /** the plan's own meal it replaced */
  planDish: string;
  items: string[];
}

/** Every swapped meal in the given weeks, in menu order. */
export function swappedMeals(weekMenus: AppWeekMenu[], weeks: readonly number[]): SwappedMeal[] {
  const out: SwappedMeal[] = [];
  for (const w of weekMenus) {
    if (!weeks.includes(w.week)) continue;
    for (const d of w.days)
      for (const s of d.slots) {
        if (!s.planDish) continue;
        // The same line from two of the meal's dishes ("1 tsp ginger" for the
        // dal and the upma) is one line, marked ×2: the amount doubles.
        const counts = new Map<string, number>();
        for (const x of [...(s.recipe?.ingredients ?? []), ...(s.recipe?.more ?? []).flatMap((m) => m.ingredients)]) {
          const t = x.trim();
          if (t) counts.set(t, (counts.get(t) ?? 0) + 1);
        }
        const items = [...counts].map(([x, n]) => (n > 1 ? `${x} (×${n})` : x));
        out.push({ week: w.week, dow: d.dow, slot: s.slot, dish: s.dish, planDish: s.planDish, items });
      }
  }
  return out;
}

/** The days to print. With a menu week asked for (`?week=2`), every day of
 *  that week. Otherwise the next seven DATES the app lists (`menuDays`, from
 *  menu-dates.ts): today, or the start date before the plan starts, and the
 *  six dates after it, each on the menu cell the app shows for that date. A
 *  plan week runs from the client's own start day, so a Friday start prints
 *  Fri..Thu of the same menu week — never the next week's Monday. */
export function printDays(
  weekMenus: AppWeekMenu[],
  week?: number | null,
  menuDays?: readonly MenuDay[] | null,
  calendar?: readonly MenuDay[] | null,
): { wi: number; di: number; ymd?: string }[] {
  if (week != null && calendar?.length) {
    // The client's plan week N, in date order (menu-dates.ts menuCalendar):
    // a Friday start prints Fri..Thu with dates, exactly as the app lists them.
    const out: { wi: number; di: number; ymd?: string }[] = [];
    for (const md of calendar) {
      if ((md.planWeek ?? md.week) !== week) continue;
      const wi = weekMenus.findIndex((w) => w.week === md.week);
      if (wi >= 0 && weekMenus[wi].days[md.di]) out.push({ wi, di: md.di, ymd: md.ymd });
    }
    if (out.length) return out;
  }
  if (week != null) {
    const wi = weekMenus.findIndex((w) => w.week === week);
    if (wi >= 0) return weekMenus[wi].days.map((_, di) => ({ wi, di }));
  }
  const out: { wi: number; di: number; ymd?: string }[] = [];
  if (menuDays?.length) {
    for (const md of menuDays) {
      if (out.length >= 7) break;
      const wi = weekMenus.findIndex((w) => w.week === md.week);
      if (wi >= 0 && weekMenus[wi].days[md.di]) out.push({ wi, di: md.di, ymd: md.ymd });
    }
    return out;
  }
  // No dated list (an older payload): the stored weeks from today, in order.
  const start = Math.max(0, weekMenus.findIndex((w) => w.current));
  for (let wi = start; wi < weekMenus.length && out.length < 7; wi++) {
    const days = weekMenus[wi].days;
    const from = wi === start ? Math.max(0, days.findIndex((d) => d.today)) : 0;
    for (let di = from; di < days.length && out.length < 7; di++) out.push({ wi, di });
  }
  return out;
}

const key = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
const dayLabel = (d: { dow: string; dateLabel?: string }) => (d.dateLabel ? `${d.dow} ${d.dateLabel}` : d.dow);
const UTC_DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const datedLabel = (ymd: string) => `${UTC_DOW[new Date(`${ymd}T00:00:00Z`).getUTCDay()]} ${shortDateLabel(ymd)}`;

export function buildPrintPack(
  weekMenus: AppWeekMenu[],
  grocery: AppGrocery | null,
  week?: number | null,
  menuDays?: readonly MenuDay[] | null,
  calendar?: readonly MenuDay[] | null,
): PrintPack {
  const picked = printDays(weekMenus, week, menuDays, calendar);
  const days: PrintDay[] = [];
  const recipes: PrintRecipe[] = [];
  const seen = new Set<string>();
  const add = (r: PrintRecipe) => {
    const k = key(r.title);
    if (!k || seen.has(k) || (r.method.length === 0 && r.ingredients.length === 0)) return;
    seen.add(k);
    recipes.push(r);
  };

  for (const { wi, di, ymd } of picked) {
    const wm = weekMenus[wi];
    const day = wm.days[di];
    days.push({
      week: wm.week,
      dow: day.dow,
      // the real date, so a printed Monday can be checked against the app
      dateLabel: ymd ? shortDateLabel(ymd) : day.dateLabel,
      slots: day.slots.map((s) => ({ slot: s.slot, dish: s.dish })),
    });
    for (const s of day.slots) {
      const r = s.recipe;
      if (!r) continue;
      add({ title: r.title, mins: r.mins, serves: r.serves, ingredients: r.ingredients, method: r.method, omits: r.omits });
      for (const m of r.more ?? []) {
        add({ title: m.title, mins: m.mins, serves: m.serves, ingredients: m.ingredients, method: m.method });
      }
    }
  }

  const weeks = [...new Set(days.map((d) => d.week))];
  const shops: PrintShop[] = [];
  for (const wk of weeks) {
    const w = grocery?.weeks.find((g) => g.week === wk);
    if (!w || w.items.length === 0) continue;
    const groups = new Map<string, { item: string; qty?: string }[]>();
    const staples: { item: string; qty?: string }[] = [];
    const have = new Set<string>();
    for (const it of w.items as GroceryItem[]) {
      const k = key(it.item);
      if (!k || have.has(k)) continue;
      have.add(k);
      const line = { item: it.item, ...(it.qty ? { qty: it.qty } : {}) };
      if (it.staple) {
        staples.push(line);
        continue;
      }
      const cat = it.category || "Other";
      if (!groups.has(cat)) groups.set(cat, []);
      groups.get(cat)!.push(line);
    }
    // The list covers the dates that show this menu week (a Friday start:
    // Fri..Thu), not the stored Mon..Sun columns.
    const dated = (calendar ?? []).filter((md) => md.week === wk);
    const wm = weekMenus.find((m) => m.week === wk);
    const first = wm?.days[0];
    const last = wm?.days[wm.days.length - 1];
    const span = dated.length
      ? `${datedLabel(dated[0].ymd)} to ${datedLabel(dated[dated.length - 1].ymd)}`
      : first && last ? `${dayLabel(first)} to ${dayLabel(last)}` : "";
    shops.push({ week: wk, span, grocery: [...groups.entries()].map(([category, items]) => ({ category, items })), staples });
  }

  return {
    days,
    recipes,
    shops,
    weeks,
    swaps: swappedMeals(weekMenus, weeks).filter((m) => picked.some(({ wi, di }) => weekMenus[wi].week === m.week && weekMenus[wi].days[di].dow === m.dow)),
  };
}

/** `?week=2` → that menu week, if the client has it; anything else → null,
 *  which prints the next seven days. */
export function parseWeek(raw: string | undefined | null, weekMenus: AppWeekMenu[]): number | null {
  const n = Number.parseInt(String(raw ?? ""), 10);
  return Number.isFinite(n) && weekMenus.some((w) => w.week === n) ? n : null;
}

/** `?show=menu,grocery` → the sections to print; anything unknown or empty
 *  means everything. */
export function parseSections(show: string | undefined | null): PrintSection[] {
  const want = String(show ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter((s): s is PrintSection => (PRINT_SECTIONS as readonly string[]).includes(s));
  return want.length ? PRINT_SECTIONS.filter((s) => want.includes(s)) : [...PRINT_SECTIONS];
}
