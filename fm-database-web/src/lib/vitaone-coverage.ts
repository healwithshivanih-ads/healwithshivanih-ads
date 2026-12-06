/**
 * Pure core of the VitaOne buy-link coverage guardrail (dashboard chip
 * FmVitaoneCoverageChip + scripts/audit-vitaone-covers.py, which must agree).
 *
 * The coach's rule for every supplement buy link: VitaOne first, then FM
 * Nutrition, then anyone else. A LEAK is a supplement prescribed in a live
 * plan of an in-care India client whose Reorder link does NOT land on VitaOne:
 *
 *   - fmnutrition       the 10% store won although VitaOne should
 *   - iherb / amazon /  matcher ranks by match score first and retailer
 *     custom / other    second, so an entry whose `covers` exactly equals the
 *                       plan slug (score 2000) beats a VitaOne entry that only
 *                       matches it loosely. e.g. `zinc_glycinate_iherb`
 *                       covering `zinc-bisglycinate` sent every zinc
 *                       prescription to iHerb (found 6 Dec 2026).
 *
 * Not leaks:
 *   - a per-plan `buy_link` the coach pinned to VitaOne or FM Nutrition (the
 *     app's Reorder button honours that override first);
 *   - `no_buy_link: true` (the client already has it — no button);
 *   - nothing in supplement_links.yaml matches (the app falls back to the
 *     VitaOne shop search);
 *   - international clients (their pool is iHerb by design);
 *   - ACCEPTED_GAPS (verified not stocked by vitaone.in).
 *
 * Lives outside the "use server" file so it is unit-testable and importable.
 */

import { pickLinkEntry, type LinksFile, type LinksEntry } from "@/lib/server-actions/supplement-links-match";

/**
 * Slugs verified NOT stocked by vitaone.in (checked 2026-07-07) — FM Nutrition
 * is the legitimate stockist, so don't nag about them. Trim this list if
 * VitaOne ever adds one of these (then add a VitaOne entry with covers).
 *
 * Keep in sync with ACCEPTED_GAPS in scripts/audit-vitaone-covers.py
 * (vitaone-coverage.test.ts pins the two lists together).
 */
export const ACCEPTED_GAPS: ReadonlySet<string> = new Set<string>([
  "cordyceps",
  "medicinal-mushrooms",
  "taurine",
  "l-theanine",
  "bromelain",
  "chromium",
  "creatine-monohydrate",
  "oregano-oil",
  "saccharomyces-boulardii",
  "zinc-picolinate",
  "indole-3-carbinol",
  "vitamin-k2",
  // FM Nutrition / Autoimmunity Care brand blends — no VitaOne equivalent
  // (verified 2026-07-07; VitaOne's nearest is Gastro Zinc Carnosine, a
  // different single-ingredient product).
  "h-pylori-combo",
  "leaky-gut-care",
]);

/** Retailers whose link is never a leak when the coach pinned it on the plan. */
const PINNED_OK = new Set(["vitaone", "fmnutrition"]);

/** One supplement row of a live plan, as written in the plan YAML. */
export interface CoverageRow {
  supplement_slug?: string;
  buy_link?: unknown;
  no_buy_link?: unknown;
}

/** A live plan of an in-care client, already filtered by the caller. */
export interface CoveragePlan {
  slug: string;
  supplement_protocol?: CoverageRow[] | null;
}

/** A prescribed supplement whose buy link does not land on VitaOne. */
export interface CoverageLeakItem {
  slug: string;
  /** Where the client's Reorder button goes today. */
  source: string;
  /** How many live plans send it there. */
  plans: number;
  /** True when the destination is a coach-pinned per-plan buy_link. */
  pinned: boolean;
}

export function entrySource(e: LinksEntry): string {
  return e.source ?? (e.url?.includes("vitaone") ? "vitaone" : "other");
}

/** Retailer of a bare URL (a per-plan buy_link override). */
export function urlSource(url: string): string {
  const u = url.toLowerCase();
  if (u.includes("vitaone")) return "vitaone";
  if (u.includes("fmnutrition")) return "fmnutrition";
  if (u.includes("iherb")) return "iherb";
  if (u.includes("amzn.to") || u.includes("amazon")) return "amazon";
  return "other";
}

/** Where one plan row's Reorder link goes, or null when there is no link /
 *  only the VitaOne search fallback. Mirrors client-app.ts: override first. */
export function rowDestination(
  links: LinksFile,
  row: CoverageRow,
): { source: string; pinned: boolean } | null {
  if (row.no_buy_link === true) return null;
  const slug = String(row.supplement_slug ?? "").trim();
  const pinnedUrl = typeof row.buy_link === "string" ? row.buy_link.trim() : "";
  if (pinnedUrl) return { source: urlSource(pinnedUrl), pinned: true };
  if (!slug) return null;
  const entry = pickLinkEntry(links, slug, slug);
  if (!entry?.url) return null;
  return { source: entrySource(entry), pinned: false };
}

export function findCoverageLeaks(links: LinksFile, plans: CoveragePlan[]): CoverageLeakItem[] {
  const byKey = new Map<string, CoverageLeakItem>();
  for (const plan of plans) {
    const seen = new Set<string>();
    for (const row of plan.supplement_protocol ?? []) {
      const slug = String(row?.supplement_slug ?? "").trim();
      if (!slug || ACCEPTED_GAPS.has(slug)) continue;
      const dest = rowDestination(links, row);
      if (!dest || dest.source === "vitaone") continue;
      if (dest.pinned && PINNED_OK.has(dest.source)) continue;
      const key = `${slug}\u0000${dest.source}\u0000${dest.pinned}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const cur = byKey.get(key) ?? { slug, source: dest.source, plans: 0, pinned: dest.pinned };
      cur.plans += 1;
      byKey.set(key, cur);
    }
  }
  return [...byKey.values()].sort(
    (a, b) => b.plans - a.plans || a.slug.localeCompare(b.slug) || a.source.localeCompare(b.source),
  );
}
