"use server";

/**
 * getVitaoneCoverageStatus — standing guardrail for buy-link leaks.
 *
 * The coach's rule: VitaOne first (30% commission), then FM Nutrition (10%),
 * then anyone else. The matcher ranks by match SCORE first and retailer second,
 * so leaks come from DATA coverage: a supplement prescribed in a live plan
 * whose Reorder link goes to FM Nutrition, iHerb, Amazon or another store
 * because an exact `covers` on that entry outscores a looser VitaOne match, or
 * the VitaOne product has no `covers` at all. The rules for what counts live
 * in the pure core `@/lib/vitaone-coverage` (shared with the tests and
 * mirrored by scripts/audit-vitaone-covers.py, the Monday email).
 *
 * Only clients IN CARE, through the one lifecycle resolver, and only their live
 * plan — a lapsed client's plan stays in published/ forever and must not light
 * the chip. International clients are skipped: iHerb is their store by design.
 *
 * Live-computed on every dashboard load — no cron, always current, $0.
 * Defensive: any failure returns the empty status so the chip simply hides.
 */

import { promises as fs } from "fs";
import path from "path";
import { getPlansRoot } from "@/lib/fmdb/paths";
import { loadAllClients, loadAllPlans } from "@/lib/fmdb/loader";
import { loadDecisions } from "@/lib/fmdb/renewal-queue";
import { istTodayYmd } from "@/lib/fmdb/contact-gate-server";
import { resolveLifecycles, isInCare, type LifecyclePlanLike } from "@/lib/fmdb/lifecycle";
import { isInternationalClient, type LinksFile } from "@/lib/server-actions/supplement-links-match";
import { findCoverageLeaks, type CoverageLeakItem, type CoveragePlan } from "@/lib/vitaone-coverage";

export interface VitaoneCoverageStatus {
  leaks: number;
  leakItems: CoverageLeakItem[];
}

const EMPTY: VitaoneCoverageStatus = { leaks: 0, leakItems: [] };

export async function getVitaoneCoverageStatus(): Promise<VitaoneCoverageStatus> {
  try {
    const root = getPlansRoot();
    const { default: yaml } = await import("js-yaml");
    const links =
      ((yaml.load(await fs.readFile(path.join(root, "supplement_links.yaml"), "utf-8")) as LinksFile) ?? {});

    const [allClients, plans] = await Promise.all([loadAllClients(), loadAllPlans()]);
    const clients = allClients.filter((c) => (c as { archived?: unknown }).archived !== true);
    const lifecycle = resolveLifecycles(
      clients as unknown as Parameters<typeof resolveLifecycles>[0],
      plans as unknown as LifecyclePlanLike[],
      istTodayYmd(),
      { decisions: loadDecisions() },
    );

    const livePlanSlugs = new Set<string>();
    for (const c of clients) {
      const lc = lifecycle.get(c.client_id);
      if (!lc || !isInCare(lc) || !lc.planSlug) continue;
      if (isInternationalClient((c as { country?: unknown }).country)) continue;
      livePlanSlugs.add(lc.planSlug);
    }
    const live = plans.filter(
      (p) => p._bucket === "published" && livePlanSlugs.has(p.slug),
    ) as unknown as CoveragePlan[];

    const leakItems = findCoverageLeaks(links, live);
    return { leaks: leakItems.length, leakItems };
  } catch {
    return EMPTY;
  }
}
