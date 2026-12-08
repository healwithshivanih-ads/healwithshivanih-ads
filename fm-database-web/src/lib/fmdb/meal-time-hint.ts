/**
 * The plan's own time for a meal, when its `nutrition.meal_timing` names one.
 *
 * The app's slot hints are generic ("Within an hour of waking", "Finish by
 * 7–8 pm"). cl-911 starts work at 3am and his plan says "have a proper
 * breakfast by 7 or 8am"; the app told him "within an hour of waking", which
 * is 4am (8 Dec 2026). When the plan names a clock time for the meal, that
 * phrase wins. Pure, no I/O.
 */
const TIME = String.raw`\d{1,2}(?:[:.]\d{2})?\s*(?:(?:-|–|to|or)\s*\d{1,2}(?:[:.]\d{2})?\s*)?(?:am|pm|a\.m\.|p\.m\.)(?![a-z])`;

export function planMealTime(mealTiming: string | undefined, meal: "breakfast" | "lunch" | "dinner"): string | null {
  const t = (mealTiming ?? "").replace(/\s+/g, " ");
  if (!t) return null;
  const re = new RegExp(String.raw`\b${meal}\b\s*(?:\([^)]*\)\s*)?((?:(?:by|before|at|around|between|from|is|in|the|no later than|not after)\s+){0,3})(${TIME})`, "i");
  const m = t.match(re);
  if (!m) return null;
  const lead = m[1].trim();
  const out = `${meal[0].toUpperCase()}${meal.slice(1)} ${lead ? `${lead} ` : ""}${m[2].trim()}`;
  return out.length <= 60 ? out : null;
}
