/**
 * Meals whose grams don't add up, as the drafter's grams check
 * (scripts/menu_grams_audit.py) records them on a pending week menu
 * (plan.app_menu_pending.grams_audit). Pure: shared by the review panel,
 * the approval queue and their server actions.
 */
export interface GramsFinding {
  day?: number;
  slot?: string;
  rule: string;
  severity: "high" | "medium" | "low";
  line: string;
  detail: string;
}

/** The findings worth the coach's eye before approving (high + medium). */
export function gramsToReview(p: { grams_audit?: GramsFinding[] } | null | undefined): GramsFinding[] {
  return (p?.grams_audit ?? []).filter((f) => f.severity === "high" || f.severity === "medium");
}
