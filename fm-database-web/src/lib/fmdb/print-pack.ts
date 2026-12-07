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

export interface PrintPack {
  days: PrintDay[];
  recipes: PrintRecipe[];
  /** to buy, grouped the way the app groups them */
  grocery: PrintGroceryGroup[];
  /** pantry staples the household probably has: listed apart, to check */
  staples: { item: string; qty?: string }[];
  weeks: number[];
}

/** The days to print. With a menu week asked for (`?week=2`), every day of
 *  that week. Otherwise the seven days the app attaches recipes to: from today
 *  in the current week (or that week's first day, before the plan has
 *  started), running on into the following weeks. Mirrors client-app.ts. */
export function printDays(weekMenus: AppWeekMenu[], week?: number | null): { wi: number; di: number }[] {
  const out: { wi: number; di: number }[] = [];
  if (week != null) {
    const wi = weekMenus.findIndex((w) => w.week === week);
    if (wi >= 0) return weekMenus[wi].days.map((_, di) => ({ wi, di }));
  }
  const start = Math.max(0, weekMenus.findIndex((w) => w.current));
  for (let wi = start; wi < weekMenus.length && out.length < 7; wi++) {
    const days = weekMenus[wi].days;
    const from = wi === start ? Math.max(0, days.findIndex((d) => d.today)) : 0;
    for (let di = from; di < days.length && out.length < 7; di++) out.push({ wi, di });
  }
  return out;
}

const key = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");

export function buildPrintPack(
  weekMenus: AppWeekMenu[],
  grocery: AppGrocery | null,
  week?: number | null,
): PrintPack {
  const picked = printDays(weekMenus, week);
  const days: PrintDay[] = [];
  const recipes: PrintRecipe[] = [];
  const seen = new Set<string>();
  const add = (r: PrintRecipe) => {
    const k = key(r.title);
    if (!k || seen.has(k) || (r.method.length === 0 && r.ingredients.length === 0)) return;
    seen.add(k);
    recipes.push(r);
  };

  for (const { wi, di } of picked) {
    const wm = weekMenus[wi];
    const day = wm.days[di];
    days.push({
      week: wm.week,
      dow: day.dow,
      dateLabel: day.dateLabel,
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
  const groups = new Map<string, { item: string; qty?: string }[]>();
  const staples: { item: string; qty?: string }[] = [];
  const have = new Set<string>();
  for (const w of grocery?.weeks ?? []) {
    if (!weeks.includes(w.week)) continue;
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
  }

  return {
    days,
    recipes,
    grocery: [...groups.entries()].map(([category, items]) => ({ category, items })),
    staples,
    weeks,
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
