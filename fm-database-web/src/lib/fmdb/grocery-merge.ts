/**
 * grocery-merge.ts — one line per food in a week's shopping list.
 *
 * The stored list (scripts/generate-grocery-list.py, Haiku) sometimes names the
 * same food twice in one week: "Dahi (Plain yoghurt) · 400 g" as a staple and
 * "Dahi (Plain yogurt/curd) · 1.2 kg" for the recipes (cl-911, Dec 2026), or
 * "Ande (Eggs)" and "Eggs". A client reads that as two things to buy. Lines are
 * the same food when their names match before the bracket, or when one line's
 * bracketed English names the other ("Ande (Eggs)" ~ "Eggs"). Amounts in the
 * same kind of unit are added up; anything else is kept side by side.
 *
 * Distinct foods that share a word stay apart on purpose: the key is the WHOLE
 * name before the bracket, so "Methi" ≠ "Methi seeds", "Chana" ≠ "Kabuli chana",
 * "Dhania" ≠ "Dhania powder". Pure: no I/O.
 */
import type { GroceryItem } from "./client-app";

/** Bracketed words too generic to identify a food on their own. */
const GENERIC = new Set(["fresh", "dried", "dry", "organic", "whole", "medium", "small", "large", "unsalted", "raw", "plain"]);

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

/** "Ande (Eggs)" → { head: "ande", alias: "eggs" }; "Payaj (Onion, fresh)" → alias "onion". */
function names(item: string): { head: string; alias?: string } {
  const m = item.match(/^([^(]*)\(([^)]*)\)?/);
  const head = norm((m ? m[1] : item).split(",")[0]);
  const inner = m ? norm(m[2].split(",")[0]) : "";
  const alias = inner.length >= 3 && !GENERIC.has(inner) ? inner : undefined;
  return { head, alias };
}

type Dim = "mass" | "vol" | "count";
const UNITS: Record<string, { dim: Dim; base: number }> = {
  g: { dim: "mass", base: 1 }, gm: { dim: "mass", base: 1 }, gms: { dim: "mass", base: 1 }, gram: { dim: "mass", base: 1 }, grams: { dim: "mass", base: 1 },
  kg: { dim: "mass", base: 1000 }, kgs: { dim: "mass", base: 1000 },
  ml: { dim: "vol", base: 1 }, l: { dim: "vol", base: 1000 }, litre: { dim: "vol", base: 1000 }, litres: { dim: "vol", base: 1000 }, liter: { dim: "vol", base: 1000 }, liters: { dim: "vol", base: 1000 },
  "": { dim: "count", base: 1 }, piece: { dim: "count", base: 1 }, pieces: { dim: "count", base: 1 }, pcs: { dim: "count", base: 1 },
};

/** "1.2 kg" → { dim: mass, n: 1200 }; "6 pieces" → count 6; "small replenish" → null. */
export function parseQty(q: string | undefined): { dim: Dim; n: number } | null {
  const m = (q ?? "").trim().match(/^(\d+(?:\.\d+)?)\s*([a-z]*)\b/i);
  if (!m) return null;
  const u = UNITS[m[2].toLowerCase()];
  return u ? { dim: u.dim, n: Number(m[1]) * u.base } : null;
}

function fmt(dim: Dim, n: number): string {
  const r = (x: number) => String(Math.round(x * 100) / 100);
  if (dim === "mass") return n >= 1000 ? `${r(n / 1000)} kg` : `${r(n)} g`;
  if (dim === "vol") return n >= 1000 ? `${r(n / 1000)} litres` : `${r(n)} ml`;
  return r(n);
}

/** Two amounts for the same food, as one. */
export function addQty(a: string | undefined, b: string | undefined): string | undefined {
  if (!a) return b;
  if (!b) return a;
  const pa = parseQty(a);
  const pb = parseQty(b);
  if (pa && pb && pa.dim === pb.dim) return fmt(pa.dim, pa.n + pb.n);
  return `${a} + ${b}`;
}

/** One week's items with each food on one line, in first-seen order. */
export function mergeGroceryLines(items: GroceryItem[]): GroceryItem[] {
  const out: GroceryItem[] = [];
  const byKey = new Map<string, GroceryItem>();
  for (const it of items) {
    const { head, alias } = names(it.item ?? "");
    if (!head) continue;
    const into = byKey.get(head) ?? (alias ? byKey.get(alias) : undefined);
    if (!into) {
      const copy: GroceryItem = { ...it, ...(it.for ? { for: [...it.for] } : {}) };
      out.push(copy);
      byKey.set(head, copy);
      if (alias && !byKey.has(alias)) byKey.set(alias, copy);
      continue;
    }
    const qty = addQty(into.qty, it.qty);
    if (qty) into.qty = qty;
    // Something still to buy outweighs "you probably have this".
    if (into.staple && !it.staple) into.staple = false;
    if ((!into.category || into.category === "Other") && it.category) into.category = it.category;
    if (it.for?.length) into.for = [...new Set([...(into.for ?? []), ...it.for])];
    if (!byKey.has(head)) byKey.set(head, into);
    if (alias && !byKey.has(alias)) byKey.set(alias, into);
  }
  return out;
}
