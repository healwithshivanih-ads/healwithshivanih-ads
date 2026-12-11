/**
 * What ONE SERVING of a library recipe is, in the units a menu speaks
 * ("3 bhakri", "2.5 bowls", "1 glass", "2 tbsp") — pure, no I/O.
 *
 * WHY (coach, 20 Nov 2026): a recipe's per-serving grams are for ITS serving,
 * which is often not the portion the menu names. Jowar bhakri's serving is
 * ~120 g flour (about 3 bhakris) while the menu says 2; toor dal's serving is
 * 75 g dry dal (about 2.5 katoris) while the menu says 1 bowl. Shown unscaled,
 * a dinner read 141 g of carbs. So the grams are scaled to the menu portion,
 * and the serving is worked out here from the recipe's own ingredient grams.
 *
 * Confident kinds only: flatbreads and batters by flour/dal per piece, dals /
 * grains by dry weight per katori, sabzis by vegetable weight, drinks by the
 * glass, chutneys by the spoon. Soups, salads and anything else return null:
 * their grams then show as "about", never scaled on a guess.
 *
 * A recipe may carry a hand-set `serving_portion: {qty, unit}` and that wins.
 */
import type { NutrientLine } from "./recipe-nutrients";
import { splitDishComponents } from "./dish-components";

export type PortionUnit = "piece" | "bowl" | "glass" | "tbsp";
export interface Portion {
  qty: number;
  unit: PortionUnit;
  /** a menu "cup" can be a drink: the same amount in glasses (1 cup ≈ 0.8 glass) */
  asGlass?: number;
}

/** Category + basis of an ingredient-table key. */
export type FoodInfo = (key: string) => { category?: string; basis?: string } | null;

/** Dry flour / grain / dal per piece, by the bread's name. Home sizes. */
const PIECE_DRY_G: [RegExp, number][] = [
  [/phulka/, 25],
  [/chapati|chapathi|\broti\b/, 30],
  [/bhakri|bhakar/, 40],
  [/thepla/, 35],
  [/paratha|parotta/, 45],
  [/chilla|cheela|chila/, 40],
  [/pesarattu|\badai\b/, 45],
  [/uttapam|uthappam/, 55],
  [/dosa|dosai/, 45],
  [/idli|idly/, 20],
  [/appe\b|appam|paniyaram/, 12],
  [/pancake/, 40],
  [/\bpuri\b|poori/, 20],
];
/** One katori of cooked dal ≈ 30 g dry; of cooked grain ≈ 45 g dry. */
export const DAL_PER_BOWL_G = 30;
export const GRAIN_PER_BOWL_G = 45;
const KHICHDI_PER_BOWL_G = 60;
/** One cup of cooked sabzi ≈ 150 g raw vegetable. */
const VEG_PER_BOWL_G = 150;
const GLASS_G = 250;
const READY_PER_BOWL_G = 160;
const TBSP_G = 15;

const SOUP_RE = /\bsoup\b|rasam|shorba|broth|\bstock\b|chowder|consomm/;
const SALAD_RE = /salad|slaw|kachumber|koshimbir|raita|dressing|vinaigrette/;
const GLASS_RE = /smoothie|lassi|chaas|buttermilk|\bmilk\b|juice|kanji|shake|\bdrink\b|\blatte\b|kadha|\btea\b|infusion|sharbat|\bwater\b/;
const SPOON_RE = /chutney|\bpodi\b|pickle|\bdip\b|thokku|achar|gunpowder|spice mix|masala powder|pesto/;
const KHICHDI_RE = /khichdi|khichri|pongal|bisi bele/;
const SABZI_RE = /sabzi|sabji|bhaji|palya|poriyal|thoran|\bsaag\b|stir.?fry|subzi|usal|curry|kootu|avial/;

const DRY = new Set(["dry", "dried", "raw", "soaked", "sprouted"]);

function roundHalf(q: number): number {
  return Math.round(q * 2) / 2;
}

export function recipePortion(
  name: string,
  lines: NutrientLine[] | undefined,
  servings: number | undefined,
  food: FoodInfo,
  handSet?: unknown,
): Portion | null {
  const hs = handSet as { qty?: unknown; unit?: unknown } | null | undefined;
  if (hs && typeof hs.qty === "number" && hs.qty > 0 && ["piece", "bowl", "glass", "tbsp"].includes(String(hs.unit))) {
    return { qty: hs.qty, unit: hs.unit as PortionUnit };
  }
  if (!lines?.length || !servings || servings <= 0) return null;
  const n = name.toLowerCase();
  const g: Record<string, number> = {};
  let total = 0;
  for (const l of lines) {
    const info = l.key ? food(l.key) : null;
    const cat = info?.category ?? "none";
    // A dal or grain already cooked ("thin dal", cooked rice) is a volume,
    // not dry weight: never divide it by a dry-per-katori figure.
    const bucket = (cat === "dal_legume" || cat === "grain" || cat === "flour") && !DRY.has(info?.basis ?? "dry") ? "ready" : cat;
    const per = (l.g || 0) / servings;
    g[bucket] = (g[bucket] ?? 0) + per;
    total += per;
  }
  const v = (k: string) => g[k] ?? 0;
  const out = (q: number, unit: PortionUnit): Portion | null => {
    if (!Number.isFinite(q) || q <= 0) return null;
    return { qty: Math.max(0.5, Math.min(6, roundHalf(q))), unit };
  };

  if (SOUP_RE.test(n) || SALAD_RE.test(n) || /sandwich|chaat|\btoast\b|\bbowl\b|\bwrap\b/.test(n)) return null;
  for (const [re, per] of PIECE_DRY_G) {
    if (re.test(n)) {
      const dry = v("flour") + v("grain") + v("dal_legume");
      return dry > 0 ? out(dry / per, "piece") : null;
    }
  }
  if (GLASS_RE.test(n)) return out(total / GLASS_G, "glass");
  if (SPOON_RE.test(n)) return out(total / TBSP_G, "tbsp");
  const dal = v("dal_legume");
  const grain = v("grain") + v("flour");
  if (KHICHDI_RE.test(n) && dal + grain > 0) return out((dal + grain) / KHICHDI_PER_BOWL_G, "bowl");
  if (dal + grain >= 8 && v("ready") < 50) return out(dal / DAL_PER_BOWL_G + grain / GRAIN_PER_BOWL_G, "bowl");
  // Already-cooked dal or grain ("thin dal", cooked millet): ~160 g a katori.
  if (v("ready") >= 50 && dal + grain < 8) return out((v("ready") + v("vegetable") + v("leafy")) / READY_PER_BOWL_G, "bowl");
  if (SABZI_RE.test(n)) {
    // Leaves and keys without a category still count: a palak sabzi is mostly
    // leaf. Only the fat is left out of the weight.
    const veg = total - v("oil_fat") - v("spice") - v("condiment");
    return veg >= 25 ? out(veg / VEG_PER_BOWL_G, "bowl") : null;
  }
  return null;
}

/**
 * The menu's portion for one component ("2", "1 bowl", "small bowl", "½ cup",
 * "1 glass", "2 tbsp") in the same units. null when it names none we read.
 */
export function menuPortion(portion: string | undefined): Portion | null {
  // "small bowl, ~4 tbsp": the portion is the part before "~"; the number
  // after it belongs to the gloss. Read whole, it was 4 small bowls — 336 g
  // of pomegranate on cl-911's snack (8 Dec 2026). The gloss is used only
  // when the part before it names no portion ("1 medium fillet, ~120 g").
  const tilde = (portion || "").indexOf("~");
  if (tilde > 0) {
    const head = menuPortion(portion!.slice(0, tilde).replace(/[\s,;]+$/, ""));
    if (head) return head;
  }
  // "150 g tofu + 1 cup": two portions joined; the first one that names a
  // unit we read wins. Read whole, the 150 multiplied the cup — 1,300 g of
  // carbs on one dinner (menu-grams sweep, 8 Dec 2026).
  if ((portion || "").includes("+")) {
    for (const part of portion!.split("+")) {
      const p = menuPortion(part);
      if (p) return p;
    }
    return null;
  }
  const t = (portion || "").toLowerCase().replace(/½/g, "0.5").replace(/¼/g, "0.25").trim();
  if (!t) return null;
  // "250 ml" is a glass and a quarter.
  const ml = t.match(/^(\d+(?:\.\d+)?)\s*ml\b/);
  if (ml) return { qty: parseFloat(ml[1]) / 200, unit: "glass" };
  const num = (() => {
    const f = t.match(/(\d+)\s*\/\s*(\d+)/);
    if (f) return parseInt(f[1], 10) / parseInt(f[2], 10);
    const m = t.match(/\d+(?:\.\d+)?/);
    if (m) return parseFloat(m[0]);
    if (/\bhalf\b/.test(t)) return 0.5;
    if (/\b(a|one)\b/.test(t)) return 1;
    return null;
  })();
  const size = /\bsmall\b/.test(t) ? 0.7 : /\b(large|big)\b/.test(t) ? 1.3 : 1;
  if (/\bcups?\b/.test(t)) return { qty: (num ?? 1) * size, unit: "bowl", asGlass: (num ?? 1) * size * 0.8 };
  if (/\b(bowls?|katoris?|plates?|servings?)\b/.test(t)) return { qty: (num ?? 1) * size, unit: "bowl" };
  if (/\b(glass|glasses|mugs?)\b/.test(t)) return { qty: (num ?? 1) * size, unit: "glass" };
  // "a small handful" of a snack mix: about a quarter cup. (A plain food's
  // handful is weighed in plain-foods.ts before this is reached.)
  if (/\bhandfuls?\b/.test(t)) return { qty: (num ?? 1) * size * 0.25, unit: "bowl" };
  if (/\b(tbsp|tablespoons?)\b/.test(t)) return { qty: num ?? 1, unit: "tbsp" };
  if (/\b(tsp|teaspoons?)\b/.test(t)) return { qty: (num ?? 1) / 3, unit: "tbsp" };
  if (/^\d+(?:\.\d+)?$/.test(t) || /\b(pieces?|pcs?|nos?)\b/.test(t)) return num ? { qty: num, unit: "piece" } : null;
  // "1 medium", "2 small": a count of whole foods (a banana, an apple).
  if (num && /^\d+(?:\.\d+)?\s+(small|medium|large|big)\b/.test(t)) return { qty: num * size, unit: "piece" };
  // "2 eggs", "3 rotis", "1 fillet": a count of the named thing — never a
  // weight or volume ("120 g", "1 l").
  if (num && /^\d+(?:\.\d+)?\s+(?!(?:g|gm|gms|grams?|kg|mg|ml|l|litres?|liters?|oz|kcal|cal)\b)[a-z]/.test(t)) return { qty: num, unit: "piece" };
  return null;
}

/** How many recipe servings the menu portion is; null when the two can't be
 *  compared (then the grams are not scaled and the meal reads "about"). */
export function portionFactor(serving: Portion | null | undefined, menu: Portion | null): number | null {
  if (!serving || !menu) return null;
  // A drink served by the glass, asked for by the bowl ("lassi, 1 small
  // bowl"): a bowl holds about 0.8 of a glass, as a cup does.
  const qty =
    serving.unit === menu.unit
      ? menu.qty
      : serving.unit === "glass" && menu.asGlass
        ? menu.asGlass
        : serving.unit === "glass" && menu.unit === "bowl"
          ? menu.qty * 0.8
          : null;
  if (qty === null) return null;
  const f = qty / serving.qty;
  return Number.isFinite(f) && f > 0 ? f : null;
}

const PORTION_UNIT_WORDS = new Set([
  "g", "gm", "gms", "grams", "kg", "ml", "cup", "cups", "bowl", "bowls", "katori", "katoris", "plate", "plates",
  "glass", "glasses", "mug", "mugs", "tbsp", "tsp", "piece", "pieces", "pcs", "nos", "small", "medium", "large",
  "big", "about", "approx", "handful", "serving", "servings", "half", "one", "two", "three", "a", "of", "to",
]);
const foldWords = (s: string) =>
  s.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter(Boolean).map((w) => w.replace(/(\w{3})s$/, "$1"));

/**
 * "Your portion: …" for a recipe sheet — the MENU's portion of the dish the
 * recipe makes. A recipe sheet says "3 eggs, serves 2" or "500 g chicken for
 * 2" while the menu gives this client 2 eggs or ~120 g (cl-911, 8 Dec 2026);
 * without this line the sheet reads as the amount to eat. The component is
 * picked by the recipe title's words; undefined when the menu names no
 * portion for it.
 */
export function yourPortionLine(dish: string, recipeTitle: string): string | undefined {
  const rt = new Set(foldWords(recipeTitle).filter((w) => w.length >= 3));
  let best: { title: string; portion: string; n: number } | null = null;
  for (const c of splitDishComponents(dish ?? "")) {
    if (!c.portion) continue;
    const n = foldWords(c.title).filter((w) => rt.has(w)).length;
    if (n > 0 && (!best || n > best.n)) best = { title: c.title, portion: c.portion, n };
  }
  if (!best) return undefined;
  const p = best.portion.replace(/^\(|\)$/g, "").trim();
  const names = foldWords(p).some((w) => /[a-z]/.test(w) && w.length >= 3 && !PORTION_UNIT_WORDS.has(w));
  return names ? p : `${best.title}, ${p}`;
}
