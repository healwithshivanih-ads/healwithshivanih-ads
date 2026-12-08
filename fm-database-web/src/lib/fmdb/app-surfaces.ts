/**
 * What each stage of care shows in the client app — THE one table.
 *
 * Why this exists (coach, 8 Dec 2026): a maintenance client (cl-019) was
 * shown a shopping list, a day-by-day row and a cook-ahead line, because
 * maintenance fell through to the programme's screens wherever nobody had
 * written `if maintenance`. Stage rules lived as scattered checks, so every
 * new screen defaulted to the full programme and fixes came piece by piece.
 * The coach asked for one source of truth for EVERY stage, programme
 * included: every screen in the app is a Surface below, and each stage lists
 * the screens it gets. A screen asks `shows(mode, surface)`; it never tests
 * the mode itself (app-surfaces.test.ts fails one that does).
 *
 * Two kinds of condition, kept apart:
 *   - the STAGE decides whether a screen exists at all (this table);
 *   - the client's DATA decides whether it has anything to show (a menu, a
 *     supplement, a test). "No menu yet" hides the menu row; it is never a
 *     reason for a stage to get a different set of screens.
 * Per-client choices live in the client's data (their plan, `app_kind` on a
 * practice), never in which screens their stage gets.
 *
 * Adding a screen: add its Surface, put it in each stage's list (or leave it
 * out on purpose), and update the pins in app-surfaces.test.ts.
 */

import type { AppMode } from "./app-mode";

export type Surface =
  // ── Today ──────────────────────────────────────────────────────────────
  /** the Today/Wed/Thu… row that steps through the menu's days */
  | "dayRow"
  /** "Cook for 3 days" / tomorrow's prep line under the day row */
  | "cookAhead"
  /** the getting-ready card before Day 1 */
  | "startCard"
  /** "Week 7 of 12" and anything counted week by week */
  | "weekCount"
  // ── Everything: start here ─────────────────────────────────────────────
  | "howItWorks"
  | "largerText"
  // ── Your plan ──────────────────────────────────────────────────────────
  | "planRules"
  | "eatingOut"
  // ── Food ───────────────────────────────────────────────────────────────
  /** the menu: every meal, day by day, with recipes and swaps */
  | "menu"
  /** the shopping list, its Everything row and the menu's list button */
  | "shoppingList"
  /** "Print your week": menu, recipes and shopping list */
  | "printWeek"
  // ── Each week / each month ─────────────────────────────────────────────
  | "weeklyCheckin"
  | "monthlyCheckin"
  | "monthCard"
  | "backOnTrack"
  | "renew"
  | "results"
  | "labs"
  /** the movement / strength-session module */
  | "movement"
  // ── Supplements ────────────────────────────────────────────────────────
  | "supplements"
  | "orderSupplements"
  // ── You ────────────────────────────────────────────────────────────────
  | "vitals"
  | "travel"
  | "progress"
  | "record"
  | "reminders"
  | "homeScreen"
  | "trackToggle";

/** Every stage gets these: the app itself, the plan's rules, the client's
 *  results and tests, their supplements, and the "You" screens. */
const COMMON: readonly Surface[] = [
  "howItWorks", "largerText",
  "planRules", "eatingOut",
  "menu",
  "results", "labs",
  "supplements", "orderSupplements",
  "vitals", "travel", "progress", "record", "reminders", "homeScreen", "trackToggle",
];

/** The programme (Sequoya / Sequoya+, 12 or 24 weeks): the weekly machinery. */
const PROGRAMME: readonly Surface[] = [
  ...COMMON,
  "dayRow", "cookAhead", "startCard", "weekCount",
  "shoppingList", "printWeek",
  "weeklyCheckin", "movement",
];

/** Maintenance, as the coach approved it on 6 Dec 2026 (canvas "Maintenance
 *  clients: new app mock-ups"): light-touch — a seasonal menu with recipes and
 *  swaps, a shorter day, the month's card, the back on track plan, a monthly
 *  check-in, tests, renewal. No week count, no movement module (7 Sep 2026),
 *  no shopping list, no print, no cook-ahead, no day row (8 Dec 2026). */
const MAINTENANCE: readonly Surface[] = [
  ...COMMON,
  "monthlyCheckin", "monthCard", "backOnTrack", "renew",
];

/** After it all runs out: the programme-complete screen — recipes, supplement
 *  links, test booking (6 Dec 2026 canvas note). Nothing that keeps running. */
const LIBRARY: readonly Surface[] = [
  "howItWorks", "largerText", "results", "labs", "supplements", "orderSupplements", "homeScreen",
];

export const STAGE_SURFACES: Readonly<Record<AppMode, ReadonlySet<Surface>>> = {
  ACTIVE: new Set(PROGRAMME),
  // The last two weeks of the programme: still the programme.
  REVIEW: new Set(PROGRAMME),
  MAINTENANCE: new Set(MAINTENANCE),
  // GRACE is the same app as maintenance, with one line saying when access ends.
  GRACE: new Set(MAINTENANCE),
  LIBRARY: new Set(LIBRARY),
};

/** Does this stage show this surface? Unknown modes show nothing extra. */
export function shows(mode: AppMode | string | null | undefined, surface: Surface): boolean {
  const set = STAGE_SURFACES[(mode ?? "") as AppMode];
  return set ? set.has(surface) : false;
}
