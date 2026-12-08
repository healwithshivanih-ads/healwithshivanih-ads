/**
 * What each stage of care shows in the client app — THE one table.
 *
 * Why this exists (coach, 8 Dec 2026): a maintenance client (cl-019) was
 * shown a shopping list, a day-by-day row and a cook-ahead line, because
 * maintenance fell through to the programme's screens wherever nobody had
 * written `if maintenance`. Stage rules lived as scattered checks (exercise
 * sessions here, the start card there), so every new screen defaulted to
 * the full programme. Now a screen asks `shows(mode, surface)`, and the
 * stage decides — never the client, never a one-off check.
 *
 * Adding a screen: add its Surface here and decide, per stage, whether it
 * shows. app-surfaces.test.ts pins the coach's decisions, so a change to
 * what a stage shows is a deliberate edit to this table, reviewed as one.
 *
 * Per-client differences belong in the client's DATA (their plan, their
 * menu, `app_kind` on a practice), never in which screens their stage gets.
 */

import type { AppMode } from "./app-mode";

export type Surface =
  /** the Today/Wed/Thu… row that steps through the menu's days */
  | "dayRow"
  /** "Cook for 3 days" / tomorrow's prep line under the day row */
  | "cookAhead"
  /** the shopping list, its Everything row and the menu's list button */
  | "shoppingList"
  /** "Print your week": menu, recipes and shopping list */
  | "printWeek"
  /** the getting-ready card before Day 1 */
  | "startCard"
  /** the movement / strength-session module */
  | "movement"
  /** the weekly check-in */
  | "weeklyCheckin"
  /** the monthly check-in, the month's card, the back on track plan, renewal */
  | "monthlyCheckin"
  | "monthCard"
  | "backOnTrack"
  | "renew"
  /** "Week 7 of 12" and anything counted week by week */
  | "weekCount";

const PROGRAMME: readonly Surface[] = [
  "dayRow", "cookAhead", "shoppingList", "printWeek", "startCard", "movement", "weeklyCheckin", "weekCount",
];

/** Maintenance, as the coach approved it on 6 Dec 2026 (canvas "Maintenance
 *  clients: new app mock-ups"): light-touch — a seasonal menu with recipes and
 *  swaps, a shorter day, the month's card, the back on track plan, a monthly
 *  check-in, tests, renewal. No week count, no movement module (7 Sep 2026),
 *  no shopping list, no cook-ahead, no day row (8 Dec 2026). */
const MAINTENANCE: readonly Surface[] = ["monthlyCheckin", "monthCard", "backOnTrack", "renew"];

export const STAGE_SURFACES: Readonly<Record<AppMode, ReadonlySet<Surface>>> = {
  ACTIVE: new Set(PROGRAMME),
  // The last two weeks of the programme: still the programme.
  REVIEW: new Set(PROGRAMME),
  MAINTENANCE: new Set(MAINTENANCE),
  // GRACE is the same app as maintenance, with one line saying when access ends.
  GRACE: new Set(MAINTENANCE),
  // After it all runs out: the programme-complete screen only.
  LIBRARY: new Set<Surface>(),
};

/** Does this stage show this surface? Unknown modes show nothing extra. */
export function shows(mode: AppMode | string | null | undefined, surface: Surface): boolean {
  const set = STAGE_SURFACES[(mode ?? "") as AppMode];
  return set ? set.has(surface) : false;
}
