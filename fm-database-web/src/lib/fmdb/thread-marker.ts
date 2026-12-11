/**
 * The rolling message-thread marker, as pure functions.
 *
 * Every message to or from a person (WhatsApp either way, email either way)
 * is appended to ONE rolling session file per published plan per 28-day
 * window. The marker at the head of that session — `[plan: <slug>] [window:
 * <YYYY-MM-DD>]` — is how save-session.py finds the file to append to.
 *
 * Split out of active-plan-slug.ts (which reads plans off disk and is
 * server-only) so the same rule can be tested against its Python twin,
 * `scripts/thread_marker.py`, which `scripts/send-client-email.py` uses to
 * record emails sent from chat. thread-marker.test.ts pins the two together:
 * a drift would file chat-sent emails in a different session from the app's.
 */

/** 28-day window cap on each rollup file. After this many days the next
 *  message starts a fresh session with the next window anchor — keeps file
 *  size + write amplification bounded. */
export const THREAD_WINDOW_DAYS = 28;

export interface ThreadMarker {
  slug: string;
  window_start: string;
  marker: string;
}

/** A plan as the marker needs it (a loaded plan YAML, `_bucket` included). */
export type MarkerPlan = Record<string, unknown>;

// All window computations use UTC explicitly. Previously these helpers
// constructed Dates with the local-timezone constructor (e.g.
// `new Date(year, month, 1)` or `new Date("YYYY-MM-DDT00:00:00")` with no
// trailing Z), which produced DIFFERENT window dates depending on the
// host's timezone. Same client, same day, two different markers — sessions
// fragmented between the IST-local Mac mini coach process and the
// UTC-local Fly intake receiver. Fixed 2026-05-18.

export function utcMonthStart(now: Date): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
    .toISOString()
    .slice(0, 10);
}

/** Start of the current 28-day window, anchored to plan_period_start. */
export function computeWindowStart(planPeriodStart: string | undefined, now: Date): string {
  if (!planPeriodStart) {
    // No plan_period_start known → fall back to month boundaries.
    return utcMonthStart(now);
  }
  // Trailing `Z` forces UTC interpretation; never local.
  const start = new Date(`${planPeriodStart}T00:00:00Z`);
  const diffDays = Math.floor((now.getTime() - start.getTime()) / 86_400_000);
  if (diffDays < 0) {
    // Plan hasn't started yet — anchor at the plan start date
    return planPeriodStart;
  }
  const windowIdx = Math.floor(diffDays / THREAD_WINDOW_DAYS);
  const anchor = new Date(start.getTime() + windowIdx * THREAD_WINDOW_DAYS * 86_400_000);
  return anchor.toISOString().slice(0, 10);
}

/** Prospects (no published plan): windows anchored to the 1st of each
 *  calendar month — predictable rotation, no plan_period_start to base off. */
export function prospectMarker(now: Date): ThreadMarker {
  const monthStart = utcMonthStart(now);
  return {
    slug: "prospect",
    window_start: monthStart,
    marker: `[plan: prospect] [window: ${monthStart}]`,
  };
}

/**
 * The marker for one client, given every plan.
 *
 * Tie-breaker on multiple published plans (shouldn't happen post-
 * auto-supersede, but defensive): highest version, then latest updated_at.
 */
export function threadMarkerFor(
  plans: readonly MarkerPlan[],
  clientId: string,
  now: Date,
): ThreadMarker {
  if (!clientId) return prospectMarker(now);
  const published = plans
    .filter(
      (p) =>
        p.client_id === clientId &&
        ((p.status as string) ?? (p._bucket as string)) === "published",
    )
    .sort((a, b) => {
      const av = (a.version as number) ?? 0;
      const bv = (b.version as number) ?? 0;
      if (av !== bv) return bv - av;
      return String(b.updated_at ?? "").localeCompare(String(a.updated_at ?? ""));
    });
  if (published.length === 0) return prospectMarker(now);

  const slug = (published[0].slug as string) || "prospect";
  const start = published[0].plan_period_start as string | undefined;
  const window_start = computeWindowStart(start, now);
  return {
    slug,
    window_start,
    marker: `[plan: ${slug}] [window: ${window_start}]`,
  };
}
