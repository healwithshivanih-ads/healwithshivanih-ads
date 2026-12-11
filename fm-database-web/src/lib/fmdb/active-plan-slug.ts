import "server-only";
import { loadAllPlans } from "./loader";
import { threadMarkerFor, type ThreadMarker } from "./thread-marker";

/**
 * Resolve the active message-thread marker for a client. Combines:
 *   - Published-plan slug (the natural grouping unit per coach request)
 *   - 28-day window anchor within the plan (file-size mitigation —
 *     each rollup file caps at ~28 days; new window → new file →
 *     no unbounded growth even on chatty clients across long plans)
 *
 * Marker format: `[plan: <slug>] [window: <YYYY-MM-DD>]`
 *   - <slug>      → published-plan slug, or sentinel "prospect"
 *   - <YYYY-MM-DD>→ start of the current 28-day window, anchored to
 *                   plan_period_start (so windows align with the plan
 *                   cycle, not arbitrary calendar dates)
 *
 * The rule itself lives in thread-marker.ts (pure, pinned to its Python twin
 * scripts/thread_marker.py); this wrapper only loads the plans.
 */
export async function getActivePlanSlugForClient(clientId: string): Promise<ThreadMarker> {
  const now = new Date();
  if (!clientId) return threadMarkerFor([], clientId, now);
  const plans = (await loadAllPlans()) as Array<Record<string, unknown>>;
  return threadMarkerFor(plans, clientId, now);
}
