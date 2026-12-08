/**
 * Grams of protein, carbs, fat and fibre on the client's menu — pure, no I/O.
 *
 * WHY (coach, 20 Nov 2026, docs/client-app-redesign/BUILD-PLAN.md "Nutrients
 * and daily targets"): the new app shows these four in grams on every dish it
 * suggests, and the day's menu total. Calories are not shown.
 *
 * HONESTY RULES
 *  - A number comes only from a library recipe's own figures
 *    (nutrients_per_serving, computed from its ingredients), and only when
 *    that computation covered at least MIN_COVERAGE of the recipe by weight.
 *    A component with no such recipe gets no number — never the rough
 *    fallback table a coach screen may use.
 *  - Garnish, tempering, water and supplements count as nothing, not as
 *    missing.
 *  - A meal or day with any missing component is marked `complete: false`;
 *    the screen then says "about" and names nothing as missed.
 */

import { menuPortion, portionFactor, type Portion } from "./recipe-portion";

export interface Macros {
  protein_g: number;
  carbs_g: number;
  fat_g: number;
  fibre_g: number;
}

export interface MealMacros extends Macros {
  /** every counted component had a recipe figure */
  complete: boolean;
}

/** Below this, a recipe's figures leave out too much of it to show. */
export const MIN_COVERAGE = 90;
/** Calories in ONE menu portion (a bowl, a piece, a glass) above which a
 *  recipe's figures are a data error — a "mustard greens" sabzi whose
 *  ingredients matched mustard SEEDS. Such a recipe shows no grams. */
export const MAX_PORTION_KCAL = 700;

export const MACRO_KEYS = ["protein_g", "carbs_g", "fat_g", "fibre_g"] as const;

/** A recipe's per-serving macros, or null when they are missing or too thin. */
export function macrosFromServing(per: Record<string, unknown> | null | undefined, coveragePct: unknown): Macros | null {
  if (!per || typeof per !== "object") return null;
  const cov = Number(coveragePct);
  if (!Number.isFinite(cov) || cov < MIN_COVERAGE) return null;
  const out = {} as Macros;
  for (const k of MACRO_KEYS) {
    const v = Number((per as Record<string, unknown>)[k]);
    if (!Number.isFinite(v) || v < 0) return null;
    out[k] = v;
  }
  return out;
}

/** A recipe's grams per serving, and what one serving is in menu units. */
export interface MacroHit {
  m: Macros;
  portion: Portion | null;
  /** the recipe the figures are from (for the plain-food guard below) */
  title?: string;
  /** the recipe's kcal per serving, scaled by the same portion factor */
  kcal?: number;
}
export type MacroLookup = (component: string) => MacroHit | null;

function norm(s: string): string {
  return s
    .toLowerCase()
    .replace(/\([^)]*\)/g, " ")
    .replace(/[^a-z\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Name → macros, longest recipe name first so "coconut curd" beats "curd".
 *  Same matching as the calorie lookup (calorie-estimate.ts), so a dish gets
 *  its grams from the recipe its calories already come from. */
export function buildMacroLookup(
  recipes: { title: string; aliases?: string[]; macros?: Macros; portion?: Portion | null; kcal?: number }[],
): MacroLookup {
  const idx: { name: string; hit: MacroHit }[] = [];
  for (const r of recipes) {
    if (!r.macros) continue;
    if (r.kcal && r.kcal / (r.portion?.qty ?? 1) > MAX_PORTION_KCAL) continue;
    for (const n of [r.title, ...(r.aliases ?? [])]) {
      const name = norm(n || "");
      if (name.length >= 5) idx.push({ name, hit: { m: r.macros, portion: r.portion ?? null, title: r.title, kcal: r.kcal } });
    }
  }
  idx.sort((a, b) => b.name.length - a.name.length);
  return (component: string) => {
    const c = norm(component);
    if (c.length < 5) return null;
    for (const e of idx) if (c === e.name || ` ${c} `.includes(` ${e.name} `)) return e.hit;
    return null;
  };
}

/** Components that carry no meaningful macros: supplements, water, garnish
 *  and tempering. Counted as zero, never as missing — but only when EVERY word
 *  is one of these, so "moong dal with ginger" is still a dish. */
const NOTHING_WORD =
  /^(magnesium|glycinate|capsules?|tablets?|supplements?|probiotics?|omega|vitamins?|sublingual|water|warm|plain|lemon|lime|ginger|garlic|coriander|cilantro|mint|curry|leaf|leaves|hing|asafoetida|turmeric|haldi|cumin|mustard|seeds?|jeera|tempering|tadka|garnish|herbs?|spices?|masala|rock|black|salt|pepper|chill?ies|chill?i|to|taste|pinch|squeeze|drizzle|sprinkle|seasoning|fresh|few|a|of|and|with|some|crushed|chopped|grated|juice|slice|slices|clove|cloves|sprig|sprigs)$/;

export function isNothing(component: string): boolean {
  const words = norm(component).split(" ").filter(Boolean);
  return words.length > 0 && words.every((w) => NOTHING_WORD.test(w));
}

/** The menu asks for the food PLAIN ("plain dry-roasted chana", "unsalted
 *  peanuts") but the recipe that matched is a seasoned dish (masala-roasted
 *  chana). cl-911, 8 Dec 2026: "a small handful" of plain chana counted a whole
 *  serving of the masala recipe — 111 g of carbs on one snack. Such a hit is
 *  skipped and the plain food's own figures are used (plain-foods.ts). */
const SAYS_PLAIN = /\b(plain|unsalted|no[- ]salt|salt[- ]free|without salt)\b/i;
const SEASONED = /\b(masala|spiced|spicy|salted|chaat|tadka|tempered|seasoned|namkeen|fried|tikka|bhel)\b/i;
/** "no salt or chaat masala" names what to leave OUT: its words must not
 *  count as asking for a masala dish (cl-911, 8 Dec 2026 — the guard above
 *  missed his snack because "masala" sat inside the "no …"). */
const NEGATED = /\b(?:no|without|avoid|skip|minus)\b[^,;()+]*/gi;
export function plainMismatch(component: string, portion: string | undefined, hit: MacroHit | null): boolean {
  if (!hit?.title) return false;
  const said = `${component} ${portion ?? ""}`;
  if (!SAYS_PLAIN.test(said)) return false;
  const m = hit.title.match(SEASONED);
  const asked = said.replace(NEGATED, " ");
  return !!m && !new RegExp(`\\b${m[1]}\\b`, "i").test(asked);
}

/** "plain curd with 2 tbsp ground flaxseed" is two foods: the curd at the
 *  menu's portion and the spoonfuls added to it. Read whole, the plain-food
 *  lookup took the longest name in it (flaxseed) at the bowl portion — a
 *  120 g bowl of flaxseed, 63 g of fat on cl-911's lunch (8 Dec 2026). */
const WITH_SPOONS = /^(.*\S)\s+with\s+(\d+(?:\.\d+)?|\d+\s*\/\s*\d+|a|one|two|three)\s+(tbsp|tablespoons?|tsp|teaspoons?)\s+(?:of\s+)?(.+)$/i;
const WORD_NUM: Record<string, string> = { a: "1", one: "1", two: "2", three: "3" };
/** "Morning tea and biscuit (1 cup + 2 biscuits)": two foods, each with its
 *  own portion. Read as one, it was a cup of tea and the biscuits went
 *  uncounted (cl-014, 8 Dec 2026). */
const PAIRED = /^(.*\S)\s+(?:and|&)\s+(\S.*)$/i;
export function splitSpoonAddOn(comp: { title: string; portion?: string }): { title: string; portion?: string }[] {
  const pp = (comp.portion || "").split(/\s+\+\s+/);
  const pm = (comp.title || "").match(PAIRED);
  // Only when the second portion names the second food ("2 biscuits"): a
  // recipe like "Paneer and sprouted chana sabzi (150 g paneer + 1 cup)" stays whole.
  const last = (pm?.[2].toLowerCase().match(/[a-z]+/g) ?? []).pop() ?? "";
  const names2 = last.length >= 3 && pp.length === 2 && pp[1].toLowerCase().includes(last.slice(0, 5));
  if (pm && names2 && !/\band\b|&/i.test(pm[1]) && !/\band\b|&/i.test(pm[2])) {
    return [{ title: pm[1], portion: pp[0] }, { title: pm[2], portion: pp[1] }];
  }
  const m = (comp.title || "").match(WITH_SPOONS);
  if (!m) return [comp];
  const n = WORD_NUM[m[2].toLowerCase()] ?? m[2];
  return [{ title: m[1], portion: comp.portion }, { title: m[4], portion: `${n} ${m[3]}` }];
}

/** One meal's components (title + the menu's portion) → its grams, each
 *  recipe scaled from ITS serving to the menu's portion (recipe-portion.ts).
 *  A component whose portion can't be compared keeps one serving and makes
 *  the meal "about". null when nothing in it has a figure. */
export function mealMacros(
  components: { title: string; portion?: string }[],
  lookup: MacroLookup,
  plain?: (title: string, portion: string | undefined) => Macros | null,
): MealMacros | null {
  const sum: Macros = { protein_g: 0, carbs_g: 0, fat_g: 0, fibre_g: 0 };
  let found = 0;
  let unsure = 0;
  for (const comp of components.flatMap(splitSpoonAddOn)) {
    const c = (comp.title || "").trim();
    if (!c) continue;
    const found0 = lookup(c);
    const hit = plainMismatch(c, comp.portion, found0) ? null : found0;
    if (hit) {
      found += 1;
      const f = portionFactor(hit.portion, menuPortion(comp.portion));
      if (f === null) unsure += 1;
      for (const k of MACRO_KEYS) sum[k] += hit.m[k] * (f ?? 1);
    } else if (!isNothing(c)) {
      // A plain food (curd, almonds, fruit) with a portion: the ingredient
      // table's figures for that weight (plain-foods.ts).
      const pm = plain?.(c, comp.portion);
      if (pm) {
        found += 1;
        for (const k of MACRO_KEYS) sum[k] += pm[k];
      } else {
        unsure += 1;
      }
    }
  }
  if (!found) return null;
  return { ...roundMacros(sum), complete: unsure === 0 };
}

/** One meal's calories, matched and scaled EXACTLY as its grams are
 *  (mealMacros): a recipe's kcal per serving times the menu's portion of it,
 *  a plain food's kcal per 100 g times its weight. Only a component the grams
 *  engine can't place falls back to `fallback` (calorie-estimate.ts's
 *  typical-portion table), so a day is never under-counted.
 *
 *  Before this the app took a matched recipe's calories for ONE WHOLE
 *  SERVING whatever the menu asked for, and plain foods from a fixed table:
 *  cl-911's lunch read 981 kcal while its grams added up to ~755, and the
 *  banana in "Banana (1 medium) + walnuts" was not counted (8 Dec 2026). */
export function mealKcal(
  components: { title: string; portion?: string }[],
  lookup: MacroLookup,
  plain: ((title: string, portion: string | undefined) => (Macros & { kcal?: number }) | null) | undefined,
  fallback: (raw: string) => number,
): number {
  let sum = 0;
  for (const comp of components.flatMap(splitSpoonAddOn)) {
    const c = (comp.title || "").trim();
    if (!c) continue;
    const found0 = lookup(c);
    const hit = plainMismatch(c, comp.portion, found0) ? null : found0;
    if (hit?.kcal && hit.kcal > 0) {
      const f = portionFactor(hit.portion, menuPortion(comp.portion));
      sum += hit.kcal * (f ?? 1);
      continue;
    }
    if (isNothing(c)) continue;
    const pm = plain?.(c, comp.portion);
    if (pm && typeof pm.kcal === "number" && pm.kcal > 0) {
      sum += pm.kcal;
      continue;
    }
    sum += fallback(comp.portion ? `${c} (${comp.portion})` : c);
  }
  return Math.round(sum);
}

export function roundMacros(m: Macros): Macros {
  return {
    protein_g: Math.round(m.protein_g),
    carbs_g: Math.round(m.carbs_g),
    fat_g: Math.round(m.fat_g),
    fibre_g: Math.round(m.fibre_g),
  };
}

/** The day's menu total. `complete` only when every meal was complete AND
 *  every meal had numbers. */
export function dayMacros(meals: { macros?: MealMacros | null }[]): MealMacros | null {
  const sum: Macros = { protein_g: 0, carbs_g: 0, fat_g: 0, fibre_g: 0 };
  let any = false;
  let complete = true;
  for (const m of meals) {
    if (!m.macros) {
      complete = false;
      continue;
    }
    any = true;
    if (!m.macros.complete) complete = false;
    for (const k of MACRO_KEYS) sum[k] += m.macros[k];
  }
  return any ? { ...roundMacros(sum), complete } : null;
}

/** "Protein 18 g · Carbs 42 g · Fat 9 g · Fibre 6 g" */
export function gramsLine(m: Macros): string {
  return `Protein ${m.protein_g} g · Carbs ${m.carbs_g} g · Fat ${m.fat_g} g · Fibre ${m.fibre_g} g`;
}

/** One meal's line; "About:" in front when part of it has no figure. */
export function macroLine(m: MealMacros): string {
  return m.complete ? gramsLine(m) : `About: ${gramsLine(m)}`;
}

/** The coach's per-client switch (client.yaml#app_nutrients). Set → that.
 *  Unset → on, except for a "gentle" client (anxiety, SSRI/benzo or
 *  eating-disorder signal; food-diary-balance.ts diaryGentle), who never sees
 *  grams unless the coach turns them on. */
export function nutrientsShown(client: Record<string, unknown> | null | undefined, gentle: boolean): boolean {
  const v = (client as { app_nutrients?: unknown } | null)?.app_nutrients;
  if (typeof v === "boolean") return v;
  return !gentle;
}
