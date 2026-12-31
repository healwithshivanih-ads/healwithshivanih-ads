import { classifyPracticeKind, partOfDay, supplementCadence, weeklyDueToday, type DayPart, type NotDaily } from "./practice-kind";
import { releasedResults, type AppResults } from "./released-results";
import { withArrivedResults } from "./lab-order-arrived";
import { releasedProgress, type AppProgressShare } from "./progress-view";
import { pickEatingOutGuide, type AppEatingOut } from "./eating-out";
import { type DairyClient, resolveDairy, treatsAsAllergy } from "./dairy-reaction";
import "server-only";

/**
 * Client companion app ("The Ochre Tree" PWA) — server-side data assembly.
 *
 * Builds the app payload the /app/[token] screens render, entirely from
 * REAL coach-authored sources. Nothing clinical is invented here:
 *
 *   - published plan YAML        → supplements, practices, nutrition tiers,
 *                                  education lessons, lab orders, phases,
 *                                  assigned remedies, ayurveda block
 *   - the plan's letter (.md)    → meal week tables, recipes, per-supplement
 *                                  client-voiced "why" + buy links, remedies
 *                                  blurbs, roadmap phase notes, watch list
 *   - client.yaml                → identity, dosha constitution, goals,
 *                                  dietary preference, contact
 *   - catalogue home_remedies/   → the 198-remedy library (route/dosha/virya)
 *   - catalogue cooking_adjustments/ → cooking guidance cards
 *   - sessions/                  → weekly check-in / poll history → journey +
 *                                  symptom-score points
 *
 * Auth: the caller resolves a plan letter_token first (lookupLetterToken) —
 * same public-token posture as /letter/<token>.
 */

import fs from "node:fs/promises";
import path from "node:path";
import yaml from "js-yaml";
import { getPlansRoot, getCataloguePath } from "@/lib/fmdb/paths";
import { courseAccessEnded, resolveGuidedSubscriberByToken } from "@/lib/fmdb/guided-tier";
import { buildGuidedAppData } from "@/lib/fmdb/guided-app";
import { buildClientCourse, buildCourseAppData, type AppCourse } from "@/lib/fmdb/course-app";
import { getCourse } from "@/lib/fmdb/courses";
import { buildAvoidFilter } from "@/lib/fmdb/foods-to-avoid";
import {
  cyclePhaseForDisplay,
  PHASE_LABELS,
  PHASE_NOTES,
} from "@/lib/fmdb/cycle-phase";
import { adaptRecipeForAvoids } from "@/lib/fmdb/recipe-adapt";
import { rankSwaps, type RankedSwap } from "@/lib/fmdb/swap-ranking";
import {
  loadNutrientTable,
  recomputeWithoutSync,
  type LoadedTable,
  type NutrientLine,
} from "@/lib/fmdb/recipe-nutrients";
import { slugify } from "@/lib/fmdb/deferred-items";
import { collectMeasurementSnapshots, latestMeasurements } from "@/lib/fmdb/measurements";
import { resolveTravelGuide, coerceGuide, type TravelGuide } from "@/lib/fmdb/travel-foods";
import { stripBrand } from "@/lib/fmdb/supplement-display";
import { isInternationalClient } from "@/lib/server-actions/supplement-links-match";
import { estimateComponentKcal, calorieAdherence, buildRecipeKcalLookup } from "@/lib/fmdb/calorie-estimate";
import { weekNourishment } from "@/lib/fmdb/nourishment";
import { loadPlanHandouts } from "@/lib/fmdb/plan-handouts";
import { deriveMindBodyReads, deriveSomatic, excludeSomaticLinked, type AppMindBodyRead, type AppSomatic } from "@/lib/fmdb/somatic";
import {
  deriveExerciseSessions,
  excludeExerciseLinked,
  type AppExerciseSession,
} from "@/lib/fmdb/exercise-session";
import { buildLabVault, parseRangesBySex, type LabVault, type LabSnapshot } from "@/lib/fmdb/lab-vault";
import { orderPretest } from "@/lib/fmdb/lab-pretest";
import { DORMANT_DAYS, readAppOpens } from "@/lib/fmdb/app-engagement";
import { BREATH_RE, EFT_RE, SLEEP_RE } from "@/lib/fmdb/app-guided";
import {
  gatePhases,
  maxPhaseOf,
  splitByPhase,
  stateAtDueFrom,
  type PollScore,
} from "@/lib/fmdb/practice-phasing";
import { creditWindowFor, giftedSessionOf } from "@/lib/fmdb/founding";
import {
  DISCOVERY_CREDIT_WINDOW_DAYS,
  resolveAppTier,
  resolveDiscoveryStage,
  type AppTier,
  type DiscoveryCredit,
  type DiscoverySummary,
  type DiscoveryStage,
} from "@/lib/fmdb/discovery-tier";
import { shows } from "@/lib/fmdb/app-surfaces";
import { resolveAppMode, resolveFinalStretch, GRACE_DAYS, REVIEW_LEAD_DAYS, SHORT_PLAN_MAX_WEEKS, type AppMode, type AppModePlan } from "@/lib/fmdb/app-mode";
import { parseAppShell } from "@/lib/fmdb/app-shell";
import { loadTickRows } from "@/lib/fmdb/daily-ticks";
import { menuCalendar as buildMenuCalendar, menuDaysFrom, pickMenuCell, type MenuDay } from "@/lib/fmdb/menu-dates";
import { dedupeRecipePack } from "@/lib/fmdb/recipe-pack-dedup";
import { MAINTENANCE_PRICING, latestPaidMaintenanceThrough } from "@/lib/fmdb/maintenance-orders";
import { hasLiveSubscription } from "@/lib/fmdb/maintenance-subscription";
import {
  effectiveRecheckDate,
  effectiveMealPlanStart,
  type TravelOverrideLike,
  type RecheckOpts,
} from "@/lib/fmdb/plan-timing";
import { buildTenure, type TenurePlanLike } from "@/lib/fmdb/programme-tenure";
import { phaseArcs, programmeLabel } from "@/lib/fmdb/phase-arcs";
import { formatLongDate } from "@/lib/fmdb/format-date";
import { clientLabOrderView, loadClientOrders, type ClientLabOrder, type LabOrder } from "@/lib/fmdb/lab-orders";
import { loadLabProvider, orderProviderSlug } from "@/lib/fmdb/lab-providers";
import type { CatalogueLabRange, LabReferenceRanges } from "@/lib/server-actions/clients";

/** Project stored lab orders for the client app: (1) redact `our_cost_inr` (the
 *  coach's wholesale cost must never reach the client payload), (2) attach
 *  `list_inr` — the à-la-carte catalogue total — so the app can show the deal
 *  (strike-through "regular price" + savings). `list_inr` is display-only and
 *  never written to disk. One provider load per call; fails soft to no-deal. */
async function projectClientLabOrders(clientId: string, labMarkersDate?: unknown): Promise<ClientLabOrder[]> {
  return (await projectLabOrdersFull(clientId, labMarkersDate)).map(clientLabOrderView);
}

async function projectLabOrdersFull(clientId: string, labMarkersDate?: unknown): Promise<LabOrder[]> {
  const orders = (await loadClientOrders(clientId)).map((o) => withArrivedResults({ ...o, our_cost_inr: 0 }, labMarkersDate));
  if (orders.length === 0) return orders;
  // Each order is priced by the lab it was recommended from (Thyrocare or
  // Acumen) — load each provider once.
  const providers = new Map<string, Awaited<ReturnType<typeof loadLabProvider>>>();
  for (const slug of new Set(orders.map((o) => orderProviderSlug(o)))) {
    providers.set(slug, await loadLabProvider(slug).catch(() => null));
  }
  return orders.map((o) => {
    const provider = providers.get(orderProviderSlug(o)) ?? null;
    if (!provider) return o;
    // Client-facing "before your test" lines — display-only, never stored. An
    // add-on with its own timing (aldosterone/renin: mid-morning) goes first.
    const own = orderPretest(provider.pretestInstructions, provider.addons, o.addon_slugs ?? []);
    const prep = own.lines.length ? own.lines : undefined;
    const late = own.lateDraw ? { late_draw: true } : {};
    const profileCat = new Map(provider.profiles.map((p) => [p.id, p.catalogueInr] as const));
    const addonCat = new Map(provider.addons.map((a) => [a.slug, a.catalogueInr] as const));
    const base = o.profile_id != null ? profileCat.get(o.profile_id) ?? null : null;
    if (base == null) return { ...o, list_inr: null, pretest_instructions: prep, ...late };
    const addons = o.addon_slugs.reduce((sum, s) => sum + (addonCat.get(s) ?? 0), 0);
    return { ...o, list_inr: base + addons, pretest_instructions: prep, ...late };
  });
}

// ── contract types (mirror the design prototype's data shape) ───────────────


/** A client never sees a condition in a remedy's name: the catalogue's
 *  "Psyllium Husk with Fresh Yogurt for Irritable Bowel Syndrome" reads
 *  "Psyllium Husk with Fresh Yogurt". Coach's choice, 20 Nov 2026. */
/** The plan line on the account screen. A stage that counts weeks says the
 *  programme and its length once ("Phase 3 · your next 26 weeks" used to get a
 *  second "· 26 weeks"); maintenance (`maintenanceUntil` not null) says
 *  maintenance and when it runs to, never a week count (app-surfaces.ts). */
export function accountPlanLine(
  program: string,
  totalWeeks: number,
  countsWeeks: boolean,
  maintenanceUntil: string | null,
): string {
  if (maintenanceUntil !== null) return maintenanceUntil ? `Maintenance · until ${maintenanceUntil}` : "Maintenance";
  const label = `${program.charAt(0).toUpperCase()}${program.slice(1)}`;
  if (!countsWeeks || /\bweeks?\b/.test(label)) return label;
  return `${label} · ${totalWeeks} weeks`;
}

export function clientRemedyName(name: string): string {
  return name.replace(/\s+for\s+.+$/i, "").trim();
}

export interface AppMeal {
  slot: string;
  timeHint: string;
  glyph: string;
  pills: string[];
  /** pills broken into clean title + lifted portion per component (display). */
  components: DishComponent[];
  note?: string;
  /** estimated calories for this meal (recipe-accurate where matched) */
  kcal?: number;
  /** grams for the new app (meal-macros.ts): absent when the coach switched
   *  them off, null when no part of the meal has a recipe figure. */
  macros?: MealMacros | null;
  /** dish is a classic Ayurvedic preparation → "Ayurveda recommends" badge */
  ayurveda?: boolean;
  /** the meal's headline title — the matched library recipe's canonical name
   *  when one resolves, else pills[0]. Matching runs over the WHOLE dish cell
   *  (not just pills[0]) so a drafter that lists a tempering ingredient first
   *  ("Garlic (1 clove crushed) + ginger (…) + … + Pointed gourd sabzi (…)")
   *  still headlines the actual dish, not the spice. Falls back to pills[0]
   *  when no recipe matches. */
  dishTitle?: string;
}

/** Classic Ayurvedic preparations — drives the "Ayurveda recommends" badge
 *  on menu items and recipe-pack entries. Exported for the /recipes page. */
export const AYURVEDIC_DISH_RE =
  /khichdi|khichri|kanji\b|kashayam|churan|golden milk|haldi doodh|turmeric milk|ccf tea|cumin[- ]coriander[- ]fennel|buttermilk|chaas|lassi|methi water|jeera water|triphala|amla|haldi milk/i;

// Dish anatomy (component splitting + which component the dish IS) lives in
// the PURE module ./dish-components — six call sites used to hand-roll the
// split and drifted apart. Re-exported so existing importers are unaffected.
export type { DishComponent } from "./dish-components";
export { splitDishComponents, splitDishParts, primaryDishPart, recipeLibKey } from "./dish-components";
import type { DishComponent } from "./dish-components";
import {
  splitDishComponents,
  splitDishPills,
  primaryDishPart,
  recipeLibKey,
  recipeLibToks,
  dishHeadlineFoods,
  foldFood,
} from "./dish-components";

/** One slot of one day in the full-week menu view. */
export interface WeekMenuSlot {
  slot: string;
  dish: string;
  /** dish broken into clean title + lifted portion per component (display). */
  components?: DishComponent[];
  ayurveda?: boolean;
  /** The recipe for this dish, attached only for today and the next six days
   *  so the phone can open it from the day row (Sequoya front) without
   *  carrying every recipe on the plan. */
  recipe?: SlotRecipe;
  /** Set when the client swapped this day's meal: the plan's own dish, which
   *  `dish` replaced (menu-swaps.ts). */
  planDish?: string;
}
export interface SlotRecipe {
  title: string;
  imageUrl?: string;
  mins?: string;
  serves?: string;
  /** "Your portion: …" — the menu's amount of this dish (recipe-portion.ts) */
  yourPortion?: string;
  ingredients: string[];
  method: string[];
  omits?: string[];
  omitsInSteps?: boolean;
  /** the meal's other dishes, each with its own method */
  more?: AppComponentRecipe[];
}
export interface WeekMenuDay {
  dow: string;
  /** real date when the letter carries one ("8 Jun") */
  dateLabel?: string;
  today?: boolean;
  slots: WeekMenuSlot[];
}
export interface AppWeekMenu {
  week: number;
  /** the rotation week the client is currently in */
  current: boolean;
  days: WeekMenuDay[];
  /** a warm, food-first one-liner about what this week is naturally rich in
   *  (from the dishes' rich_in tags) — NO grams, no lab data. Empty when the
   *  week has too little signal to say something true. */
  nourishment?: string;
}

/** One line on the shopping list. Generated per fortnight by
 *  scripts/generate-grocery-list.py (Haiku, coach-triggered) and stored at
 *  meal-plans/<planSlug>-grocery.yaml — the app only ever READS it. */
export interface GroceryItem {
  item: string;
  qty?: string;
  /** shopping-trip grouping: "Grains & atta" | "Dals & legumes" |
   *  "Vegetables & fresh" | "Dairy" | "Nuts, seeds & dry fruit" |
   *  "Spices & masala" | "Other" */
  category: string;
  /** pantry staple the household almost certainly has */
  staple?: boolean;
  /** dish names this item is for (shown on tap) */
  for?: string[];
}
export interface AppGrocery {
  generated_at?: string;
  weeks: { week: number; items: GroceryItem[] }[];
}

// Swap types + matcher live in the PURE module ./swaps (no server-only) so
// the client-side app components can share the exact same logic.
export type { AppSwapGroup, SwapMember } from "./swaps";

/** Pre-authored translations of a recipe, keyed by language code ("hi", "ta",
 *  …). Authored in chat at $0 and stored on the recipe YAML under `translations`;
 *  a pure PASSTHROUGH here — the kitchen-sheet surface reads it, no other surface
 *  touches it, and its absence changes nothing. Only the cook-facing fields are
 *  translated: the dish name, the ingredient lines, and the method steps. */
export interface RecipeTranslations {
  [lang: string]: {
    name?: string;
    ingredients?: string[];
    method?: string[];
  };
}

/** One full recipe from the plan's recipe pack, rendered IN-APP (letters
 *  are being retired — the app is the system of record). */
export interface AppRecipe {
  title: string;
  serves?: string;
  time?: string;
  ingredients: string[];
  /** structured quantities — power the "cook for N people" scaler */
  ingredientsStructured?: { qty: string; unit: string; item: string }[];
  /** serving count the quantities are written for (for scaling) */
  servingsNum?: number;
  /** accurate kcal/serving (AI-precomputed for library recipes) */
  kcalPerServing?: number;
  method: string[];
  tip?: string;
  ayurveda?: boolean;
  imageUrl?: string;
  /** foods left out of this recipe for this client, and whether the steps
   *  still name them (see recipe-adapt.ts). Drives one warm line in the app. */
  omits?: string[];
  omitsInSteps?: boolean;
  /** tiny source credit shown under the recipe when the photo came from a
   *  forwarded reel / web recipe (e.g. "@creator" or "site.com"). */
  imageCredit?: string;
  /** pre-authored language translations of name/ingredients/method — read only
   *  by the kitchen-sheet print surface (bilingual cook's sheet). */
  translations?: RecipeTranslations;
}

/** One scored MSQ submission (written by scripts/save-app-msq.py). */
export interface AppMsqEntry {
  date: string;
  week: number;
  total: number;
  band: string; // optimal | mild | moderate | high
  categoryTotals: Record<string, number>;
}
import { swapTermMatches, type AppSwapGroup as SwapGroupT, type SwapMember as SwapMemberT } from "./swaps";
import { deriveReminders, effectiveReminders } from "./reminders-derive";
import { readOverrides } from "./reminders-server";
import { clientDiaryView, diaryDisplay, parseDiaryConfig, type ClientDiaryView } from "./food-diary";
import { diaryGentle } from "./food-diary-balance";
import { diaryEstimate, gramsByDate } from "./food-diary-estimate";
import { loadDiary } from "./food-diary-store";
import { bpPhase, parseBpTracking, type ClientBpView } from "./bp-tracking";
import { loadBp } from "./bp-store";
import { openAsk, parseAsk, type QuestionnaireKind } from "./questionnaires";
import { loadResults } from "./questionnaire-store";
import { loadSupply } from "./supply-store";
import { loadMenuSwaps } from "./menu-swaps-store";
import { DOWS, swapKey } from "./menu-swaps";
import { recipePortion, yourPortionLine } from "./recipe-portion";
import { planMealTime } from "./meal-time-hint";
import { buildPlainFoodLookup } from "./plain-foods";
import { targetsForWeek, type DayTargets } from "./day-targets";
import { currentHost } from "./client-thread";
import { runShim } from "./shim";

/** The day's target: on Fly from the projected spec (the full record never
 *  reaches Fly); on the Mac from scripts/day_targets.py directly. */
async function loadDayTargets(client: Record<string, unknown>, clientId: string, week: number, pattern: string): Promise<DayTargets | null> {
  if (currentHost() === "fly") return targetsForWeek(client.day_targets, week);
  try {
    // `pattern`: the plan's diet line ("Moderate-protein, …") sets the protein band.
    const out = (await runShim("day-targets.py", { client_id: clientId, plan_week: week, pattern })) as { ok?: boolean; targets?: unknown };
    return out?.ok ? targetsForWeek(out.targets, week) : null;
  } catch {
    return null;
  }
}
import { buildMacroLookup, macrosFromServing, mealKcal, mealMacros, nutrientsShown, type Macros, type MealMacros } from "./meal-macros";
import { parsePackSize, unitsPerDay, type ItemSupply, type PackSize } from "./supply";
import {
  isNonVegPref,
  isVegetarianPref,
  fmtDay,
  humanize,
  firstSentence,
  shortDose,
  timingRank,
  slotFromRank,
  displayTiming,
} from "./client-app-format";
import { SUPP_NAME_OVERRIDES, suppKey } from "./client-app-supplements";
import { clientifyWhy, clientifyPracticeDetail, clientFacingWhy } from "./client-app-clientify";
import { scrubAuthors } from "./client-app-authors";
import { formatIngredientChip } from "./ingredient-chip";
import { remedySlots, REMEDY_SLOT_LABEL } from "./remedy-slots";
import { mergeGroceryLines } from "./grocery-merge";
import { remediesForReminders } from "./remedy-reminder-source";
import {
  FEEDBACK_STAGES,
  parseClientGoals,
  resolveFeedbackDue,
  type AppFeedback,
  type FeedbackStage,
} from "./programme-feedback";

/**
 * The client-facing "when" label for a remedy — derived from the SAME parser
 * that decides where it sits in the day, so the label and the position can
 * never contradict each other.
 *
 * They did. `/bed|night/i` matched the word inside hibiscus tea's "avoid right
 * at bedtime due to mild diuretic effect", so the app showed it at mid-morning
 * (correct) with the subtitle "Bedtime" (the one time the entry names in order
 * to forbid it). A client reading that has no idea when to drink it.
 */
function remedyWhenLabel(timing: string, fallback: string): string {
  const slots = remedySlots(timing);
  if (!slots.length) return fallback;
  return slots.map((s) => REMEDY_SLOT_LABEL[s]).join(" · ");
}

/** A swap option with the recipe of the meal it swaps to, so a pick turns
 *  the sheet into THAT meal: its ingredients are what the client needs to
 *  have in, and its method is how to make it (coach, 7 Dec 2026). */
export type AppSwap = RankedSwap & { recipe?: SlotRecipe };

export interface AppMealExtra {
  grad: string;
  imageUrl?: string;
  mins?: string;
  serves?: string;
  /** "Your portion: …" — the menu's amount of this dish (recipe-portion.ts) */
  yourPortion?: string;
  ingredients: string[];
  recipe: string[];
  /** coach-approved alternatives for this slot, ordered like-for-like first
   *  and — for a client eating to a calorie target — never leading with one
   *  that costs them (see swap-ranking.ts). */
  swaps: AppSwap[];
  /** foods left out of this method for this client (see recipe-adapt.ts). */
  omits?: string[];
  omitsInSteps?: boolean;
  /**
   * A method for EVERY component of a compound dish that has one, each labelled
   * with the component it belongs to.
   *
   * WHY THIS EXISTS. `recipe` above is resolved from the dish's PRIMARY
   * component only — a deliberate rule, because a compound dish used to resolve
   * to whichever component matched first and a sabja-seed snack opened the
   * CHANA method. A wrong recipe is worse than none.
   *
   * But 92% of published menu slots carry more than one component, and roughly
   * 855 non-primary components DO have a catalogue recipe the client could not
   * reach: "Jowar bhakri + Moong dal + Turai sabzi + Curd + Kachumber salad"
   * showed the bhakri and hid the other four, including a ridge-gourd sabzi
   * that has been sitting in the library all along.
   *
   * The old constraint was about ATTRIBUTION, not about count. One recipe shown
   * as if it were the whole dish is a lie; a labelled list of "Turai sabzi —
   * method" is not. So each component is resolved independently and named.
   *
   * Empty for a single-component dish, and for anything whose extra components
   * are plain foods (curd, kiwi, a spoon of ghee) that need no method.
   */
  componentRecipes?: AppComponentRecipe[];
}

/** One component of a compound dish, with its own method. */
export interface AppComponentRecipe {
  /** The component as the coach wrote it, minus the portion annotation. */
  title: string;
  ingredients: string[];
  method: string[];
  mins?: string;
  serves?: string;
}

export interface AppSupplement {
  id: string;
  name: string;
  dose: string;
  slot: "Morning" | "With meals" | "Bedtime";
  timing: string;
  /** Fine-grained chronological order through the day (10 = empty-stomach on
   *  waking … 70 = bedtime, 100 = as-needed). Every supplement surface sorts
   *  by this so the schedule always reads in the order they're actually taken
   *  — empty-stomach before with-breakfast before mid-morning, and so on. */
  chronoRank: number;
  why: string;
  buyUrl?: string;
  buyLabel?: string;
  /** Same product in other flavours: one button each, label says the flavour. */
  buyOptions?: { label: string; url: string }[];
  /** VitaOne supplement-facts label thumbnail (from supplement_links.yaml),
   *  shown beside the Reorder link. */
  imageUrl?: string;
  /** Pack size of the product the Buy link opens, and units taken a day.
   *  Only when both are known (supply.ts never guesses). Drives the
   *  running-low countdown. */
  pack?: { count: number; unit: string; perDay: number };
  /** True when timing is situational (as-needed, at-risk meals, PRN). Excluded from daily log. */
  asNeeded?: boolean;
  /** True when supplement should be taken on an empty stomach — sorts before with-food supplements. */
  emptyStomach?: boolean;
  /** True when the coach's rationale marks this as a primary/driver-targeting
   *  supplement (auto-detected). Surfaced as a "Core" tier on the Plan tab. */
  core?: boolean;
  /** True when this supplement begins NEXT week — shown with a "Starts next
   *  week" heads-up so the client can order it in time. Not part of today's
   *  routine until it actually starts. */
  startsNextWeek?: boolean;
  /** Taken less than daily ("once weekly", "alternate days"). Offered on Today
   *  but never counted against the day — see practice-kind.ts. */
  notDaily?: NotDaily;
  /** Phase metadata — drives the Plan tab's "whole plan, by week" grouping. */
  startWeek?: number;
  durationWeeks?: number | null;
  status?: "current" | "upcoming" | "later" | "past";
}

export interface AppRemedy {
  slug: string;
  name: string;
  also: string;
  /** every catalogue alias, raw. `also` is the trimmed display form; this is
   *  the match surface — a menu dish names a remedy by whichever name the
   *  coach happened to type ("chaas", "CCF water"), so all of them index. */
  aliases: string[];
  category: string;
  route: "internal" | "external";
  icon: string;
  /** coach-referral purchase link when the remedy needs buying (e.g.
   *  punarnava) — resolved from supplement_links.yaml, never a search URL */
  buyUrl?: string;
  summary: string;
  prepSteps: string[];
  dose: string;
  duration: string;
  timing: string;
  cautions: string[];
  indications: string[];
  bal: string[];
  agg: string[];
  virya: string | null;
  stub: boolean;
  // demographic gates (from the catalogue's suitable_sex / suitable_stages /
  // avoid_in — enforced server-side before anything reaches the phone)
  suitableSex: "any" | "female" | "male";
  suitableStages: string[];
  avoidIn: string[];
  /** Shelf cards only: the short client-specific "why this remedy" line. */
  whyFor?: string;
  // assignment overlay
  assigned?: boolean;
  daily?: boolean;
  supplementLike?: boolean;
  /** demoted duplicate: same timing slot as a primary drink — shown as a
   *  clearly-labelled swap option, never on the daily log */
  alternative?: boolean;
  alternativeTo?: string;
  suppSlot?: string;
  suppTiming?: string;
  when?: string;
  why?: string;
  /** Coach's per-client handling for THIS remedy (plan.nutrition.home_remedy_notes),
   *  e.g. "serve warm with cardamom to counter its dry-light quality". The
   *  catalogue record is shared by every client, so anything true of this one
   *  person lives on the plan and is shown beneath the standard preparation. */
  coachNote?: string;
  /** True when the remedy should appear BEFORE the first meal (empty-stomach drinks like methi water). */
  beforeBreakfast?: boolean;
}

export interface JourneyItem {
  kind: "start" | "update" | "checkin";
  week: number;
  when: string;
  /** YYYY-MM-DD behind `when`, so a screen can order by date ("" if unknown) */
  date?: string;
  title: string;
  summary?: string;
  note?: { who: string; text: string };
}

export interface PlateItem {
  key: string;
  label: string;
  portion: string;
  pct: number;
  tone: string;
  icon?: string;
  examples: string[];
  note: string;
}

export interface AppLesson {
  id: string;
  title: string;
  kind: string;
  mins: string;
  summary: string;
  body: string;
}

export interface AppResource {
  id: string;
  title: string;
  kind: string;
  icon: string;
  desc: string;
  body: string;
  url?: string;
}

/** A guided breathing session, paced exactly to the prescribed technique. */
export interface AppBreathwork {
  /** Short display name, e.g. "4-7-8 breathing". */
  name: string;
  /** id of the matching row in practices[] (gets the inline Guide chip). */
  practiceId: string;
  when: string;
  /** One-or-two sentence client-friendly why, shown under the session. */
  why: string;
  rounds: number;
  phases: {
    key: string;
    label: string;
    cue: string;
    secs: number;
    action: "expand" | "hold" | "shrink";
  }[];
}

/** Computed seed-cycling guidance — the app works out which seeds to eat
 *  TODAY from the client's cycle data so she doesn't have to track the phase
 *  herself. `mode: "phased"` uses last_menstrual_period + cycle length to pick
 *  the follicular (flax + pumpkin) or luteal (sesame + sunflower) seeds;
 *  `mode: "daily"` (cycle suppressed / post-menopausal) shows all four every
 *  day. `needsDate` = phased but no period date on file → prompt the client. */
export interface AppSeedCycling {
  mode: "phased" | "daily";
  phase: "follicular" | "luteal" | null;
  dayInCycle: number | null;
  cycleLength: number;
  lastPeriodStart: string | null; // ISO YYYY-MM-DD
  needsDate: boolean;
  /** Today's seeds — the headline. */
  today: { seeds: string[]; line: string; note: string };
  /** The full two-phase schedule, for the "see the whole rhythm" disclosure. */
  schedule: { follicular: string; luteal: string };
}

/** Cycle-timed cramp support — shows a ginger-tea prompt (with the tea
 *  quantities) ONLY on the dates that matter: the ~2 days before the client's
 *  expected period and the first few crampy days. null the rest of the month. */
export interface AppPeriodCare {
  heading: string;
  line: string;
  recipe: string;
}

/** Today's cycle phase for the client's daily view — client-safe wording
 *  only (phase label + warm note, no clinical framing). */
export interface AppCyclePhase {
  phase: string;          // "menstrual" | "follicular" | ... (5-phase model)
  label: string;          // display label, e.g. "Late luteal"
  dayInCycle: number;
  cycleLength: number;
  note: string;           // one warm line of what serves her today
  /** Always false today — the card only renders on a high-confidence phase
   *  (see computeCyclePhaseCard). Kept on the type so a future "show it, but
   *  soften it" decision does not need an app-payload migration. */
  estimate: boolean;
}

/** A guided EFT (tapping) session — a fixed point sequence with per-point
 *  phrases. Phase 1 uses a coach-authored library script chosen by theme; the
 *  plan can later carry an approved, per-client (Haiku-filled) script. The 7
 *  point coordinates live in the overlay; this config carries only the words. */
/** One tapping script for a single issue (cravings / sleep / anxiety / stress).
 *  A client can have several — the app lets them pick which to tap on. */
export interface AppEftTheme {
  theme: string;
  themeLabel: string;
  /** setup statement, tapped on the side of the hand ×3 */
  setup: string;
  /** 8 points in order: crown, eyebrow, side of eye, under eye, under nose, chin, collarbone, under arm */
  points: { key: string; label: string; phrase: string }[];
  /** the rating question, worded for this issue (e.g. sleep → "How wound-up
   *  does your mind feel?") — clearer than a generic "how strong". */
  sudsBeforeQ: string;
  sudsAfterQ: string;
  why: string;
}

export interface AppEft {
  /** Primary issue — drives the mind-body drip ordering + the card title.
   *  Always equals themes[0].theme. */
  theme: string;
  themeLabel: string;
  practiceId: string;
  when: string;
  /** ask for a 0–10 distress rating before + after */
  suds: boolean;
  /** Every issue this client can tap on, primary first. Derived from the case
   *  (goals + conditions + reported triggers) — a cravings client who also
   *  reports poor sleep gets both scripts. Single-element for most clients.
   *  The primary's script also lives on the flat fields below for back-compat. */
  themes: AppEftTheme[];
  /** setup statement, tapped on the side of the hand ×3 (primary issue) */
  setup: string;
  points: { key: string; label: string; phrase: string }[];
  sudsBeforeQ: string;
  sudsAfterQ: string;
  why: string;
}

/** Guided sleep wind-down — a lie-down progressive relaxation (slow breathing →
 *  head-to-toe release → drift-off). Technique #3 in the mind-body drip. No SUDS;
 *  sleep isn't a distress rating. Steps drive the dark immersive overlay. */
export interface AppSleep {
  practiceId: string;
  when: string;
  why: string;
  steps: { kind: "settle" | "breath" | "release" | "drift"; label: string; cue: string; secs: number }[];
}

type EftScript = {
  themeLabel: string;
  setup: string;
  why: string;
  sudsBeforeQ: string;
  sudsAfterQ: string;
  points: AppEft["points"];
};

const _eftPts = (
  setup: string,
  why: string,
  themeLabel: string,
  sudsBeforeQ: string,
  sudsAfterQ: string,
  phrases: [string, string, string, string, string, string, string, string],
): EftScript => ({
  themeLabel,
  setup,
  why,
  sudsBeforeQ,
  sudsAfterQ,
  points: [
    { key: "crown", label: "Top of head", phrase: phrases[0] },
    { key: "eyebrow", label: "Eyebrow", phrase: phrases[1] },
    { key: "side_eye", label: "Side of eye", phrase: phrases[2] },
    { key: "under_eye", label: "Under eye", phrase: phrases[3] },
    { key: "under_nose", label: "Under nose", phrase: phrases[4] },
    { key: "chin", label: "Chin", phrase: phrases[5] },
    { key: "collarbone", label: "Collarbone", phrase: phrases[6] },
    { key: "under_arm", label: "Under arm", phrase: phrases[7] },
  ],
});

/** Coach-voiced default scripts (Phase 1). Phase 2 swaps in a per-client script
 *  the coach has approved. */
const EFT_LIBRARY: Record<string, EftScript> = {
  cravings: _eftPts(
    "Even though I get these cravings when I'm stressed or tired, I deeply and completely accept myself.",
    "Tapping settles the stress signal underneath a craving, so the urge softens on its own.",
    "Cravings",
    "How strong is the craving right now?",
    "And now — how strong is the craving?",
    [
      "All this craving I'm feeling right now",
      "This urge that shows up at the end of the day",
      "I don't have to act on it",
      "It's just my body asking for comfort",
      "I can give myself calm instead",
      "I'm safe — this craving can pass",
      "Choosing what truly nourishes me",
      "Kind to my body, this is enough",
    ],
  ),
  anxiety: _eftPts(
    "Even though I feel this anxiety in my body, I deeply and completely accept myself.",
    "Tapping while you name the feeling tells your nervous system it's safe to settle.",
    "Anxiety & overwhelm",
    "How anxious do you feel right now?",
    "And now — how anxious do you feel?",
    [
      "All this worry I've been carrying",
      "This tightness in my chest",
      "It's safe to let my shoulders drop",
      "I don't have to fix everything right now",
      "I can breathe a little slower",
      "This feeling is allowed to ease",
      "Coming back to calm, one breath at a time",
      "Safe, steady, and held right now",
    ],
  ),
  sleep: _eftPts(
    "Even though my mind is still busy, I deeply and completely accept myself.",
    "Tapping downshifts the wind-up that keeps you awake, so sleep can arrive.",
    "Winding down for sleep",
    "How wound-up does your mind feel right now?",
    "And now — how wound-up does your mind feel?",
    [
      "All the thoughts from today",
      "This busy, racing mind",
      "There's nothing to solve right now",
      "My body is allowed to rest",
      "I can let the day go",
      "Sinking a little softer into the bed",
      "Ready to let sleep come",
      "Soft and heavy, ready to drift off",
    ],
  ),
  stress: _eftPts(
    "Even though I'm carrying a lot right now, I deeply and completely accept myself.",
    "A round of tapping lowers the stress signal in the body — a reset in two minutes.",
    "Stress reset",
    "How stressed do you feel right now?",
    "And now — how stressed do you feel?",
    [
      // "the", not "this": it is what the coach says in the recording
      // (public/app-voice/tapping-stress-02.m4a), and the screen must match the voice.
      "All the stress I've been holding",
      "Everything I've been carrying today",
      "It's okay to set some of it down",
      "I'm doing the best I can",
      "I can soften, just for a moment",
      "Letting my body unclench",
      "Coming back to steady ground",
      "Carrying it all a little more lightly",
    ],
  ),
};

/** Every issue we have an authored tapping script for, in priority order
 *  (the first present one becomes the client's primary issue, which drives the
 *  mind-body drip ordering). Exported so the coach UI can offer the full set. */
export const EFT_THEME_KEYS = ["cravings", "sleep", "anxiety", "stress"] as const;
export const EFT_THEME_LABELS: Record<string, string> = {
  cravings: "Cravings",
  sleep: "Winding down for sleep",
  anxiety: "Anxiety & overwhelm",
  stress: "Stress reset",
};

/** Auto-detect which issues a case touches from its signals (goals +
 *  conditions + reported triggers). Returns the matched theme keys, or
 *  ["stress"] as the general fallback when nothing specific appears. Shared by
 *  deriveEft and the coach's EFT-issues control so both read the same default.
 *
 *  Sleep = explicit sleep words OR genuinely nocturnal waking. Bare "wake" is
 *  deliberately NOT a sleep signal — "wake up tired in the morning" is a
 *  fatigue/energy complaint (thyroid, low iron), not insomnia. Only count a
 *  "wake" token when it sits next to a nocturnal cue. */
export function autoDetectEftThemes(signals: string): string[] {
  const blob = (signals || "").toLowerCase();
  const isSleep =
    /\b(sleep|insomnia|sleepless)\b/.test(blob) ||
    (/\bwak\w*/.test(blob) && /\bnight\b|\b[1-4]\s?am\b|middle of the night|back to sleep/.test(blob));
  const matched: string[] = [];
  if (/sugar|craving|weight|snack|binge|sweet/.test(blob)) matched.push("cravings");
  if (isSleep) matched.push("sleep");
  if (/anx|panic|overwhelm|stress|worry/.test(blob)) matched.push("anxiety");
  return matched.length ? matched : ["stress"];
}

/**
 * Derive a guided EFT session from the plan's lifestyle practices — surfaces
 * only when the coach has prescribed a tapping / EFT practice. Theme is inferred
 * from the practice text + the client's goals, conditions, and reported triggers,
 * else "stress".
 *
 * `clientSignals` should include goals + active_conditions + reported_triggers —
 * the trigger field is where stated patterns like "sugar cravings during PMS"
 * live, and they carry the strongest theme signal of all.
 */
export function deriveEft(
  practices: { id: string; name: string; when: string }[],
  practiceRaw: Dict[],
  clientSignals: string,
  themesOverride?: string[],
): AppEft | null {
  let pid = "";
  let when = "";
  let practiceText = "";
  for (let i = 0; i < practiceRaw.length; i++) {
    const p = practiceRaw[i] || {};
    const text = `${asStr(p.name)} ${asStr(p.details)}`.toLowerCase();
    if (EFT_RE.test(text)) {
      pid = practices[i]?.id || asStr(p.id) || `eft-${i}`;
      when = practices[i]?.when || asStr(p.when);
      practiceText = text;
      break;
    }
  }
  if (!pid) return null;
  const blob = `${practiceText} ${clientSignals}`.toLowerCase();
  // Which issues to surface: a coach override (client.eft_themes) wins outright;
  // otherwise auto-detect from the case. Either way, normalise to known scripts
  // in priority order so the primary (themes[0], which drives the drip) is
  // deterministic. An override of only-invalid keys falls back to auto-detect.
  const override = (themesOverride || []).filter((t) => !!EFT_LIBRARY[t]);
  const chosen = override.length ? override : autoDetectEftThemes(blob);
  const keys = EFT_THEME_KEYS.filter((k) => chosen.includes(k));
  const themes: AppEftTheme[] = keys.map((key) => {
    const s = EFT_LIBRARY[key] || EFT_LIBRARY.stress;
    return {
      theme: EFT_LIBRARY[key] ? key : "stress",
      themeLabel: s.themeLabel,
      setup: s.setup,
      points: s.points,
      sudsBeforeQ: s.sudsBeforeQ,
      sudsAfterQ: s.sudsAfterQ,
      why: s.why,
    };
  });
  const primary = themes[0];
  return {
    theme: primary.theme,
    themeLabel: primary.themeLabel,
    practiceId: pid,
    when: when || "Anytime you feel the pull",
    suds: true,
    themes,
    setup: primary.setup,
    points: primary.points,
    sudsBeforeQ: primary.sudsBeforeQ,
    sudsAfterQ: primary.sudsAfterQ,
    why: primary.why,
  };
}

/* Default guided wind-down (Phase 1, coach-voiced). Slow breathing → head-to-toe
   release → drift-off close. Her-voice narration is the Phase-2 upgrade. */
const SLEEP_STEPS: AppSleep["steps"] = [
  { kind: "settle", label: "Settle in", cue: "Lie down and let yourself be heavy. Nothing to fix, nothing to try — we're just going to let go.", secs: 18 },
  { kind: "breath", label: "Slow your breath", cue: "Breathe in for four… and out, long and slow, for six. A few easy rounds — let each exhale loosen you.", secs: 36 },
  { kind: "release", label: "Your feet & legs", cue: "Let them grow heavy, sinking into the bed. Nowhere to be.", secs: 28 },
  { kind: "release", label: "Your hips & belly", cue: "Soften your belly. Let your hips spread and settle.", secs: 28 },
  { kind: "release", label: "Your back", cue: "Let the whole day's weight melt off your back, into the bed.", secs: 28 },
  { kind: "release", label: "Your hands & arms", cue: "Heavy and still. Let your fingers uncurl.", secs: 26 },
  { kind: "release", label: "Your shoulders & neck", cue: "Let your shoulders drop away from your ears. Lengthen the back of your neck.", secs: 28 },
  { kind: "release", label: "Your jaw & face", cue: "Unclench your jaw. Soften your brow, your eyes, your tongue.", secs: 28 },
  { kind: "release", label: "Your whole body", cue: "Heavy, warm, sinking. Held by the bed.", secs: 24 },
  { kind: "drift", label: "Drift off", cue: "Nothing to do now. Each breath a little deeper. Let sleep come to you.", secs: 34 },
];

/** Derive the guided sleep wind-down — surfaces when the coach has prescribed a
 *  wind-down / body-scan / relaxation-for-sleep practice. */
export function deriveSleep(
  practices: { id: string; name: string; when: string }[],
  practiceRaw: Dict[],
): AppSleep | null {
  let pid = "";
  let when = "";
  for (let i = 0; i < practiceRaw.length; i++) {
    const p = practiceRaw[i] || {};
    // Match the practice NAME only — "wind down" appears casually in other
    // practices' DETAILS (e.g. "4-7-8 breathing … to wind down before bed").
    const text = asStr(p.name).toLowerCase();
    if (SLEEP_RE.test(text)) {
      pid = practices[i]?.id || asStr(p.id) || `sleep-${i}`;
      when = practices[i]?.when || asStr(p.when);
      break;
    }
  }
  if (!pid) return null;
  return {
    practiceId: pid,
    when: when || "Tonight, as you get into bed",
    why: "A few minutes of guided letting-go downshifts the body into sleep — slower than a racing mind can keep up with.",
    steps: SLEEP_STEPS,
  };
}

/** The short name of the breath a practice prescribes, for its resource card. */
export type LabCheckpoint = { label: string; sub: string; value: string; state: "done" | "next" | "todo" };

/** The Progress tab's lab timeline. Each plan lab order lands at ITS OWN
 *  `due_in_weeks` (a kidney repeat in 2 weeks, a CBC at 8); an order with no
 *  due week lands at the recheck week. Before 8 Dec 2026 every order was
 *  folded into one "first retest" at the recheck date, so a client told to
 *  repeat creatinine in 2 weeks saw "Week 11" (cl-t02 agent run). Weeks at or
 *  past the plan's end join the closing full-panel row. */
export function buildLabCheckpoints(a: {
  orders: { name: string; dueWeek: number | null }[];
  recheckWeek: number;
  totalWeeks: number;
  week: number;
  baselineVal: string;
}): LabCheckpoint[] {
  const byWeek = new Map<number, string[]>();
  const finalNames: string[] = [];
  for (const o of a.orders) {
    const w = o.dueWeek && o.dueWeek > 0 ? o.dueWeek : a.recheckWeek;
    if (w >= a.totalWeeks) {
      finalNames.push(o.name);
      continue;
    }
    byWeek.set(w, [...(byWeek.get(w) ?? []), o.name]);
  }
  const short = (names: string[]) => names.slice(0, 3).join(" · ") + (names.length > 3 ? " …" : "");
  const weeks = [...byWeek.keys()].sort((x, y) => x - y);
  const nextIdx = weeks.findIndex((w) => w >= a.week);
  const mid: LabCheckpoint[] = weeks.map((w, i) => ({
    label: `Week ${w}`,
    sub: i === 0 ? "First retest" : "Retest",
    value: short(byWeek.get(w)!),
    state: nextIdx === -1 || i <= nextIdx ? "next" : "todo",
  }));
  if (!weeks.length) {
    mid.push({ label: `Week ${a.recheckWeek}`, sub: "First retest", value: "Key markers", state: "next" });
  }
  return [
    { label: "Week 0", sub: "Baseline", value: a.baselineVal || "On file", state: "done" },
    ...mid,
    {
      label: `Week ${a.totalWeeks}`,
      sub: "Final retest",
      value: finalNames.length ? `${short(finalNames)} · full review with your coach` : "Full review with your coach",
      state: "todo",
    },
  ];
}

export function breathTitle(text: string): string {
  if (/\b4\s*[-–]\s*7\s*[-–]\s*8\b/.test(text)) return "4-7-8 breathing";
  if (/\bbox breath/i.test(text)) return "Box breathing";
  if (/physiological sigh/i.test(text)) return "The physiological sigh";
  if (/alternate[- ]nostril|nadi shodhana|anulom/i.test(text)) return "Alternate-nostril breathing";
  if (/bhramari|humming/i.test(text)) return "Humming breath";
  return "Slow breathing";
}

/**
 * Derive the guided-breathing config from the plan's lifestyle practices.
 *
 * Pattern parsing, most-specific first:
 *   "4-7-8"            → in 4 / hold 7 / out 8        (digits win, always)
 *   "box breathing"    → in 4 / hold 4 / out 4 / hold 4
 *   "extended exhale"  → in 4 / out 8
 *   generic breathwork → in 4 / out 6 (slow breathing)
 *
 * Rounds: "N rounds" verbatim, else "N min" ÷ cycle length, else 5.
 * Mentions like mouth-taping ("nasal breathing") are not paced sessions.
 */
export function deriveBreathwork(
  practices: { id: string; name: string; when: string }[],
  practiceRaw: Dict[],
): AppBreathwork | null {
  for (let i = 0; i < practices.length; i++) {
    const name = practices[i].name;
    const details = asStr(practiceRaw[i]?.details);
    const text = `${name} ${details}`;
    if (!BREATH_RE.test(text)) continue;
    // not a paced session — taping / posture references only
    if (/mouth.?tap|nasal breathing|nose breathing|mouth breathing/i.test(text) && !/\d\s*[-–]\s*\d\s*[-–]\s*\d/.test(text))
      continue;
    // name must reference the practice itself unless details prescribe a count
    if (!BREATH_RE.test(name) && !/\d\s*[-–]\s*\d\s*[-–]\s*\d|breathwork|slow .{0,12}breath/i.test(details))
      continue;

    // ---- phases ----
    type Phase = AppBreathwork["phases"][number];
    const IN: Phase = { key: "in", label: "Breathe in", cue: "In through your nose", secs: 4, action: "expand" };
    const HOLD = (secs: number): Phase => ({ key: "hold", label: "Hold", cue: "Hold it gently", secs, action: "hold" });
    const OUT = (secs: number, mouth: boolean): Phase => ({
      key: "out",
      label: "Breathe out",
      cue: mouth ? "Out through your mouth" : "Out slowly and fully",
      secs,
      action: "shrink",
    });
    let phases: Phase[];
    let shortName: string;
    const m = text.match(/(\d{1,2})\s*[-–]\s*(\d{1,2})\s*[-–]\s*(\d{1,2})(?:\s*[-–]\s*(\d{1,2}))?/);
    if (m) {
      const [a, b, c, d] = [m[1], m[2], m[3], m[4]].map((n) => (n ? parseInt(n, 10) : 0));
      phases = [{ ...IN, secs: a }, HOLD(b), OUT(c, a === 4 && b === 7 && c === 8)];
      if (d) phases.push({ ...HOLD(d), key: "hold2", cue: "Lungs empty, stay soft" });
      shortName = `${m[0].replace(/\s+/g, "")} breathing`;
    } else if (/box breathing/i.test(text)) {
      phases = [IN, HOLD(4), OUT(4, false), { ...HOLD(4), key: "hold2", cue: "Lungs empty, stay soft" }];
      shortName = "Box breathing";
    } else if (/extended exhale/i.test(text)) {
      phases = [IN, OUT(8, false)];
      shortName = "Extended exhale breathing";
    } else {
      phases = [IN, OUT(6, false)];
      shortName = "Slow breathing";
    }
    const cycleSecs = phases.reduce((s, p) => s + p.secs, 0);

    // ---- rounds ----
    // Coaches write the length in words as often as digits ("for five minutes").
    const NUM_WORD = "one|two|three|four|five|six|seven|eight|nine|ten|twelve|fifteen|twenty";
    const numOf = (w: string): number => {
      const words: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7,
        eight: 8, nine: 9, ten: 10, twelve: 12, fifteen: 15, twenty: 20 };
      return words[w.toLowerCase()] ?? parseInt(w, 10);
    };
    let rounds = 5;
    // "about six breaths a minute" is a RATE, not a count of rounds (cl-911: a
    // five-minute practice played for one minute because of it).
    const rm = text.match(
      new RegExp(`(\\d{1,2}|${NUM_WORD})\\s*(?:rounds?|times|cycles|breaths)\\b(?!\\s*(?:a|per|each|every)\\s+min)`, "i"),
    );
    const mm = text.match(new RegExp(`(\\d{1,2}|${NUM_WORD})\\s*(?:min\\b|mins\\b|minutes?)`, "i"));
    // Patterns with breath holds (4-7-8, box) stay short; plain slow or
    // extended-exhale breathing runs as long as the plan says (up to 20 min),
    // so "slow breathing for 5 minutes" plays 5 minutes, not 1.
    const hasHold = phases.some((p) => p.action === "hold");
    const maxRounds = hasHold ? 10 : Math.ceil((20 * 60) / cycleSecs);
    if (rm) rounds = numOf(rm[1]);
    else if (mm) rounds = Math.min(maxRounds, Math.max(3, Math.round((numOf(mm[1]) * 60) / cycleSecs)));

    // ---- why (client-friendly; strip coach stamps) ----
    let why = details
      .replace(/^\[[^\]]*\]\s*/g, "")
      .replace(/^NEW\s*\([^)]*\)\.?\s*/i, "")
      .split(/(?<=[.!?])\s+/)
      .slice(0, 2)
      .join(" ")
      .trim();
    if (why.length < 30)
      why =
        "Slow, counted rounds calm the nervous system and switch on “rest and digest”. Sit comfortably, shoulders soft.";

    return {
      name: shortName,
      practiceId: practices[i].id,
      when: practices[i].when,
      why,
      rounds: Math.min(Math.max(12, maxRounds), Math.max(1, rounds)),
      phases,
    };
  }
  return null;
}

/** A self-serve "flare reset" card — coach-authored at graduation, shown in the
 *  maintenance + library floors so a graduate can steady a wobble themselves. */
export interface BackOnTrack {
  title: string;
  intro: string;
  steps: string[];
  /** Non-optional "this is beyond a reset — seek care" triggers. The spec
   *  (PLAN_END_GAME_SPEC.md) makes these mandatory; parseBackOnTrack injects a
   *  default set when a stored card predates the field, so every rendered reset
   *  carries them. */
  redFlags: string[];
}

/** The month's do's & don'ts — the one living thing in maintenance. Cached per
 *  YYYY-MM on the plan (plan.monthly_cards), regenerated monthly. */
export interface MonthlyCard {
  month: string; // YYYY-MM
  title: string;
  dos: string[];
  donts: string[];
}

/** Data the end-game screens (REVIEW / MAINTENANCE / GRACE / LIBRARY) render.
 *  Non-null only when `mode !== "ACTIVE"`. */
export interface EndgameInfo {
  mode: Exclude<AppMode, "ACTIVE">;
  /** Telemetry / coach-chip "why". */
  reason: string;
  /** The 12-week effective recheck (graduation) date + a human label. */
  recheckDate: string | null;
  recheckLabel: string | null;
  /** REVIEW only: true BEFORE the recheck date (client is approaching the end),
   *  false on/after it (actually reached). Drives "final stretch" vs "finish
   *  line" copy so we never tell an in-protocol client they're done early. */
  approaching: boolean;
  /** REVIEW only, and only in the last FINAL_STRETCH_DAYS before the effective
   *  recheck: the dated "your programme finishes on X — and here's what stays"
   *  heads-up, so the switch to the frozen floor is expected rather than
   *  discovered. Null outside that window (incl. once the date has passed, where
   *  the graduation copy takes over). See resolveFinalStretch in app-mode.ts. */
  finishingSoon: { daysLeft: number; dateLabel: string } | null;
  /** MAINTENANCE / GRACE: paid-through date + human label. */
  paidThrough: string | null;
  paidThroughLabel: string | null;
  /** GRACE: last day of full access before dropping to the library floor. */
  graceUntilLabel: string | null;
  /** The flare-reset card (from client.back_on_track_plan), if authored. */
  backOnTrack: BackOnTrack | null;
  /** This month's do's & don'ts (from plan.monthly_cards[YYYY-MM]), if generated. */
  monthlyCard: MonthlyCard | null;
  /** True when the plan is a short engagement (≤ SHORT_PLAN_MAX_WEEKS). Drives
   *  single-track graduation copy: Continue-the-full-programme only, no
   *  maintenance offer (pricing is emptied unless already on maintenance). */
  shortEngagement: boolean;
  /** Offered ONE-TIME maintenance blocks (manual, e.g. 6 months ₹12,000).
   *  Server-fixed prices — the pay route re-derives, never trusts the client. */
  pricing: { termMonths: number; inr: number }[];
  /** The quarterly AUTO-DEBIT subscription offer, when the Razorpay plan is
   *  configured (RAZORPAY_QUARTERLY_PLAN_ID set); null otherwise (UI hides it). */
  subscriptionOffer: { intervalMonths: number; inr: number } | null;
  /** True when the client already has a live (active/authenticated) subscription —
   *  the UI shows "auto-renew on" instead of re-offering it. */
  subscriptionActive: boolean;
  /** Non-null in MAINTENANCE when coverage runs out within the renewal window —
   *  a human label for the "renew soon" nudge. */
  renewalDueLabel: string | null;
}

/** Add n days to a YYYY-MM-DD in UTC (mirrors app-mode.ts' UTC discipline). */
function addDaysUtcYmd(ymd: string, n: number): string {
  const d = new Date(ymd + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Non-optional flare-reset safety triggers (mirrors generate-back-on-track.py
 *  _RED_FLAGS). Injected when a stored card predates the red_flags field so
 *  every rendered reset still carries them — the spec makes them mandatory. */
const DEFAULT_FLARE_RED_FLAGS = [
  "Chest pain, trouble breathing, fainting, or sudden one-sided weakness — call your local emergency number now. This is not a reset situation.",
  "A high fever that won't settle, severe or fast-worsening pain, persistent vomiting, or blood where there shouldn't be — please see a doctor.",
  "If things are getting sharply worse instead of easing, you're frightened, or you're pregnant and unsure — reach out to your coach or a doctor rather than finishing the reset on your own.",
];

/** Parse client.back_on_track_plan (coach-authored dict) into the flare card. */
function parseBackOnTrack(raw: unknown): BackOnTrack | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const title = asStr(r.title).trim();
  const intro = asStr(r.intro).trim();
  const steps = asStrArr(r.steps).map((s) => s.trim()).filter(Boolean);
  const redFlags = asStrArr(r.red_flags).map((s) => s.trim()).filter(Boolean);
  if (!title && !intro && steps.length === 0) return null;
  return {
    title: title || "Back on track",
    intro,
    steps,
    // Mandatory: a stored card with no red_flags (authored before this field)
    // still renders the default safety triggers rather than nothing.
    redFlags: redFlags.length ? redFlags : DEFAULT_FLARE_RED_FLAGS,
  };
}

/** Pick this month's do's/don'ts from plan.monthly_cards (keyed YYYY-MM). */
function parseMonthlyCard(raw: unknown, ym: string): MonthlyCard | null {
  if (!raw || typeof raw !== "object") return null;
  const c = (raw as Record<string, unknown>)[ym];
  if (!c || typeof c !== "object") return null;
  const o = c as Record<string, unknown>;
  // Only a LIVE card reaches the client. The monthly cron holds a card for the
  // coach ("pending_review", see generate-monthly-card.py review_flags) and she
  // may skip a month ("skipped"). No status = written before the field
  // existed = live.
  if (o.status !== undefined && o.status !== null && o.status !== "live") return null;
  const dos = asStrArr(o.dos).map((s) => s.trim()).filter(Boolean);
  const donts = asStrArr(o.donts).map((s) => s.trim()).filter(Boolean);
  if (dos.length === 0 && donts.length === 0) return null;
  return { month: ym, title: asStr(o.title).trim() || "This month", dos, donts };
}

/** Resolve the end-game app mode + the data its screens read. "ACTIVE" → no
 *  endgame block (the app renders the normal in-protocol experience). */
const MAINTENANCE_PRICING_LIST = Object.entries(MAINTENANCE_PRICING)
  .map(([term, inr]) => ({ termMonths: Number(term), inr }))
  .sort((a, b) => b.termMonths - a.termMonths);

export function buildEndgame(
  client: Record<string, unknown>,
  plan: AppModePlan | null,
  todayYmd: string,
  monthlyCards: unknown = null,
  /** record-derived paid-through (from PAID maintenance orders) — folded in so
   *  the app reflects a fresh payment before the Mac reconcile updates client.yaml */
  recordThrough: string | null = null,
  /** quarterly auto-debit subscription wiring (env-gated) + whether one is live */
  sub: { available: boolean; inr: number; active: boolean } = { available: false, inr: 6000, active: false },
  /** travel/illness pause + weight-loss buffer so graduation timing extends. */
  recheckOpts: RecheckOpts = {},
): { mode: AppMode; endgame: EndgameInfo | null } {
  // Effective window = the later of client.yaml + the latest PAID record.
  const fromClient = asYmd(client.maintenance_paid_through) || null;
  const paidThrough =
    fromClient && recordThrough ? (recordThrough > fromClient ? recordThrough : fromClient) : recordThrough || fromClient;

  const res = resolveAppMode(
    {
      maintenance_status: asStr(client.maintenance_status) || null,
      maintenance_paid_through: paidThrough,
      plan,
      recheckOpts,
    },
    todayYmd,
  );
  if (res.mode === "ACTIVE") return { mode: "ACTIVE", endgame: null };

  const recheck = plan ? effectiveRecheckDate(plan, recheckOpts) : null;
  // The final-week heads-up. Same recheckOpts as everything else here, so a
  // client who paused for travel is told their EXTENDED finish date, not the
  // date they would have finished had they never travelled.
  const finalStretch = resolveFinalStretch(res.mode, plan, todayYmd, recheckOpts);
  const graceUntil =
    res.mode === "GRACE" && paidThrough ? addDaysUtcYmd(paidThrough, GRACE_DAYS) : null;

  // Renewal nudge: in MAINTENANCE, flag when coverage runs out within the window.
  const renewalThreshold = addDaysUtcYmd(todayYmd, REVIEW_LEAD_DAYS);
  const renewalDueLabel =
    res.mode === "MAINTENANCE" && paidThrough && paidThrough <= renewalThreshold
      ? formatLongDate(paidThrough)
      : null;

  // Short engagements (≤ SHORT_PLAN_MAX_WEEKS, e.g. a 1-month foundation) that
  // never bought maintenance don't get the maintenance offer at graduation —
  // it's a post-full-programme product, and offering it here undercuts the
  // continue-to-full-programme conversation (coach decision 2026-07-07).
  // Clients already ON the maintenance track keep their renew offers.
  const planWeeks = Number(plan?.plan_period_weeks);
  const shortEngagement = Number.isFinite(planWeeks) && planWeeks >= 1 && planWeeks <= SHORT_PLAN_MAX_WEEKS;
  const offerMaintenance = !shortEngagement || !!paidThrough;

  return {
    mode: res.mode,
    endgame: {
      mode: res.mode,
      reason: res.reason,
      recheckDate: recheck,
      recheckLabel: recheck ? formatLongDate(recheck) : null,
      approaching: !!recheck && todayYmd < recheck,
      finishingSoon: finalStretch
        ? { daysLeft: finalStretch.daysLeft, dateLabel: formatLongDate(finalStretch.recheckDate) }
        : null,
      paidThrough,
      paidThroughLabel: paidThrough ? formatLongDate(paidThrough) : null,
      graceUntilLabel: graceUntil ? formatLongDate(graceUntil) : null,
      backOnTrack: parseBackOnTrack(client.back_on_track_plan),
      monthlyCard: parseMonthlyCard(monthlyCards, todayYmd.slice(0, 7)),
      shortEngagement,
      pricing: offerMaintenance ? MAINTENANCE_PRICING_LIST : [],
      // The quarterly auto-debit is no longer offered (coach decision 6 Dec
      // 2026: one option, 6 months paid once). The subscription wiring and
      // its webhook stay, so a mandate set up earlier still extends cover.
      subscriptionOffer: null,
      subscriptionActive: sub.active,
      renewalDueLabel,
    },
  };
}

/** A practice the client can tick today. `part` places it on the day
 *  timeline; `kind` "weekly" items are offered but never counted against the
 *  day (see practice-kind.ts). */
export interface AppPractice {
  id: string;
  name: string;
  when: string;
  details?: string;
  kind: "daily" | "weekly";
  part: DayPart;
  /** false for a weekly practice with named days that are not today */
  dueToday: boolean;
  perWeek?: number;
}

export interface AppGuideline {
  id: string;
  name: string;
  details?: string;
  kind: "guideline" | "as_needed";
}

/** One saved day of ticks, as the client's own record shows it. */
export interface AppTickDay {
  /** the DEVICE's local day the ticks belong to, YYYY-MM-DD */
  date: string;
  items: { kind: string; name: string; done: boolean; at: string | null }[];
}

/** What the new front needs beyond the shared payload. */
export interface AppSqData {
  /** 1 on the day the plan starts, counting up; 0 before it has started. */
  planDay: number;
  /** Saved tick rows for the trailing fortnight, oldest first — every item she
   *  was shown that day with whether (and when) she ticked it. It may include
   *  a row for today; the app shows today from the phone, not from here. */
  tickHistory: AppTickDay[];
  /** Whole days since the app was last opened, in the client's timezone. Null
   *  when there is no earlier open on record. Drives the return card, which
   *  must never claim anything was done or missed in between. */
  daysSinceLastOpen: number | null;
  /** Results the coach has released (released-results.ts); null until then. */
  results: AppResults | null;
  /** Progress the coach has released (progress-view.ts): the snapshot date,
   *  its plan week, her note and the weight switch. Null until she shares. */
  progress: AppProgressShare | null;
  /** The alcohol answer, plan by plan (scripts/alcohol_risk.py): true = the
   *  gentle "skip it", false = the practical line. Never the reason. */
  alcoholRisk: boolean;
}

export interface ClientAppData {
  clientId: string;
  planSlug: string;
  token: string;
  /** IANA timezone all server-side "today" math used for this render — device
   *  cookie → client.yaml#timezone → IST. The app shell compares it against
   *  the browser tz and self-corrects via the ochre_tz cookie. */
  timezone: string;
  /** Commercial tier. "package" is the full app (every existing client). A
   *  consult-only client with no published plan resolves to "discovery" — a
   *  read-only Lab Vault + Summary, Plan/Progress locked. See discovery-tier.ts
   *  + docs/DISCOVERY_TIER_SPEC.md. */
  tier: AppTier;
  /** Upgrade-credit-window state — non-null only for tier === "discovery". */
  discoveryCredit: DiscoveryCredit | null;
  /** The "Your Starting Map" artifact — non-null only for tier === "discovery". */
  discoverySummary: DiscoverySummary | null;
  /** Discovery tier only: this Foundation session was a Sequoya founding
   *  member's gift, so the credit copy speaks of the gift (7 days from the
   *  second call), not of a consult fee they never paid. */
  giftedFoundation?: boolean;
  /** Discovery onboarding stage — non-null only for tier === "discovery". Gates
   *  the app: recommendations + countdown show only at `post_call`. */
  discoveryStage: DiscoveryStage | null;
  /** The client's intake form URL (so the app can launch intake) — discovery
   *  onboarding only; null once submitted / not applicable. */
  intakeUrl: string | null;
  /** End-game app mode (package tier). "ACTIVE" = in-protocol (current app, no
   *  change). REVIEW/MAINTENANCE/GRACE/LIBRARY drive the graduation → maintenance
   *  → frozen-floor screens. Discovery tier is always "ACTIVE" here (the `tier`
   *  field gates it first). See app-mode.ts. */
  mode: AppMode;
  /** Non-null only when mode !== "ACTIVE" — the data the end-game screens read. */
  endgame: EndgameInfo | null;
  /** Which front renders: "v2" = the new shell (sq-app.tsx), absent/null =
   *  today's app. From client.yaml#app_shell; only the package builder fills
   *  it. Never branch on this directly — app-shell.ts::pickAppShell is the one
   *  place that decides, and it also requires an in-programme client. */
  appShell?: "v2" | null;
  /** Extra data only the new front reads (sq-app.tsx). Filled only when
   *  appShell is "v2", so no other client's payload grows. */
  sq?: AppSqData | null;
  /** Coach-recommended lab orders (Thyrocare primary, Acumen backup). `recommended` ones are payable in
   *  app; others show status. Universal across tiers (booking works in any mode). */
  labOrders: ClientLabOrder[];
  client: {
    firstName: string;
    program: string;
    /** Week within the CURRENT plan — what every "Week 3 of 12" label means. */
    week: number;
    totalWeeks: number;
    /** Cumulative weeks on a protocol across every phase, and the summed
     *  ceiling. Anything that represents ACCRUED PROGRESS reads these, not
     *  `week` — a continuing client's growth must not reset when a successor
     *  plan publishes. See programme-tenure.ts. */
    tenureWeek: number;
    tenureTotalWeeks: number;
    /** Coach's phase number (1 for a first plan) + the flag most callers want. */
    phaseNumber: number;
    continued: boolean;
    startDateLabel: string;
    /** true when the coach has set a meal-plan start date in the future —
     *  the plan is "on hold" and the app shows a pre-start screen until then */
    notStarted: boolean;
    /** days until the plan starts (0 once it has begun) */
    startsInDays: number;
    dosha: string[];
    doshaLabel: string;
    coachLine: string;
    /** Sequoya "Founding 20" member — shows the founding mark. Never carries
     *  the private locked rate. */
    founding?: boolean;
  };
  coach: {
    name: string;
    role: string;
    initials: string;
    whatsappNumber: string;
    whatsappPrefill: string;
    nextSession: string | null;
  };
  today: { dow: string; dateLabel: string; idx: number };
  weekStrip: { dow: string; num: number; today?: boolean }[];
  meals: AppMeal[];
  /** full-week menu grid(s) for the current fortnight — drives the
   *  "This week's menu" view + grocery shopping window */
  weekMenus: AppWeekMenu[];
  /** Today (or the start date, before the plan starts) and the next 13
   *  dates, each with the menu cell it shows (menu-dates.ts). Every surface
   *  that lists days by date reads this, so a date shows the same meals on
   *  Today, the day row and the print. */
  menuDays?: MenuDay[];
  /** every date of the plan with the menu cell it shows (menu-dates.ts
   *  menuCalendar) — the whole-week screens lay the menu out by these */
  menuCalendar?: MenuDay[];
  /** hybrid/principle plans carry ONE illustrative week — label it
   *  "Sample menu" (mix-and-match), never "This week's menu" */
  menuIsSample: boolean;
  /** every parsed recipe from the pack — rendered in-app */
  recipePack: AppRecipe[];
  /** structured shopping list, null until the coach generates one */
  grocery: AppGrocery | null;
  /** ingredient equivalence groups, pre-gated for this client */
  swapGroups: SwapGroupT[];
  /** MSQ submissions, oldest → newest (empty until the first check) */
  msqEntries: AppMsqEntry[];
  /** Programme feedback: which stage to ask now (if any) + her own goals.
   *  Optional — only the package build fills it; other tiers never ask. */
  feedback?: AppFeedback | null;
  /** Weekly check-in pre-fill derived from the daily tick log (trailing 7
   *  days) — the app should never make her re-type what it already knows.
   *  Values index the check-in's adherence segments: 0 = steady, 1 =
   *  sometimes. An item with no tick signal is simply absent; absence of a
   *  tick is not evidence of stopping, so "Stopped" is never pre-selected. */
  checkinPrefill: { supplements: Record<string, 0 | 1>; practices: Record<string, 0 | 1> };
  /** Active travel window flagged by the client (null when home).
   *  Drives the rules-based travel card + pauses the grocery list;
   *  generate-week-menu.py reads the same session as feedback.
   *  `kind` distinguishes travel / festival / illness; `location` is the
   *  destination (e.g. "Sydney, Australia") that drives the local-foods
   *  render cascade. */
  travel: {
    from: string;
    to: string;
    kind: "travel" | "festival" | "illness";
    location: string;
    context: string;
    active: boolean;
    /** Weight-loss clients only: reframe the card as "hold, don't lose" (the
     *  goal on holiday is to maintain) instead of any deficit/scale nudge. */
    holdNotLose?: boolean;
    /** Curated, plan-gated food guide for the destination/festival/situation
     *  (null when no dataset match — card falls back to generic rules). */
    localFoods?: TravelGuide | null;
  } | null;
  mealExtra: Record<string, AppMealExtra>;
  supplements: AppSupplement[];
  /** Supplements that begin NEXT week — a heads-up so the client can order
   *  ahead. NOT part of today's routine / counts / check-in. */
  upcomingSupplements: AppSupplement[];
  /** EVERY supplement in the plan, tagged with start week + status — the Plan
   *  tab's "whole plan, by week" view. Today's surfaces use `supplements`. */
  allSupplements: AppSupplement[];
  slotOrder: string[];
  /** Tickable practices: daily ones, and weekly ones (`dueToday` says whether
   *  today is one of their days). Standing rules and as-needed tools are NOT
   *  here — see `guidelines`. */
  practices: AppPractice[];
  /** Standing rules ("one coffee, before noon") and as-needed tools. Shown as
   *  guidance, asked about in the weekly check-in, never ticked daily. */
  guidelines: AppGuideline[];
  /** Practices on the plan that have not opened yet. The client sees a
   *  single warm line, never a count of what they are "missing" — the
   *  staging exists to protect them, and must not read as withholding. */
  practicesComingLater: number;
  /** Computed seed-cycling section (which seeds today) — its own section
   *  under the menu. null when the plan doesn't prescribe seed cycling. */
  seedCycling: AppSeedCycling | null;
  /** Cycle-timed cramp support (ginger tea) — non-null only on the dates
   *  around the client's period; null the rest of the month. */
  periodCare: AppPeriodCare | null;
  /** Where the client is in her cycle today — phase name, day, and a warm
   *  one-line note. Uses the shared cycle-phase module (fixture-pinned to
   *  the Python plan-side source of truth, unlike seedCycling's coarser
   *  two-phase split). null for male / postmenopausal / no-status /
   *  pregnant / lactating clients, and whenever there is no LMP on file. */
  cyclePhase: AppCyclePhase | null;
  /** Guided breathing config when the plan prescribes a breathing practice. */
  breathwork: AppBreathwork | null;
  /** Every guided somatic reset the plan prescribes, resolved from the
   *  catalogue by slug, in plan order. Empty when none are prescribed. */
  somatic: AppSomatic[];
  /** Every exercise session the plan prescribes, resolved from the catalogue by
   *  slug, in the coach's order (warm-up first, strength last). Empty when none
   *  are prescribed. A session that resolved to nothing is absent rather than
   *  empty — an empty player is a broken promise. */
  exerciseSessions: AppExerciseSession[];
  /** Guided EFT (tapping) config when the plan prescribes a tapping practice
   *  AND it has been unlocked (mind-body drip — see `mindBody`). */
  eft: AppEft | null;
  /** Guided sleep wind-down config when prescribed AND unlocked (drip). */
  sleep: AppSleep | null;
  /** Mind-body drip nudge — non-null when the NEXT technique in this client's
   *  sequence is prescribed but not yet unlocked, so the app shows a gentle
   *  "keep practising to unlock" hint (priorLabel = what to keep doing,
   *  doneCount/needed = progress). null when nothing's waiting. */
  mindBody: { nextUp: string; priorLabel: string; doneCount: number; needed: number; locked: boolean } | null;
  /** What the book says about the conditions this client came in for, and the
   *  practice for each. Empty unless the coach has opened it for them — see
   *  `deriveMindBodyReads`. */
  mindBodyReads: AppMindBodyRead[];
  /** matched reads held back as sensitive/coach-only — see MindBodyReadSet */
  mindBodyWithheld: number;
  principles: { t: string; b: string }[];
  labs: { name: string; meta: string; tone: string }[];
  /** client-facing lab vault — results vs FM-optimal + standard ranges (Phase 2 of LAB_VAULT_SPEC) */
  labVault: LabVault | null;
  journey: JourneyItem[];
  faq: { q: string; a: string }[];
  symptomScore: {
    goodAt: number;
    points: { wk: number; v: number }[];
    deltaLabel: string;
    next: string;
    caption: string;
  } | null;
  watchList: { name: string; note: string }[];
  labCheckpoints: {
    note: string;
    list: { label: string; sub: string; value: string; state: "done" | "next" | "todo" }[];
  };
  movementGoalMins: number;
  remedies: AppRemedy[];
  /** Eligible library (hard gates already applied) — what search browses. */
  remedyLib: AppRemedy[];
  /** Top 3–5 most relevant eligible remedies, each with a whyFor line. */
  remedyShelf: AppRemedy[];
  /** Schüssler tissue-salt suggestions — present only when the client is on the
   *  schussler_salts module AND the plan carries an authored tissue_salts
   *  section. null otherwise. A gentle optional adjunct. */
  tissueSalts: { overview: string; list: { name: string; reason: string; how: string; buyUrl: string }[] } | null;
  /** Free-form coach picks (off-catalogue product/remedy tips) — "Aquaphor for
   *  dry lips". Shown in the app's "Shivani's picks" section. */
  coachPicks: { title: string; forWhat: string; note: string; buyUrl: string }[];
  planRef: {
    pattern: string;
    authoredBy: string;
    forNote: string;
    phase: { currentIdx: number; list: { name: string; weeks: string; note: string }[] };
    plate: PlateItem[];
    accents: PlateItem[];
    oils: { use: string[]; avoid: string[]; note: string };
    foods: { eat: string[]; sometimes: string[]; avoid: string[] };
    /** The plan's food lines in full (nutrition.add / reduce), for the v2
     *  "Your plan's rules" sheet: the short pills above drop the reasons. */
    foodRules?: { eat: string[]; avoid: string[] };
    /** The coach's eating-out guide for THIS plan week (eating-out.ts), or
     *  null when the plan has none for it. Client-facing, printed as written. */
    eatingOut?: AppEatingOut | null;
    /** when the issued letter spells out its own food groups, render THOSE
     *  verbatim (letter parity) instead of the 3-tier paraphrase */
    letterFoods?: LetterFoods | null;
    avoidWhy: string;
    cooking: { t: string; b: string; links?: { label: string; url: string }[] }[];
    /** plain-language explanation for the top of the Plan tab — what this
     *  plan is and why this client is on it. Built from on-file conditions +
     *  eating pattern (no fabrication). */
    focus: { why: string; conditions: string[] };
    /** the client's Ayurvedic assessment (when they have one) + a short,
     *  client-friendly line on how the plan works with it. null when the
     *  client isn't on the Ayurveda track. */
    ayurveda: { constitution: string; imbalance?: string; how: string } | null;
    /** dietary highlights shown as chips, each optionally linked to a
     *  resource cheat-sheet (e.g. "Gluten-free" → hidden-sources sheet). */
    flags: { label: string; detail: string; resourceId?: string }[];
  };
  /** the letter's "sample week — swap like for like" guidance, verbatim */
  mealsNote: string;
  lessons: AppLesson[];
  resources: AppResource[];
  aiSuggested: { q: string; a: string }[];
  account: {
    name: string;
    contact: string;
    plan: string;
    member: string;
    /** initials fallback, shown when photoUrl is null or fails to load */
    avatar: string;
    /** token-scoped avatar URL when a photo exists on disk (the client's own
     *  in-app photo, or the coach/intake photo flowing through). null → use
     *  initials. */
    photoUrl: string | null;
    /** Saved lab home-collection address (from a prior order) — pre-fills the
     *  pay form so the client doesn't re-type it. "" when never entered. */
    collectionAddress: string;
    collectionPincode: string;
  };
  /** Body composition: read-only height/age from the coach dashboard +
   *  client-editable weight/waist/hip, plus the snapshot history that drives
   *  the progress charts. The app computes BMI/BMR/ratios client-side. */
  body: {
    heightCm: number | null;
    ageYears: number | null;
    sex: "M" | "F" | "";
    latest: {
      weightKg: number | null;
      waistCm: number | null;
      hipCm: number | null;
      bpSystolic: number | null;
      bpDiastolic: number | null;
      measuredOn: string | null;
    };
    /** oldest → newest; only entries that carry at least one of the tracked fields */
    history: {
      date: string;
      weightKg: number | null;
      waistCm: number | null;
      hipCm: number | null;
      bpSystolic: number | null;
      bpDiastolic: number | null;
      /** 1-5, from the daily energy sheet — not a body measurement, carried
       *  through the same snapshot so the vitals card can chart it alongside. */
      moodScore: number | null;
    }[];
  };
  /** The coach's food diary, while it is running — photos only, never a
   *  coach correction or an AI reading (see clientDiaryView). Absent on the
   *  discovery / guided tiers. */
  foodDiary?: ClientDiaryView | null;
  /** Blood-pressure readings with their times, and the coach's ask for them. */
  bp?: ClientBpView;
  /** The questionnaire the coach is waiting for. Never a score or an answer. */
  questionnaire?: { id: string; kind: QuestionnaireKind } | null;
  /** The day's nutrient target in grams (day-targets.ts), new app only and
   *  only while menu grams are on. */
  dayTargets?: DayTargets | null;
  /** The client's own supply taps, folded per order-sheet row (supply.ts). */
  supply?: Record<string, ItemSupply>;
  reminders: {
    id: string;
    label: string;
    time: string;
    on: boolean;
    cadence: "daily" | "weekly" | "every";
    /** 0=Sun … 6=Sat — only meaningful when cadence === "weekly". */
    weekday?: number;
    weekdays?: number[];
    /** "every": the gap in days (a supplement taken on non-consecutive days) */
    everyDays?: number;
    /** client has pinned their own time (survives plan regeneration) */
    timeCustom: boolean;
  }[];
  /** Daily calorie guide for weight-loss clients — computed the same way the
   *  letter generator does (Mifflin-St Jeor → TDEE → phased deficit, current
   *  week), plus a rough estimate of what THIS week's menu actually delivers
   *  and whether it's tracking the target. null when the client has no
   *  weight-loss goal or lacks body data. */
  weightLoss: {
    dailyTarget: number;
    tdee: number;
    phaseNote: string;
    /** estimated avg kcal/day of the current week's menu (null if no menu) */
    estimatedDailyKcal: number | null;
    adherence: "on_track" | "high" | "low" | null;
    /** the coach-set goal — drives the Body screen's weight-vs-goal trendline.
     *  null when no structured goal is on file. */
    goal: { startKg: number; startDate: string; targetKg: number; targetDate: string } | null;
  } | null;
  /** ISO timestamp of when this plan was last published — shown in the "Plan updated" banner. */
  planUpdatedAt: string | null;
  /** Coach note to the client about what changed in this plan update. */
  clientUpdateNote: string | null;
  /** Guided→1:1 upgrade: the old gd-* record id whose on-device history
   *  (streak, tree, feel log) the app migrates one-time on first open. */
  priorLocalStoreId?: string | null;
  /** Guided tier only — "what am I doing this week": the current phase's
   *  actions plus the standard-version disclosure. Absent/null for package
   *  and discovery, so existing builders need no change. */
  guidedWeekly?: {
    title: string;
    note: string;
    items: string[];
    /** Other phases still running this week (5R's overlaps), by name. */
    alsoActive: string[];
    /** Protocol-appropriate midday hero line (Today). */
    middayLine?: string | null;
    standardNote: string;
  } | null;
  /** Guided tier only — the programme's introduction (Plan tab + week zero),
   *  plus the practice-library players' ids for the Plan-tab library section. */
  guidedAbout?: {
    what: string;
    arc: string;
    notice: string[];
    rightFor: string[];
    assessFirst: string[];
    practiceLibraryIds: string[];
  } | null;
  /** An audio course this person owns (Calm Gut) — course-app.ts. Absent for
   *  everyone without one, so existing builders need no change. `only` marks
   *  a course-only buyer: the app is then the course and nothing else. */
  course?: AppCourse | null;
}

// ── small utils ──────────────────────────────────────────────────────────────

type Dict = Record<string, unknown>;

function asStr(v: unknown): string {
  return typeof v === "string" ? v : "";
}
/**
 * A YAML date field as an ISO day string, whether YAML gave us a string or a Date.
 *
 * `plan_period_start: '2026-08-05'` (quoted) parses as a string; the same value
 * written UNQUOTED parses as a JS Date, because js-yaml resolves the YAML
 * timestamp type. `asStr()` returns "" for the Date, and every date-driven gate
 * downstream then behaves as if the field were absent.
 *
 * That is not theoretical and it is not loud. A start date written unquoted by a
 * Python-side edit (PyYAML emits `date` objects bare) left a published, started
 * plan reading `notStarted: true` — the client app showed "your plan is getting
 * ready … finalising your start date" indefinitely, with no error anywhere and
 * correct-looking data in the file.
 *
 * Same family as the underscore-int trap: two YAML parsers, one file, different
 * types out. Read defensively at the boundary rather than trusting every writer
 * to quote.
 */
function asDayStr(v: unknown): string {
  if (typeof v === "string") return v.trim();
  if (v instanceof Date && !Number.isNaN(v.getTime())) return v.toISOString().slice(0, 10);
  return "";
}
function asArr(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

/**
 * Address to pre-fill the lab home-collection form with. Priority:
 *   1. the client's saved lab collection address (from a prior order), else
 *   2. the structured address on the record (coach-entered at client creation —
 *      the intake form does NOT collect address, so this is the only other source).
 * Returns "" for each part when nothing is on file.
 */
function resolveCollectionAddress(client: Record<string, unknown>): { address: string; pincode: string } {
  const saved = asStr(client.collection_address).trim();
  if (saved) return { address: saved, pincode: asStr(client.collection_pincode).trim() };
  const composed = [client.address_line1, client.address_line2, client.city, client.state]
    .map((v) => asStr(v).trim())
    .filter(Boolean)
    .join(", ");
  return { address: composed, pincode: asStr(client.collection_pincode).trim() || asStr(client.pincode).trim() };
}
function asStrArr(v: unknown): string[] {
  return asArr(v).filter((x): x is string => typeof x === "string");
}

/** Active conditions safe to drive CLIENT-FACING personalization. Drops
 *  unconfirmed "Suspected: …" drug-inferred conditions so an inference the
 *  coach hasn't confirmed never shapes what the client sees — lab-vault
 *  ordering, meal targeting, or the plan "why". Especially important for a
 *  health-anxious client, for whom a stray "Suspected: kidney disease" steering
 *  their app is counter-therapeutic. Coach surfaces keep the full list. */
function concernConditions(c: Dict): string[] {
  return asStrArr(c.active_conditions).filter((x) => !/^\s*suspected\s*:/i.test(x));
}

/**
 * CLIENT-FACING SAFETY GATE — the last line of defence before a coach-editable
 * free-text field (non_negotiables, foods_to_avoid) is rendered on the client
 * app. These fields have been mis-filled with coach instructions / clinical
 * shorthand / sensitive context, from manual edits, the intake reconcile, AND
 * AI/dashboard generation — so we never trust the value; we sanitise at render.
 *
 * A genuine food entry is SHORT and in food-voice ("Masala chai", "Brinjal").
 * A leaked coach note is a sentence with 3rd-person pronouns, instruction verbs,
 * clinical terms, or ALL-CAPS directives. When in doubt we DROP it — a missing
 * food line is harmless; a leaked coaching note is not.
 */
function looksLikeCoachNote(s: string): boolean {
  const t = (s || "").trim();
  if (!t) return true;
  if (t.length > 60) return true; // foods are short; a sentence is a note
  if (/\b(she|her|hers|client|coach|patient)\b/i.test(t)) return true; // 3rd-person = coach voice
  if (/[A-Z]{4,}/.test(t)) return true; // ALL-CAPS directive (NO WEIGHT LOSS, NEVER)
  if (
    /\b(never|must|do not|don'?t|should|weight[-\s]?loss|protein floor|g\/kg|egfr|lab\b|framework|prescrib|titrat|generat|calorie|frame\b|language)\b/i.test(
      t,
    )
  )
    return true;
  return false;
}
/** Returns the string if it is client-safe food text, else "". */
function clientSafeFood(s: string): string {
  return looksLikeCoachNote(s) ? "" : s.trim();
}
/** Filters a list to client-safe food entries only. */
function clientSafeFoods(list: string[]): string[] {
  return list.map((s) => clientSafeFood(s)).filter(Boolean);
}

const IST = "Asia/Kolkata";

/** Returns tz when it's an IANA name Intl can resolve, else null. */
function validTz(tz: string | null | undefined): string | null {
  const t = (tz ?? "").trim();
  if (!t) return null;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: t });
    return t;
  } catch {
    return null;
  }
}

/** The timezone the app renders "today" in: the client's device (ochre_tz
 *  cookie, auto-detected by the app shell) wins, then a coach-set
 *  client.yaml#timezone, then IST. A US client must not have her menu flip
 *  at India midnight (Krittika, 2026-07-07). */
function resolveAppTz(client: Dict, deviceTz?: string | null): string {
  return validTz(deviceTz) ?? validTz(asStr(client.timezone)) ?? IST;
}

function tzNow(tz: string): Date {
  const s = new Date().toLocaleString("en-US", { timeZone: tz });
  return new Date(s);
}

/**
 * Weekly-poll replies, oldest first, for the practice-phasing brake.
 *
 * Read separately from the journey's own sessions sweep further down, which
 * happens AFTER practices are assembled — the gate needs this before it can
 * decide what to show, and reordering two hundred lines of journey assembly to
 * share one pass would risk far more than a second read of a small directory
 * costs.
 */
async function readPollHistory(
  clientDir: string,
): Promise<{ date: string; score: PollScore }[]> {
  const out: { date: string; score: PollScore }[] = [];
  try {
    const dir = path.join(clientDir, "sessions");
    for (const n of (await fs.readdir(dir)).filter((f) => f.endsWith(".yaml"))) {
      const s = await readYamlIfExists(path.join(dir, n));
      const poll = s?.poll_response as Dict | undefined;
      const date = asStr(s?.date);
      const score = asStr(poll?.score);
      if (!poll || !date) continue;
      if (score === "good" || score === "partial" || score === "struggling") {
        out.push({ date, score });
      }
    }
  } catch {
    // No sessions directory is normal for a new client — no polls, no brake.
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

async function readYamlIfExists(p: string): Promise<Dict | null> {
  try {
    const raw = await fs.readFile(p, "utf-8");
    const d = yaml.load(raw);
    return d && typeof d === "object" ? (d as Dict) : null;
  } catch {
    return null;
  }
}

/** Count distinct days a client completed a given practice kind in the trailing
 *  N-day window — drives the mind-body drip (gate the next technique on
 *  consistency, not total count). Reads the per-client _practice_log.jsonl. */
async function practiceDaysInWindow(clientDir: string, kind: string, days = 7): Promise<number> {
  let raw: string;
  try {
    raw = await fs.readFile(path.join(clientDir, "_practice_log.jsonl"), "utf-8");
  } catch {
    return 0;
  }
  const cutoff = new Date(Date.now() - (days - 1) * 86_400_000).toISOString().slice(0, 10);
  const seen = new Set<string>();
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line) as { kind?: string; date?: string };
      if (r.kind === kind && typeof r.date === "string" && r.date >= cutoff) seen.add(r.date);
    } catch {
      /* skip a malformed line */
    }
  }
  return seen.size;
}

async function readIfExists(p: string): Promise<string | null> {
  try {
    return await fs.readFile(p, "utf-8");
  } catch {
    return null;
  }
}

// ── weekly check-in pre-fill from the daily tick log ─────────────────────────

export interface TickRowLite {
  date: string;
  items: { kind: string; id: string; done: boolean }[];
}

/**
 * Turn the trailing week of `_daily_ticks.jsonl` into pre-selected adherence
 * segments for the weekly check-in, so the client corrects instead of
 * re-typing what the app already watched her do (2026-08-05 audit: the
 * check-in asked her to hand-rate every supplement and practice the ticks
 * had already captured).
 *
 * Deliberately conservative, because tick usage varies wildly by client:
 * - Fewer than 3 active tick days in the window → no pre-fill at all. Two
 *   days of ticks cannot speak for a week.
 * - Ratio is per item against the days that item APPEARED (plans change
 *   mid-week; a supplement added Thursday isn't "sometimes" for missing
 *   Monday).
 * - ≥65% of appeared days ticked → 0 (steady) · anything above zero → 1
 *   (sometimes) · never ticked → absent. An untaken tick is silence, not a
 *   confession — "Stopped" stays a thing only the client can say.
 *
 * The file is append-only with one upserted row per device-local day; the
 * NEWEST line for a date wins, matching the shim's write semantics.
 */
export function deriveCheckinPrefill(
  rows: TickRowLite[],
  refIso?: string,
  days = 7,
): { supplements: Record<string, 0 | 1>; practices: Record<string, 0 | 1> } {
  const out: { supplements: Record<string, 0 | 1>; practices: Record<string, 0 | 1> } = {
    supplements: {},
    practices: {},
  };
  const ref = refIso ?? new Date().toISOString().slice(0, 10);
  const cutoff = new Date(new Date(`${ref}T00:00:00Z`).getTime() - (days - 1) * 86_400_000)
    .toISOString()
    .slice(0, 10);
  const byDate = new Map<string, TickRowLite>();
  for (const r of rows) {
    if (r.date && r.date >= cutoff && r.date <= ref) byDate.set(r.date, r);
  }
  const active = [...byDate.values()].filter((r) => r.items.some((i) => i.done));
  if (active.length < 3) return out;

  const appeared: Record<string, number> = {};
  const ticked: Record<string, number> = {};
  for (const r of active) {
    const seen = new Set<string>();
    for (const i of r.items) {
      if (i.kind !== "supplement" && i.kind !== "practice") continue;
      const k = `${i.kind}:${i.id}`;
      if (seen.has(k)) continue;
      seen.add(k);
      appeared[k] = (appeared[k] ?? 0) + 1;
      if (i.done) ticked[k] = (ticked[k] ?? 0) + 1;
    }
  }
  for (const k of Object.keys(appeared)) {
    const n = ticked[k] ?? 0;
    if (n === 0) continue;
    const idx = k.indexOf(":");
    const kind = k.slice(0, idx);
    const id = k.slice(idx + 1);
    const bucket = kind === "supplement" ? out.supplements : out.practices;
    bucket[id] = n / appeared[k] >= 0.65 ? 0 : 1;
  }
  return out;
}

/** Days from one YYYY-MM-DD to another (UTC arithmetic, so no DST skew). */
function ymdDiff(fromYmd: string, toYmd: string): number {
  return Math.round(
    (new Date(`${toYmd}T00:00:00Z`).getTime() - new Date(`${fromYmd}T00:00:00Z`).getTime()) / 86_400_000,
  );
}

/** The new front's extras — the saved record and how long she has been away.
 *  Every read is best-effort: a missing or broken file means an empty record
 *  and no return card, never a failed app load. */
/** Fly reads the projected flag; the Mac asks the shim. Unknown = true. */
async function loadAlcoholRisk(client: Record<string, unknown>, clientId: string, planSlug: string): Promise<boolean> {
  if (currentHost() === "fly") return client.alcohol_risk !== false;
  try {
    const out = (await runShim("alcohol-risk.py", { client_id: clientId, plan_slug: planSlug })) as { ok?: boolean; risk?: boolean };
    return out?.ok ? out.risk !== false : true;
  } catch {
    return true;
  }
}

async function loadSqData(clientId: string, clientDir: string, appTz: string, planDay: number, results: AppResults | null = null, alcoholRisk = true, progress: AppProgressShare | null = null): Promise<AppSqData> {
  const rows = await loadTickRows(clientId, 15).catch(() => []);
  const tickHistory: AppTickDay[] = rows.map((r) => ({
    date: r.date,
    items: r.items
      .filter((i) => i && typeof i.name === "string")
      .map((i) => ({ kind: String(i.kind || ""), name: String(i.kind || "") === "remedy" ? clientRemedyName(i.name) : i.name, done: i.done === true, at: typeof i.at === "string" && i.at ? i.at : null })),
  }));
  let daysSinceLastOpen: number | null = null;
  try {
    const doc = await readYamlIfExists(path.join(clientDir, "_app_opens.yaml"));
    const opens = Array.isArray(doc?.opens) ? (doc.opens as unknown[]) : [];
    const last = opens.length ? new Date(String(opens[opens.length - 1])) : null;
    if (last && !Number.isNaN(last.getTime())) {
      const lastYmd = last.toLocaleDateString("en-CA", { timeZone: appTz });
      daysSinceLastOpen = Math.max(0, ymdDiff(lastYmd, tzTodayYmd(appTz)));
    }
  } catch {
    /* no opens on record */
  }
  return { planDay, tickHistory, daysSinceLastOpen, results, alcoholRisk, progress };
}

async function loadCheckinPrefill(
  clientDir: string,
): Promise<{ supplements: Record<string, 0 | 1>; practices: Record<string, 0 | 1> }> {
  const raw = await readIfExists(path.join(clientDir, "_daily_ticks.jsonl"));
  if (!raw) return { supplements: {}, practices: {} };
  const rows: TickRowLite[] = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line) as TickRowLite;
      if (typeof r.date === "string" && Array.isArray(r.items)) rows.push(r);
    } catch {
      /* skip a malformed line */
    }
  }
  return deriveCheckinPrefill(rows);
}

// ── letter (.md) parsing ─────────────────────────────────────────────────────

interface WeekTable {
  week: number;
  /** unified shape: rows = slots, cells = Mon..Sun (7 columns) */
  rows: { slot: string; cells: string[] }[];
  /** format-B letters carry real dates per day column, "8 Jun" etc. */
  dayDates?: (string | null)[];
}


/** Normalise a meal cell: drop recipe markers (✦/✨/⭐) + bold, and blank
 *  out filler cells ("Same", "Same as Week 1", "—") so they never render
 *  as dishes. */


/** Format-B letters spell out the eating pattern as labelled food groups
 *  ("**Protein, every meal:** dal, rajma, …") under "Foods to enjoy" /
 *  "Foods to go easy on" headings. When present, the app renders THESE
 *  verbatim (letter parity) instead of paraphrasing plan YAML fields. */
export interface LetterFoodGroup {
  label: string;
  items: string[];
}
export interface LetterFoods {
  enjoyTitle: string;
  enjoy: LetterFoodGroup[];
  easyTitle: string;
  easy: string[];
  note: string;
}

// Heading shapes vary by letter generation: bold paragraphs ("**Foods to
// enjoy — build your meals around these**"), ## / ### sections ("## 🍽 Foods
// to emphasise", "### What to add — your \"yes\" list"). Items vary too:
// labelled groups ("**Protein, every meal:** dal, rajma, …"), bold-lead
// bullets ("**Amla 1–2 daily** — why…"), or 2-column tables (| Food | Why |).


// ── send-log gating ──────────────────────────────────────────────────────────
// The app shows ONLY content from letters the coach actually ISSUED.
// meal-plans/_send_log.yaml is the record of truth (written by the send
// buttons): one entry per send with letter_types + plan_slug (+ phase
// window for fortnight letters). A generated-but-never-sent draft sitting
// in the folder must never feed the app — coach rule 2026-06-10, after
// Hariharan's unsent May-5 draft surfaced a meal plan he was never given.






export interface LetterRecipe {
  title: string;
  serves?: string;
  time?: string;
  /** recipe diet tags ('vegetarian'|'vegan'|'eggetarian'|'non_vegetarian'…) +
   *  main ingredients — drive the per-client dietary safety filter */
  diet?: string[];
  /** other names this recipe answers to on a menu (library recipes only) —
   *  lets one canonical recipe absorb a near-duplicate slug. */
  aliases?: string[];
  mains?: string[];
  ingredients: string[];
  /** structured ingredients (library recipes only) — drive the cook-for-N
   *  scaler + the deterministic calorie fallback */
  ingredientsStructured?: { qty: string; unit: string; item: string }[];
  /** numeric serving count the quantities are written for */
  servingsNum?: number;
  /** accurate kcal/serving (AI-precomputed for library recipes) */
  kcalPerServing?: number;
  /** nutrients this recipe is rich in per serving (Phase-2 nutrient engine) —
   *  drives the warm per-week "nourishment" note in the client app. */
  richIn?: string[];
  method: string[];
  /** minutes of actual cooking (library recipes only). `0` = nothing in this
   *  recipe is cooked, which is how the preparation-aware `foods_to_avoid`
   *  gate tells a raw kachumber from a cooked sabzi. `undefined` = not
   *  recorded (letter-pack recipes, remedy probes) → verb-scan fallback. */
  cookTimeMin?: number;
  tip?: string;
  imageUrl?: string;
  imageCredit?: string;
  /** per-ingredient-line nutrient record, so a per-client adaptation can
   *  re-derive the figures by subtraction (see recipe-nutrients.ts). */
  nutrientLines?: NutrientLine[];
  nutrientServings?: number;
  /** grams of protein / carbs / fat / fibre per serving, only when the
   *  recipe's own computation is complete enough to show (meal-macros.ts). */
  macros?: Macros;
  /** a hand-set "one serving is" (recipe YAML serving_portion), which wins
   *  over the computed one (recipe-portion.ts). */
  servingPortion?: unknown;
  /** foods taken OUT of this recipe for this client (see recipe-adapt.ts).
   *  Empty/absent means the recipe is the catalogue's own. */
  omits?: string[];
  /** true when a method step still names an omitted food, so the client-facing
   *  line has to be an instruction rather than a note. */
  omitsInSteps?: boolean;
  /** pre-authored language translations (library recipes only) — passthrough
   *  to the kitchen-sheet surface. */
  translations?: RecipeTranslations;
}

/** A same-titled library recipe's translations, only when its English lines
 *  are exactly this recipe's. Translations pair to ingredients and method BY
 *  INDEX (menu-translate.ts::translateRecipe), so borrowing them for a letter
 *  recipe with a different method — or one adapted for this client (onion
 *  taken out, a step dropped) — printed Hindi for the wrong step, one that
 *  could still name the removed food. */
export function borrowedTranslations(
  r: { ingredients: string[]; method: string[]; omits?: string[] },
  lib: { ingredients: string[]; method: string[]; translations?: RecipeTranslations } | undefined,
): RecipeTranslations | undefined {
  if (!lib?.translations) return undefined;
  if (r.omits && r.omits.length) return undefined;
  const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);
  return same(r.ingredients, lib.ingredients) && same(r.method, lib.method) ? lib.translations : undefined;
}

/** The structured recipe library (fm-database/data/_recipes/) — the plan-side
 *  source of truth for recipe methods. Detailed plans no longer need a
 *  generated recipes letter: any menu dish that matches a library recipe (or
 *  a coach-pinned plan.nutrition.recipes slug) gets its full method from
 *  here. Letter-parsed recipes still take precedence when they exist —
 *  they're personalised to the client. */
/** Parse a recipe YAML's optional `translations:` block into the typed shape,
 *  keeping only string name / string-array ingredients + method per language.
 *  Anything malformed is dropped — a bad translation must never break a recipe. */
function parseRecipeTranslations(raw: unknown): RecipeTranslations | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const out: RecipeTranslations = {};
  for (const [lang, val] of Object.entries(raw as Dict)) {
    if (!val || typeof val !== "object") continue;
    const t = val as Dict;
    const entry: RecipeTranslations[string] = {};
    const name = asStr(t.name);
    if (name) entry.name = name;
    const ingredients = asStrArr(t.ingredients);
    if (ingredients.length) entry.ingredients = ingredients;
    const method = (asArr(t.steps ?? t.method) as unknown[]).map((s) => String(s)).filter(Boolean);
    if (method.length) entry.method = method;
    if (entry.name || entry.ingredients || entry.method) out[lang] = entry;
  }
  return Object.keys(out).length ? out : undefined;
}

export async function loadLibraryRecipes(): Promise<{ slug: string; recipe: LetterRecipe }[]> {
  const dir = path.join(getCataloguePath(), "_recipes");
  let files: string[] = [];
  try {
    files = await fs.readdir(dir);
  } catch {
    return [];
  }
  const out: { slug: string; recipe: LetterRecipe }[] = [];
  const yamlFiles = files.filter((f) => f.endsWith(".yaml") && !f.startsWith("_"));
  // Parsing ~300 recipe YAMLs was a fixed ~50 ms+ on every app open. Reuse the
  // last parse while NOTHING in the folder has changed — the signature is every
  // file's name, size and mtime, so an added, removed or edited recipe (a coach
  // approval, a Mutagen sync) is picked up on the very next call. The array is
  // copied on the way out; the recipe objects themselves are never mutated by
  // any caller (each consumer builds new objects from them).
  const stats = await Promise.all(
    yamlFiles.map((f) => fs.stat(path.join(dir, f)).catch(() => null)),
  );
  const sig =
    dir +
    "\n" +
    yamlFiles
      .map((f, i) => `${f}:${stats[i] ? `${stats[i]!.size}:${stats[i]!.mtimeMs}` : "-"}`)
      .join("\n");
  if (libraryRecipesCache && libraryRecipesCache.sig === sig) return libraryRecipesCache.recipes.slice();
  // Read every file at once (order kept — results land by index), then parse in
  // directory order exactly as before.
  const texts = await Promise.all(
    yamlFiles.map((f) => fs.readFile(path.join(dir, f), "utf8").catch(() => null)),
  );
  for (let fi = 0; fi < yamlFiles.length; fi++) {
    const f = yamlFiles[fi];
    const text = texts[fi];
    if (text === null) continue; // unreadable file — skipped, as before
    try {
      const r = yaml.load(text ?? "") as Dict;
      if (!r || !asStr(r.name) || !Array.isArray(r.steps) || !r.steps.length) continue;
      const ingStruct = (asArr(r.ingredients) as Dict[])
        .map((i) => ({ qty: asStr(i.qty), unit: asStr(i.unit), item: asStr(i.item) }))
        .filter((i) => i.item);
      const ingredients = ingStruct
        .map((i) => formatIngredientChip(i.qty, i.unit, i.item))
        .filter(Boolean);
      const prep = Number(r.prep_time_min) || 0;
      const cook = Number(r.cook_time_min) || 0;
      const mins = prep + cook;
      // Distinct from `cook` above: a recipe that never recorded a cook time
      // must NOT read as cook_time_min = 0 ("nothing is cooked") — that would
      // let the avoid gate call a sauteed onion raw.
      const cookTimeMin =
        r.cook_time_min == null || Number.isNaN(Number(r.cook_time_min))
          ? undefined
          : Number(r.cook_time_min);
      const imgRaw = r.image as Dict | undefined;
      const imgFile = imgRaw ? asStr(imgRaw.file) : "";
      const imgUrl =
        imgFile && asStr(imgRaw?.rights_status) !== "none"
          ? `/recipe-images/${imgFile}`
          : undefined;
      // only surface a credit for borrowed (web/forwarded) photos — our own /
      // licensed photos need no line
      const imgCredit =
        imgUrl && asStr(imgRaw?.rights_status) === "web_reference_uncleared"
          ? asStr(imgRaw?.credit) || undefined
          : undefined;
      out.push({
        slug: asStr(r.slug) || f.replace(/\.yaml$/, ""),
        recipe: {
          title: asStr(r.name),
          serves: asStr(r.servings) || undefined,
          servingsNum: Number(r.servings) || undefined,
          kcalPerServing: Number(r.kcal_per_serving) || undefined,
          richIn: asStrArr(r.rich_in),
          nutrientLines: Array.isArray(r.nutrient_lines)
            ? (r.nutrient_lines as NutrientLine[])
            : undefined,
          nutrientServings: Number(r.nutrient_servings) || undefined,
          macros: macrosFromServing(r.nutrients_per_serving as Dict | undefined, r.nutrient_coverage_pct) ?? undefined,
          servingPortion: r.serving_portion,
          diet: asStrArr(r.diet),
          aliases: asStrArr(r.aliases),
          mains: asStrArr(r.main_ingredients),
          time: mins ? `${mins} min` : undefined,
          ingredients,
          ingredientsStructured: ingStruct.length ? ingStruct : undefined,
          method: (asArr(r.steps) as unknown[]).map((s) => String(s)),
          cookTimeMin,
          tip: asStr(r.one_line) || asStr(r.headnote) || undefined,
          imageUrl: imgUrl,
          imageCredit: imgCredit,
          translations: parseRecipeTranslations(r.translations),
        },
      });
    } catch {
      /* one malformed library file never breaks the app */
    }
  }
  libraryRecipesCache = { sig, recipes: out };
  return out.slice();
}
let libraryRecipesCache: { sig: string; recipes: { slug: string; recipe: LetterRecipe }[] } | null =
  null;

// ── Per-client recipe gate (diet + avoid list) ───────────────────────────────
// Extracted from loadClientAppData 2026-07-28. It had to become reusable when
// the RECIPE GENERATOR needed to know which catalogue recipes a given client can
// actually see: the generator skips writing a recipe for any dish "the catalogue
// already answers", but it was asking the UNGATED library. For a Jain client
// that skipped Foxtail millet pulao — which the app then gated away for naming
// onion — so the dish reached her phone with no method from either tier. One
// exported gate, used by the reader and the writer, is what keeps the two
// answers to "can this client see this recipe?" from drifting apart.

const MEAT_RE =
  /\b(chicken|mutton|lamb|beef|pork|fish|prawn|shrimp|crab|seafood|\bmeat\b|keema|kheema|bacon|ham\b|turkey|egg whites?\b)\b/i;
// `bhurji` is NOT here. It reads as an egg word because anda bhurji is the
// famous one, but bhurji just means "scramble" — paneer bhurji and tofu bhurji
// are vegetarian and vegan dishes. Including it classified all four of the
// library's paneer/tofu scrambles as eggetarian, which hid them from every
// vegetarian and vegan client (reported 2026-07-28: cl-009's dinner "Paneer
// bhurji (1 cup) + jowar roti" opened with no method). The egg versions are
// still caught — they all say "egg" in the title, which `\begg(s|y)?\b` reads.
const EGG_RE = /\begg(s|y)?\b|omelette|omelet|anda bhurji|shakshuka|frittata/i;
const JAIN_RE =
  /\b(onion|garlic|potato|aloo|ginger.?garlic|beetroot|radish|mooli|sweet potato|\byam\b|arbi|colocasia|shallot|spring onion|leek)\b/i;
const JAIN_NEGATED_RE = /no.?onion|no.?garlic|without (onion|garlic)|onion.?free|garlic.?free/i;

/** The whole text a gate judges a recipe on — title, headline ingredients, and
 *  the FULL ingredient list. Scanning title+mains only let tempering onion and
 *  garlic ("2 piece garlic", never a main ingredient) slip past the Jain gate. */
function recipeGateText(r: LetterRecipe): string {
  return `${r.title} ${(r.mains ?? []).join(" ")} ${(r.ingredients ?? []).join(" ")}`;
}

/** 0 vegan · 1 vegetarian · 2 eggetarian · 3 omnivore. */
function recipeDietLevel(r: LetterRecipe): number {
  const d = (r.diet ?? []).map((x) => x.toLowerCase());
  const text = recipeGateText(r);
  if (d.some((x) => /non.?veg/.test(x)) || MEAT_RE.test(text)) return 3;
  if (d.includes("eggetarian") || EGG_RE.test(text)) return 2;
  if (d.includes("vegan")) return 0;
  return 1; // vegetarian default
}

/**
 * Build the one gate that decides whether a client may be shown a recipe.
 *
 * DIETARY SAFETY: a client must NEVER see a recipe outside their diet (the
 * original bug: an eggetarian saw "Chicken and vegetable poha" under "Vegetable
 * poha"). Jain adds the root-vegetable / allium screen on top.
 *
 * AVOID-LIST SAFETY: catalogue recipes are generic, so one can name a food this
 * client avoids (coach concern 2026-07-13, when catalogue recipes became the
 * first choice over the personalised pack). Parsing + matching live in
 * foods-to-avoid.ts, which understands preparation qualifiers — "raw onion"
 * drops only the recipes that use onion uncooked.
 */
export function buildClientRecipeGate(client: {
  dietary_preference?: unknown;
  foods_to_avoid?: unknown;
}): (r: LetterRecipe) => boolean {
  const pref = asStr(client.dietary_preference).toLowerCase();
  const clientDietLevel = /vegan/.test(pref)
    ? 0
    : /egg/.test(pref) && !/no.?egg|egg.?free/.test(pref)
      ? 2
      : /non.?veg|pescat|fish|chicken|\bmeat\b|omnivore/.test(pref)
        ? 3
        : /vegetarian|jain|\bveg\b/.test(pref)
          ? 1
          : 3; // no/unknown preference → assume omnivore (don't over-filter)
  const clientIsJain = /jain/.test(pref);
  const avoidsSafe = buildAvoidFilter(asStr(client.foods_to_avoid)).safe;
  return (r: LetterRecipe): boolean => {
    if (recipeDietLevel(r) > clientDietLevel) return false;
    if (clientIsJain) {
      const jt = recipeGateText(r);
      if (JAIN_RE.test(jt) && !JAIN_NEGATED_RE.test(jt)) return false;
    }
    return avoidsSafe(r);
  };
}

/**
 * Gate, then ADAPT, then gate again.
 *
 * A recipe the client may not see is not automatically a recipe they must go
 * without: for an allium-avoiding or Jain client the offending ingredient is
 * usually a tempering aromatic, and taking it out leaves the dish intact. See
 * recipe-adapt.ts for what it will and will not rewrite.
 *
 * Returns the recipe to show, or null to hide it — so every caller keeps the
 * same shape it had when this was a plain filter.
 */
export function buildClientRecipeAdapter(
  client: {
    dietary_preference?: unknown;
    foods_to_avoid?: unknown;
  },
  /** the ingredient table, when the caller has it — enables the nutrient
   *  recompute. Without it an adapted recipe keeps the catalogue's figures,
   *  which is what it did before recipe-nutrients.ts existed. */
  nutrientTable?: LoadedTable | null,
): (r: LetterRecipe) => LetterRecipe | null {
  const gate = buildClientRecipeGate(client);
  const pref = asStr(client.dietary_preference).toLowerCase();
  // The words that can cause a rejection AND are safe to simply leave out.
  // Preparation-qualified entries ("raw onion") are deliberately excluded: the
  // gate already allows the cooked use, so there is nothing to remove.
  const terms = [
    ...buildAvoidFilter(asStr(client.foods_to_avoid)).blanket,
    ...(/jain/.test(pref)
      ? ["onion", "garlic", "potato", "beetroot", "radish", "shallot", "leek", "spring onion"]
      : []),
  ];
  return (r: LetterRecipe): LetterRecipe | null => {
    if (gate(r)) return r;
    if (!terms.length) return null;
    const a = adaptRecipeForAvoids(r, terms);
    if (!a) return null;
    // The adapted recipe must clear the very gate that rejected the original.
    // Without this re-check an incomplete rewrite would ship as a pass.
    if (!gate(a.recipe)) return null;
    // Its calories are the catalogue's until they are re-derived: an aloo sabzi
    // shown without its potato was still reporting the potato. Subtracting the
    // removed lines is exact (recipe-nutrients.ts).
    // BACKSTOP. Even an adaptable food can BE the dish — an onion soup, a
    // salad that is mostly spring onion. When what is being removed is most of
    // the recipe by weight, what is left is not the dish any more, so it stays
    // hidden rather than being served as a shadow of itself.
    const lines = r.nutrientLines ?? [];
    if (lines.length) {
      const total = lines.reduce((sum, l) => sum + l.g, 0);
      const gone = lines
        .filter((l) => a.removedIngredientIndices.includes(l.i))
        .reduce((sum, l) => sum + l.g, 0);
      if (total > 0 && gone / total >= 0.5) return null;
    }
    const n = recomputeWithoutSync(
      nutrientTable ?? null,
      r.nutrientLines,
      r.nutrientServings,
      a.removedIngredientIndices,
    );
    return {
      ...a.recipe,
      omits: a.omitted,
      omitsInSteps: a.stepsStillMention,
      // Without the recompute the catalogue figures still count the removed
      // food, so the grams go too rather than show the wrong dish's numbers.
      ...(n
        ? { kcalPerServing: n.perServing.kcal, richIn: n.richIn, macros: macrosFromServing(n.perServing, n.coveragePct) ?? undefined }
        : { macros: undefined }),
    };
  };
}

// ── Recipe-consistency gate (the "no recipe beats a wrong recipe" guarantee) ──
// The LAST seam before a recipe reaches a client. Even if matching or generation
// drifts, this refuses to show a recipe that (a) is garbled (no ingredients or no
// method), or (b) does not actually contain EVERY headline ingredient the dish
// names. A failing recipe renders as the clean dish name + portion, never as
// nonsense — which is what erodes trust and compliance. Kept deliberately
// CONSERVATIVE: it only kills clear nonsense, so it doesn't hide good recipes.
//
// (b) used to accept a recipe that covered ANY ONE headline food, on the
// assumption a dish names a single distinctive ingredient. That let the "<recipe>
// with <extras>" resolver rule (buildNameResolver) attach a plain base recipe to
// a dish that adds a second, real ingredient the base doesn't have: "Soft
// scrambled eggs with spinach and ghee" matched the catalogue's plain "Scrambled
// eggs" — no spinach — because "eggs" alone satisfied the gate, so "spinach"
// silently vanished from a client's actual breakfast (reported 2026-07-31,
// cl-005). Requiring every headline food closes that: a base recipe missing one
// of the dish's named ingredients now fails the gate and the resolver falls
// through to the client's own AI-authored recipe (which does have it), or to no
// recipe at all — never a recipe quietly short one ingredient.

/** True when `recipe` is safe to show for `dish`: it has real content and it
 *  actually contains every headline ingredient the dish names. Exported so the
 *  coach's menu pre-flight flags the same dishes the client app would silently
 *  drop. */
export function recipeConsistentWithDish(
  dish: string,
  r: { title?: string; ingredients?: string[]; method?: string[]; mains?: string[] },
): boolean {
  // (a) garble guard — a recipe with no ingredients or no method is nonsense.
  if (!r.ingredients?.length || !r.method?.length) return false;
  // (b) headline-ingredient presence — ALL of them, not just one.
  const dishToks = dishHeadlineFoods(dish);
  if (!dishToks.length) return true; // dish has no distinctive food (e.g. "Kitchari") — trust the match
  const blob = recipeLibKey(
    [r.title ?? "", ...(r.mains ?? []), ...(r.ingredients ?? [])].join(" "),
  );
  const recipeToks = new Set(blob.split(" ").filter((t) => t.length >= 3).map(foldFood));
  return dishToks.every((t) => recipeToks.has(t));
}

/** One thing a dish can resolve to, plus every name it answers to. A library
 *  recipe answers to exactly one (its title); a home remedy answers to its
 *  display name, its slug and all its aliases. */
interface NamedCandidate<T> {
  names: string[];
  value: T;
}

/** Does `key` (a recipeLibKey-normalised, space-separated string) contain
 *  `token` as a WHOLE WORD? Singular/plural fold together ("date"⇄"dates",
 *  "juice"⇄"juices") but nothing else does, so "methi" can never be found
 *  inside "methionine". */
function containsWord(key: string, token: string): boolean {
  const stem = token.replace(/(?:es|s)$/, "");
  if (!stem) return false;
  // One compiled pattern per stem (speed only — a non-global RegExp keeps no
  // state between .test calls). The remedy resolver asks this for every name
  // of every remedy on every dish, and compiling afresh each time was a large
  // share of the app's server render.
  let re = containsWordRe.get(stem);
  if (!re) {
    re = new RegExp(`(?:^| )${stem}(?:e?s)?(?: |$)`);
    containsWordRe.set(stem, re);
  }
  return re.test(key);
}
const containsWordRe = new Map<string, RegExp>();

/** The legacy containment the library resolver has always used: raw substring.
 *  Loose (it also matches inside a longer word), but it is what buys stem
 *  tolerance for the 300-recipe library, and tightening it would silently
 *  re-decide which recipe hundreds of live menu slots open. New match surfaces
 *  use `containsWord`; this one stays frozen under the library. */
const containsLoose = (key: string, token: string): boolean => key.includes(token);

/**
 * How rare a token is across the candidate corpus — document frequency, where
 * the "document" is a CANDIDATE (all the names it answers to collapsed into
 * one), not a name. The question being asked is "how many library entries does
 * this word identify", so a remedy listing `chaas` as both slug-word and alias
 * still counts once.
 */
function tokenDocFrequency<T>(candidates: NamedCandidate<T>[]): Map<string, number> {
  const df = new Map<string, number>();
  for (const c of candidates) {
    const seen = new Set<string>();
    for (const n of c.names) for (const t of recipeLibToks(n)) seen.add(t);
    for (const t of seen) df.set(t, (df.get(t) ?? 0) + 1);
  }
  return df;
}

/**
 * The shared dish → candidate matcher. Exact normalised-name match wins
 * outright; otherwise a strict token near-equality scan over every name each
 * candidate answers to. `contains` is the containment policy (see the two
 * above) — the only axis on which the library and remedy surfaces differ.
 *
 * `distinctiveOneWordNames` opts a surface into one extra, LAST-RESORT rule
 * (see the bottom of the scan). It is off for the library, so `_recipes`
 * matching is bit-for-bit what it always was.
 */
export function buildNameResolver<T>(
  candidates: NamedCandidate<T>[],
  contains: (key: string, token: string) => boolean,
  distinctiveOneWordNames = false,
): (dish: string) => T | undefined {
  const byExactKey = new Map<string, T>();
  for (const c of candidates)
    for (const n of c.names) {
      const k = recipeLibKey(n);
      if (k && !byExactKey.has(k)) byExactKey.set(k, c.value);
    }
  // Each candidate's WHOLE identity as one key — every name it answers to run
  // together. The per-name scan asks "is the dish this name?"; the last-resort
  // rule asks "is every word of the dish one this entry answers to?". Built
  // once per resolver, alongside the corpus word counts it is judged against.
  const df = distinctiveOneWordNames ? tokenDocFrequency(candidates) : new Map<string, number>();
  const identity = distinctiveOneWordNames
    ? candidates.map((c) => ({
        c,
        key: c.names.map(recipeLibKey).join(" "),
        width: new Set(c.names.flatMap(recipeLibToks)).size,
      }))
    : [];
  // Every name's tokens + key, worked out once per resolver rather than once per
  // name per dish (speed only — both are pure functions of the name). A client
  // menu asks this resolver hundreds of times over a ~300-recipe library.
  const prepared = candidates.map((c) => ({
    value: c.value,
    names: c.names.map((name) => ({ rt: recipeLibToks(name), rk: recipeLibKey(name) })),
  }));
  // The answer is a pure function of the dish text, and the same dishes recur
  // across a menu's weeks — remember each one for the life of this resolver.
  const memo = new Map<string, T | undefined>();
  const resolveOnce = (dish: string): T | undefined => {
    // A slot's recipe may come ONLY from the component that gives the dish its
    // identity — its first substantive one (primaryDishPart; bracket-aware, so
    // a " + " inside a portion annotation no longer shreds it, and a tempering
    // aromatic listed first is skipped). Scanning on past it is how a trailing
    // side hijacked the slot: Nazneen's evening snack "Sabja seeds drink (…) +
    // Masala Roasted Chana (2 tbsp)" opened the CHANA method, because no sabja
    // recipe existed yet. When the primary has no recipe the slot gets none —
    // the overlay then offers the recipe pack, which is honest; someone else's
    // method sitting under the client's dish name is not.
    const pill = primaryDishPart(dish);
    const exact = byExactKey.get(recipeLibKey(pill));
    if (exact) return exact;
    const pt = recipeLibToks(pill);
    if (!pt.length) return undefined;
    const pk = recipeLibKey(pill);
    let best: { r: T; hit: number; slack: number; pos: number } | undefined;
    for (const c of prepared) {
      for (const { rt, rk } of c.names) {
        if (!rt.length) continue;
        const hit = rt.filter((t) => contains(pk, t)).length;
        const extra = pt.filter((t) => !contains(rk, t)).length;
        // (a) near-equality (≥2 title tokens hit, ≤1 missed, ≤1 extra), or
        // (b) the ENTIRE multi-token recipe title appears in the primary
        //     component — a dish that is "<recipe> with <sides>" (e.g. "Besan
        //     chilla with onion + capsicum") IS that recipe plus additions.
        // (c) single-token title matched by a single-token dish.
        // Guard on (a): NEVER accept a match that has BOTH a missed recipe token
        // AND an extra dish token — that is a DIFFERENT dish, not a portion/side
        // variation. "Tofu and spinach curry" vs recipe "Tofu Vegetable Curry"
        // (miss "vegetable" + extra "spinach") must NOT match — the dish names a
        // different headline ingredient. "no match > wrong match". A dish that is
        // "<recipe> + <side>" (extra, no miss) still matches; a recipe with a lead
        // descriptor the dish drops ("Cilantro Mint Chutney" ← "mint chutney":
        // miss, no extra) still matches. Only miss AND extra together is rejected.
        const ok =
          (hit >= 2 && rt.length - hit <= 1 && extra <= 1 &&
            (rt.length - hit === 0 || extra === 0)) ||
          (hit === rt.length && rt.length >= 2) ||
          (rt.length === 1 && hit === 1 && pt.length === 1);
        // slack = how far from an exact match (unmatched recipe tokens + extra
        // dish tokens). Prefer more hits, then the CLOSEST title — so
        // "Vegetable poha" wins over "Chicken and vegetable poha".
        const slack = rt.length - hit + extra;
        // pos = where the title first appears among the dish's tokens. On an
        // otherwise-tied match, the title that starts EARLIEST wins — the head
        // dish, not a trailing medium: "Ragi-oats porridge in almond milk" →
        // Ragi porridge, not Almond Milk.
        const pos = Math.min(...rt.map((t) => { const i = pt.indexOf(t); return i < 0 ? 1e9 : i; }));
        if (
          ok &&
          (!best ||
            hit > best.hit ||
            (hit === best.hit && (slack < best.slack || (slack === best.slack && pos < best.pos))))
        )
          best = { r: c.value, hit, slack, pos };
      }
    }
    if (best) return best.r;
    if (!distinctiveOneWordNames) return undefined;
    // ── LAST RESORT: a DISTINCTIVE one-word name, corroborated ──────────────
    // Rule (b) accepts a dish that contains a recipe's whole name, but only
    // from two words up, because a one-word name is normally too weak to
    // identify anything: "Fresh Ginger Tea" reduces to ["ginger"], and letting
    // that claim a slot would hand "Ginger garlic paste" a cup of tea.
    //
    // That blanket refusal also loses real matches. "Spiced buttermilk /
    // chaas" IS the Spiced Lassi (Buttermilk) remedy — which answers to the
    // one-word alias `chaas` — but no single one of its names clears the
    // 2-token bar (`spiced` is only in the display name, `chaas` only in the
    // aliases), so 6 live slots opened to an apology.
    //
    // What separates the two is not the word COUNT, it is how much the word
    // narrows the catalogue — so measure that from the corpus rather than
    // curate a list, and the rule keeps working as entries are added. df is
    // the number of entries a word names: `chaas` names exactly one, so
    // reading it is an identification; `ginger` names 18 and `water` 26, so
    // reading either is a coincidence. Hence df === 1 — not a tuned cutoff but
    // the definitional floor, "this word belongs to one entry and no other".
    //
    // Distinctiveness alone still is not enough, because a distinctive word
    // can appear inside a dish that is plainly something else — "Oats porridge
    // with figs" is not the soaked-figs remedy. So the REST of the dish has to
    // corroborate: every other content word must also be one this entry
    // answers to (`oats`/`porridge` are not, and sink it). Measured over the
    // 15 published menus, that pair is what tells `chaas` (accepted) apart
    // from `Pumpkin seeds`→seed-cycling, `Fresh papaya`→papaya-juice-for-
    // hyperacidity and `BBQ chicken`→bone-broth (all refused: each shares only
    // a FRAGMENT of a longer name, never a whole one).
    //
    // Runs only when nothing above matched, so it can add a method to a blank
    // slot but can never re-decide one that already resolves.
    let alt: { r: T; width: number } | undefined;
    for (const { c, key, width } of identity) {
      if (!pt.every((t) => contains(key, t))) continue;
      const owns = c.names.some((n) => {
        const rt = recipeLibToks(n);
        return rt.length === 1 && df.get(rt[0]) === 1 && contains(pk, rt[0]);
      });
      // On the (rare) tie the leaner identity wins — the entry the dish
      // accounts for most of, rather than one with a long alias list to catch
      // things in.
      if (owns && (!alt || width < alt.width)) alt = { r: c.value, width };
    }
    return alt?.r;
  };
  return (dish: string): T | undefined => {
    if (memo.has(dish)) return memo.get(dish);
    const r = resolveOnce(dish);
    memo.set(dish, r);
    return r;
  };
}

/**
 * Build the dish → library-recipe resolver. Behaviour is unchanged from when
 * this held the matcher inline: one name per recipe (its title), matched with
 * the legacy loose containment.
 *
 * Extracted to module scope so the dashboard's menu-image coverage scan
 * resolves dishes EXACTLY as the client app does — one source of truth, no
 * drift. Pass a diet-filtered list to match what a given client can see, or
 * the full library for a coverage flag.
 */
export function buildLibraryRecipeResolver(
  libraryRecipes: { slug: string; recipe: LetterRecipe }[],
): (dish: string) => LetterRecipe | undefined {
  return buildNameResolver(
    // `aliases` (2026-07-28) lets ONE canonical recipe answer to the other
    // names a menu writes it as, instead of the library carrying a duplicate
    // YAML per phrasing ("Kachumber" + "Kachumber salad" were byte-identical).
    // Aliases are additional exact/near-match names only — they do not loosen
    // any matching rule, so a recipe with no aliases resolves exactly as before.
    libraryRecipes.map((l) => ({
      names: [l.recipe.title, ...(l.recipe.aliases ?? [])].filter(Boolean),
      value: l.recipe,
    })),
    containsLoose,
  );
}

// ── home-remedy fallback (the "no method at all" gap) ────────────────────────
// Roughly a third of live menu slots resolved to NOTHING — and the biggest
// clusters were not missing recipes at all, they were remedies: CCF tea,
// spiced buttermilk/chaas, amla, the honey+ACV morning drink, papaya juice,
// tender coconut water. The menu generators deliberately weave food-type
// remedies (kitchen_remedy / vegetable_juice) into a detailed client's MEALS
// rather than leaving them on the remedy shelf (coach rule 2026-06-15) — but
// the dish→method resolver only ever read _recipes/, so those slots opened to
// an apology. home_remedies/ has 224 entries, 213 with full `preparation`.
//
// The remedy is a FALLBACK, never a competitor: it is consulted only after the
// curated recipe library AND the client's own recipe pack have both missed.

/** Only remedies you INGEST, and only ones with a method. `route: external` is
 *  57 massages, steams, packs and gargles — serving one as "how to make your
 *  breakfast" would be worse than the blank tile it replaces. */
export function isMealMethodRemedy(r: AppRemedy): boolean {
  // A stage remedy (pregnancy, period, menopause, lactation) is never a
  // meal's method: "Coconut water" on a man's evening menu opened "Coconut
  // Water with Lemon for Morning Sickness" (cl-911, 7 Dec 2026). The coach can
  // still assign one; assigned remedies do not come through this fallback.
  return r.route !== "external" && !r.stub && r.prepSteps.length > 0 && r.suitableStages.length === 0;
}

/** The ingestible, method-bearing slice of the remedy catalogue. */
export async function loadRemedyFallbackLibrary(): Promise<AppRemedy[]> {
  return (await loadRemedyLibrary()).filter(isMealMethodRemedy);
}

/**
 * Project a remedy into the shape the meal overlay and recipe pack render.
 *
 * A remedy carries what a recipe does not: a dose, a timing window, a duration
 * and CONTRAINDICATIONS. The render shape has nowhere structured to put any of
 * them — `tip` is not shown in the meal overlay at all — so they are folded
 * into the method text, cautions last. Dropping a caution to show a method
 * would be strictly worse than showing nothing.
 *
 * `ingredients` stays empty on purpose: a remedy's ingredients live inside its
 * preparation prose, and inventing a list would put words in the coach's
 * mouth. The overlay hides that section when it is empty.
 */
export function homeRemedyAsRecipe(r: AppRemedy, opts: { meal?: boolean } = {}): LetterRecipe {
  const method = [...r.prepSteps];
  if (r.dose) method.push(`How much: ${r.dose}`);
  // As a MEAL's method the menu slot already says when, and the plan says for
  // how long. The remedy's own timing and duration are written for the
  // condition it treats ("throughout a colitis flare", "while the dry cough
  // persists", "the first trimester") and contradicted the slot (cl-911).
  if (!opts.meal) {
    if (r.timing) method.push(`When: ${r.timing}`);
    if (r.duration) method.push(`How long: ${r.duration}`);
  }
  const cautions: string[] = [];
  const seen = new Set<string>();
  for (const c of [...r.cautions, ...r.avoidIn]) {
    const t = c.trim().replace(/\.$/, "");
    const k = t.toLowerCase();
    if (t && !seen.has(k)) {
      seen.add(k);
      cautions.push(t);
    }
  }
  if (cautions.length)
    method.push(
      `⚠️ Take care — skip this or check with your coach first if any of these apply to you: ${cautions.join("; ")}.`,
    );
  return {
    title: r.name,
    // never rendered; `mains` is the blob the diet, avoid-list and
    // dish-consistency checks read, and a remedy's foods are named in the
    // names it answers to.
    mains: [r.name, ...r.aliases],
    ingredients: [],
    method,
    tip: r.summary || undefined,
  };
}

/**
 * Build the dish → home-remedy resolver, mirroring the library one: exact
 * normalised-name match first, then the same token near-equality scan — but
 * over EVERY name the remedy answers to (display name, slug, aliases), because
 * a menu says "Cumin-Coriander-Fennel tea" where the catalogue says "CCF Tea".
 * Case never matters: both sides go through recipeLibKey.
 *
 * Containment here is WORD-BOUNDARY (`containsWord`), not the library's legacy
 * substring: this surface matches against slugs and aliases, which are short
 * and food-shaped, so a substring rule would hand "Methi water" to a methionine
 * anything. And the same consistency gate the library answers to applies, read
 * against the remedy's preparation prose since it has no ingredient list.
 *
 * This surface ALSO opts into the distinctive-one-word-name rule, which the
 * library does not — a remedy's words are scattered across a display name, a
 * slug and a handful of aliases, so the dish that names it may line up with no
 * single one of them. A recipe has exactly one name and no such gap.
 */
/**
 * A remedy whose name JOINS foods ("Orange Juice and Coconut Water Blend",
 * "Coconut Water with Lemon and Rock Salt") is a particular preparation, and
 * only answers a dish that names every one of them. Plain "Coconut water (1
 * glass)" is coconut water: serving the orange blend's method put foods on
 * the client's glass that the coach never wrote (cl-911, 7 Dec 2026). A
 * single-part name ("CCF Tea", "Kokum Sherbet") is not affected.
 */
export function remedyPartsNamedByDish(remedyName: string, dish: string): boolean {
  const words = (s: string) => new Set(s.toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 2));
  const dishWords = words(dish);
  const parts = remedyName
    .replace(/\([^)]*\)/g, " ")
    .split(/\b(?:with|and)\b|\+|&/i)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length < 2) return true;
  return parts.every((p) => [...words(p)].some((w) => dishWords.has(w)));
}

export function buildHomeRemedyResolver(
  remedies: AppRemedy[],
): (dish: string) => LetterRecipe | undefined {
  const candidates = remedies.map((r) => ({
    names: [r.name, r.slug, ...r.aliases].filter(Boolean),
    value: { remedy: r, recipe: homeRemedyAsRecipe(r, { meal: true }) },
  }));
  const resolve = buildNameResolver(candidates, containsWord, true);
  return (dish: string): LetterRecipe | undefined => {
    const hit = resolve(dish);
    if (!hit) return undefined;
    const head = primaryDishPart(dish);
    if (!remedyPartsNamedByDish(hit.remedy.name, head)) return undefined;
    return recipeConsistentWithDish(head, {
      title: hit.recipe.title,
      mains: hit.recipe.mains,
      ingredients: hit.remedy.prepSteps,
      method: hit.recipe.method,
    })
      ? hit.recipe
      : undefined;
  };
}

/**
 * The whole dish → method chain, in priority order, at module scope so the
 * ORDER itself is testable — it is the thing that decides what opens on a
 * client's phone, and it used to be a closure buried inside the payload
 * assembly where no test could reach it.
 *
 * CATALOGUE FIRST (coach decision 2026-07-12): a curated library recipe is
 * preferred over an AI-generated pack recipe. The library is vetted, correct,
 * and photo-backed; the AI pack is the FALLBACK, used only when the catalogue
 * doesn't cover the dish. A mismatched library entry is gated out by
 * recipeConsistentWithDish and falls through cleanly rather than attaching
 * nonsense.
 *
 * The home-remedy catalogue comes LAST and only ever fills a gap: every real
 * recipe, curated or personalised, has already had its say, so adding it
 * cannot change what an already-resolving slot opens.
 *
 * Every branch judges the PRIMARY component, not the whole cell. Against the
 * whole cell the gate is toothless (any component's food satisfies it) and
 * matchPackRecipe — which does no splitting at all — happily returns a
 * trailing side's recipe. That is the second half of the Nazneen hijack: even
 * with the library scoped to the primary, the pack would still have served
 * Masala Roasted Chana for a sabja-led slot.
 */
export function buildDishRecipeResolver(sources: {
  fromLibrary: (dish: string) => LetterRecipe | undefined;
  packRecipes: LetterRecipe[];
  fromRemedy: (dish: string) => LetterRecipe | undefined;
}): (dish: string) => LetterRecipe | undefined {
  // Order is CATALOGUE FIRST, AI LAST — the coach's standing design rule: prefer
  // curated content, minimise AI-generated recipes. Both _recipes/ and
  // home_remedies/ are catalogue, so BOTH outrank the per-client AI pack.
  //
  // The remedy tier sat below the pack when it was first added (a conservative
  // "change nothing that already resolves" instinct), which quietly inverted that
  // rule: an AI recipe was beating curated content. It also lost safety
  // information — a catalogue remedy carries contraindications and cautions the
  // generated recipe has no way to know about, so the AI version winning meant a
  // client could read a method with the warnings stripped off.
  const resolveOnce = (dish: string): LetterRecipe | undefined => {
    const head = primaryDishPart(dish);
    const libR = sources.fromLibrary(dish);
    if (libR && recipeConsistentWithDish(head, libR)) return libR;
    const remR = sources.fromRemedy(dish);
    if (remR) return remR;
    return matchPackRecipe(head, sources.packRecipes);
  };
  // Pure in the dish text for a given set of sources, and the payload asks the
  // same dishes again and again (today's meals, every week's nourishment note,
  // the recipe pack) — answer each once. Speed only; same object returned.
  const memo = new Map<string, LetterRecipe | undefined>();
  return (dish: string): LetterRecipe | undefined => {
    if (memo.has(dish)) return memo.get(dish);
    const r = resolveOnce(dish);
    memo.set(dish, r);
    return r;
  };
}

/**
 * Every component of a compound dish that has its own method, labelled.
 *
 * The primary component's recipe is EXCLUDED — the overlay already shows it in
 * full above, and repeating it as a list entry reads like two different dishes.
 *
 * Plain foods are skipped rather than "resolved": a spoon of ghee, a bowl of
 * curd and a kiwi are not recipes, and `everyday-ghee` alone would otherwise
 * attach a method to 68 published slots. The test is the dish's own words, not
 * whether the library happens to hold a same-named entry.
 */
export function componentRecipesFor(
  dish: string,
  primary: LetterRecipe | undefined,
  /** The payload's own dish→method chain. Passed in rather than imported so a
   *  test can drive this with a stub and so it can never diverge from the
   *  resolver the rest of the payload uses. */
  resolve: (d: string) => LetterRecipe | undefined,
): AppComponentRecipe[] {
  const parts = splitDishComponents(dish);
  if (parts.length < 2) return [];

  const out: AppComponentRecipe[] = [];
  const seen = new Set<string>();
  if (primary) seen.add(primary.title.toLowerCase().trim());

  for (const part of parts) {
    const title = (part.title || "").trim();
    if (!title || isPlainComponent(title)) continue;
    const r = resolve(title);
    if (!r) continue;
    const key = r.title.toLowerCase().trim();
    if (seen.has(key)) continue;          // the headline, or the same recipe twice
    seen.add(key);
    if (!r.method?.length) continue;      // a title with no method helps nobody
    out.push({
      title,
      ingredients: r.ingredients ?? [],
      method: r.method,
      mins: r.time,
      serves: r.serves,
    });
  }
  return out;
}

/**
 * Is this component food rather than cooking?
 *
 * A PREFIX regex was tried first and was too narrow in exactly the way that
 * matters: it skipped "Ghee (1 tsp)" but let "warm water" and "sesame seeds"
 * through, and the library duly attached a five-step method to each. Seen on a
 * live menu.
 *
 * So the test is compositional — strip portions, drop qualifiers and units, and
 * skip only when EVERY remaining word is itself a plain food. That keeps
 * "soft jowar roti with ghee" (roti is not plain) and "Kachumber salad", while
 * dropping "warm water" and "sesame seeds", which differ from the kept ones
 * only by what their words ARE.
 */
const PLAIN_FOODS = new Set([
  "water", "ghee", "butter", "curd", "dahi", "yogurt", "yoghurt", "milk", "paneer",
  "buttermilk", "chaas", "honey", "jaggery", "salt", "lemon", "lime",
  "kiwi", "apple", "banana", "pear", "guava", "papaya", "orange", "mosambi",
  "pomegranate", "berries", "melon", "grapes", "chikoo", "sapota", "amla", "fruit",
  "dates", "date", "raisins", "anjeer", "figs", "fig", "prunes", "apricots",
  "almonds", "almond", "walnuts", "walnut", "cashews", "pistachios", "brazil",
  "peanuts", "nuts", "nut", "seeds", "seed", "sesame", "til", "pumpkin",
  "sunflower", "flaxseed", "flax", "chia", "sabja", "melonseeds",
]);
/** Words that qualify a food without making it a dish. */
const PLAIN_QUALIFIERS = new Set([
  "warm", "hot", "cold", "chilled", "room", "temperature", "plain", "fresh", "raw",
  "soaked", "roasted", "dry", "toasted", "ground", "powdered", "small", "large",
  "handful", "glass", "cup", "bowl", "katori", "piece", "pieces", "slice", "slices",
  "tsp", "tbsp", "ml", "g", "gm", "gms", "grams", "kg", "and", "of", "with", "a", "an", "the",
]);

export function isPlainComponent(title: string): boolean {
  const words = title
    .replace(/\([^)]*\)/g, " ")            // portions
    .toLowerCase()
    .replace(/[^a-z\s-]/g, " ")
    .split(/[\s-]+/)
    .filter(Boolean)
    .filter((w) => !PLAIN_QUALIFIERS.has(w));
  if (!words.length) return true;          // nothing but qualifiers/portions
  return words.every((w) => PLAIN_FOODS.has(w));
}

// Snack/drink category fallback. Most no-recipe menu slots are simple assemblies
// (nuts + fruit, buttermilk, herbal tea, curd) that don't warrant a unique
// recipe — but should still show a suitable real photo rather than a bare tile.
// Each maps to a representative image in public/recipe-images/categories/. Order
// is priority: the defining item (a drink, makhana, sprouts, curd) wins over a
// trailing garnish. Classified on the FIRST component first, then the whole
// dish, so "apple + almonds" reads as fruit (the lead), "almonds + apple" as
// nuts. Keep in sync with the categories/ image set + the dashboard scan.
const SNACK_CATEGORIES: [string, RegExp][] = [
  ["buttermilk", /\b(buttermilk|chaas|chhaas|lassi)\b/i],
  ["herbal-tea", /\b(ccf|tea|kadha|kashayam|infusion|tisane)\b/i],
  ["infused-water", /\b((jeera|methi|ajwain|cumin|lemon|warm|saunf|fennel|coriander)\s+water)\b/i],
  ["coconut-water", /\b(coconut water|tender coconut|nariyal pani)\b/i],
  ["sherbet", /\b(kokum|aam panna|sherbet|sharbat|panna)\b/i],
  ["protein-shake", /\b(protein|collagen|whey|smoothie|milkshake|shake)\b/i],
  ["makhana", /\b(makhana|makhane|fox.?nut|phool makhana)\b/i],
  ["sprouts", /\bsprout/i],
  ["curd-yogurt", /\b(curd|yogurt|yoghurt|dahi|raita|hung.?curd)\b/i],
  ["hummus", /\bhummus\b/i],
  ["chivda", /\b(chivda|chiwda|chidwa|namkeen|puffs?)\b/i],
  ["nuts", /\b(almonds?|walnuts?|cashews?|pistachios?|brazil|peanuts?|nuts?)\b/i],
  ["seeds", /\b((pumpkin|sunflower|water.?melon)\s+seeds?|flax|chia|sesame|\btil\b|seeds?)\b/i],
  ["dry-fruit", /\b(dates?|raisins?|anjeer|figs?|dry fruit|dried fruit|prunes?|apricots?)\b/i],
  ["fruit", /\b(apple|banana|pear|guava|papaya|orange|kiwi|berr|melon|pomegranate|amla|grapes?|chikoo|sapota|mosambi|fruit)\b/i],
  ["veg-sticks", /\b(cucumber|carrot|radish|veggie stick|crudit|salad|chaat)\b/i],
];

function categoryFor(text: string): string | null {
  for (const [cat, re] of SNACK_CATEGORIES) if (re.test(text)) return cat;
  return null;
}

/** A representative category photo for a snack/drink dish that doesn't resolve
 *  to a recipe — first component first, then the whole dish. Returns null when
 *  nothing matches (the caller then falls back to the labelled tile). Exported
 *  so the dashboard coverage scan counts category-covered dishes as covered. */
export function snackCategoryImage(dish: string): string | undefined {
  const cat = categoryFor(primaryDishPart(dish)) ?? categoryFor(dish);
  return cat ? `/recipe-images/categories/${cat}.jpg` : undefined;
}

/** The pack (AI-generated) branch of `recipeFor`, extracted so the coach
 *  dashboard can flag exactly the dishes the client app serves from the
 *  AI-generated recipe pack (vs the catalogue library). Returns the pack recipe
 *  that WOULD be served for `dish`, or undefined when the pack has no consistent
 *  match (the catalogue then fills the gap). Keep in lockstep with recipeFor. */
export function matchPackRecipe(
  dish: string,
  recipes: LetterRecipe[],
): LetterRecipe | undefined {
  const LETTER_TITLE_STOP = new Set(["with", "and", "the", "for", "style"]);
  const dk = suppKey(dish);
  let best: { r: LetterRecipe; score: number; misses: number } | undefined;
  for (const r of recipes) {
    const rk = suppKey(r.title);
    if (rk === dk) return r; // exact name — always wins (no gate, mirrors recipeFor)
    const rToks = rk.split(" ").filter((t) => t.length >= 3 && !LETTER_TITLE_STOP.has(t));
    if (!rToks.length) continue;
    const misses = rToks.filter((t) => !dk.includes(t)).length;
    if (misses > (rToks.length >= 3 ? Math.floor(rToks.length / 3) : 0)) continue;
    const score = rToks.length - 2 * misses;
    if (!best || score > best.score || (score === best.score && misses < best.misses))
      best = { r, score, misses };
  }
  const packR = best?.r;
  if (!packR) return undefined;
  // THE ASYMMETRY GUARD, mirroring buildNameResolver (2026-07-28). A match that
  // BOTH misses a title token AND carries an extra dish token is a DIFFERENT
  // dish, not a portion or descriptor variation: "Foxtail millet pulao" vs the
  // pack's "Foxtail Millet Upma" (miss `upma`, extra `pulao`) must not match.
  // The scorer above tolerates one missing token out of three, which is right
  // for "Mint chutney" ← "Cilantro Mint Chutney" (miss, no extra) but wrong the
  // moment the dish names a different headline preparation.
  //
  // Additive: this can only turn a match into NO match, never change which
  // recipe wins. That is the safe direction — the client sees a clean dish name
  // instead of someone else's method.
  const dishToks = recipeLibToks(dish);
  const titleToks = recipeLibToks(packR.title);
  const titleMisses = titleToks.filter((t) => !dishToks.includes(t)).length;
  const dishExtras = dishToks.filter((t) => !titleToks.includes(t)).length;
  if (titleMisses > 0 && dishExtras > 0) return undefined;
  if (recipeConsistentWithDish(dish, packR)) return packR;
  return undefined;
}

/** Load + parse a plan's AI-generated recipe pack (`meal-plans/<planSlug>-recipes.md`
 *  sidecars) — the same source loadClientAppData reads. The coach dashboard pairs
 *  this with matchPackRecipe to flag AI-served menu dishes. */
export async function loadPackRecipes(
  clientId: string,
  planSlug: string,
): Promise<LetterRecipe[]> {
  const dir = path.join(getPlansRoot(), "clients", clientId, "meal-plans");
  let files: string[] = [];
  try {
    files = await fs.readdir(dir);
  } catch {
    return [];
  }
  let md = "";
  for (const n of files) {
    if (n.endsWith("-recipes.md") && n.startsWith(planSlug)) {
      md += "\n\n" + ((await readIfExists(path.join(dir, n))) ?? "");
    }
  }
  return parseRecipes(md);
}

export function parseRecipes(md: string): LetterRecipe[] {
  const out: LetterRecipe[] = [];
  // Letter generations drifted on the recipe marker (✦ / ✨ / ⭐) — accept
  // all three, same as cleanDishCell does for menu cells (fix 2026-06-11:
  // Dhanishta's ⭐-era sidecars parsed to zero recipes, so her dishes had
  // no methods and the recipe-pack resource vanished).
  const parts = md.split(/^### [✦✨⭐] /m).slice(1);
  for (const part of parts) {
    const lines = part.split("\n");
    const title = lines[0].trim();
    const body = lines.slice(1).join("\n");
    const meta = body.match(/\*\*Serves:\*\*\s*([^|]+)\|\s*\*\*Time:\*\*\s*(.+)/);
    const ingredients: string[] = [];
    // Letters often split a dish into qualified groups, e.g.
    // "**Method (Eggs):**" + "**Method (Ragi Roti):**" — collect per
    // group so multi-part dishes read clearly in the overlay.
    const methodGroups: { qual: string; steps: string[] }[] = [];
    let tip: string | undefined;
    let mode: "none" | "ing" | "meth" = "none";
    // Where the ingredient block ended. The prose-method rescue below reads
    // only from AFTER this line, so a recipe's opening blurb can never be
    // mistaken for a cooking step.
    let lastIngIdx = -1;
    const bodyLines = body.split("\n");
    let stoppedAt = bodyLines.length;
    for (let i = 0; i < bodyLines.length; i++) {
      const t = bodyLines[i].trim();
      const ingM = t.match(/^\*\*Ingredients\s*(?:\(([^)]+)\))?:?\*\*/i);
      if (ingM) { mode = "ing"; lastIngIdx = i; continue; }
      const methM = t.match(/^\*\*Method\s*(?:\(([^)]+)\))?:?\*\*/i);
      if (methM) {
        mode = "meth";
        methodGroups.push({ qual: methM[1]?.trim() ?? "", steps: [] });
        continue;
      }
      if (/^\*\*Tip:?\*\*/i.test(t)) { tip = t.replace(/^\*\*Tip:?\*\*\s*/i, ""); mode = "none"; continue; }
      if (t.startsWith("## ") || t.startsWith("### ")) { stoppedAt = i; break; }
      if (mode === "ing" && t.startsWith("- ")) { ingredients.push(t.slice(2).trim()); lastIngIdx = i; }
      if (mode === "meth" && /^\d+\./.test(t) && methodGroups.length) {
        methodGroups[methodGroups.length - 1].steps.push(t.replace(/^\d+\.\s*/, "").trim());
      }
    }
    const multi = methodGroups.filter((g) => g.steps.length).length > 1;
    const method = methodGroups.flatMap((g) =>
      g.steps.map((s, i) => (multi && g.qual && i === 0 ? `${g.qual}: ${s}` : s)),
    );
    // FALLBACK (2026-06-11): the ⭐-era sidecars use a looser shape — bold
    // group headers ("**For the bhakri:**"), bare bullet ingredients, and
    // METHOD AS PROSE PARAGRAPHS with no "Method:" marker or numbering.
    // When the structured pass found nothing, read that shape instead so
    // every recipe renders fully in-app.
    if (!ingredients.length && !method.length) {
      for (const rawLine of body.split("\n")) {
        const t = rawLine.trim();
        if (!t || t === "---" || t.startsWith("## ") || t.startsWith("### ")) continue;
        const groupM = t.match(/^\*\*(.+?)\*\*$/);
        if (groupM) {
          ingredients.push(`— ${groupM[1].replace(/:$/, "").trim()} —`);
          continue;
        }
        if (t.startsWith("- ") || t.startsWith("• ")) {
          ingredients.push(t.replace(/^[-•]\s*/, ""));
          continue;
        }
        // prose paragraph → one method step
        if (t.length > 30) method.push(t.replace(/\*\*/g, ""));
      }
    } else if (!method.length && lastIngIdx >= 0) {
      // PROSE-METHOD RESCUE (2026-07-28). The ⭐-era letters label the
      // ingredients (`**Ingredients (1 serving):**` + bullets) but write the
      // method as a bare paragraph — no `**Method:**` header, no numbering. The
      // structured pass found the ingredients, so the loose fallback above
      // (guarded on BOTH being empty) never ran and the method was dropped
      // silently: cl-004's "Foxtail Millet Upma" rendered as an ingredient list
      // with nothing under "How to make it".
      //
      // Read from after the LAST ingredient only. Scanning the whole body would
      // pull in a recipe's opening blurb ("A cooling, no-cook assembly…") and
      // present it to the client as step 1.
      for (const rawLine of bodyLines.slice(lastIngIdx + 1, stoppedAt)) {
        const t = rawLine.trim();
        if (!t || t === "---" || t.startsWith("- ") || t.startsWith("• ")) continue;
        // Bold-only group headers and the **Serves:**/**Tip:** meta lines are
        // structure, not method — they were consumed above.
        if (t.startsWith("**")) continue;
        if (t.length > 30) method.push(t.replace(/\*\*/g, ""));
      }
    }
    out.push({
      title,
      serves: meta ? meta[1].trim() : undefined,
      time: meta ? meta[2].trim() : undefined,
      ingredients,
      method,
      tip,
    });
  }
  return out;
}


interface LetterRemedyBlurb {
  title: string;
  how: string;
  what: string;
}






// ── remedy catalogue ─────────────────────────────────────────────────────────


const CAT_ICON: Record<string, string> = {
  kitchen_remedy: "bowl",
  infused_water: "water",
  ayurvedic_churan: "leaf",
  herbal_tea: "leaf",
  vegetable_juice: "droplet",
  kashayam: "droplet",
  spice_blend: "sparkle",
  other: "leaf",
};

function remedyIcon(category: string, route: string, slug: string): string {
  if (route !== "external") return CAT_ICON[category] || "leaf";
  if (/steam|inhal/.test(slug)) return "steam";
  if (/gargle|rinse|swish|wash|eyewash|nasal|drops|pulling|gum/.test(slug)) return "droplet";
  return "hand";
}

let remedyCache: AppRemedy[] | null = null;
let remedyCacheAt = 0;

let tsSaltCache: Map<string, { name: string; how: string; buyUrl: string }> | null = null;
let tsSaltCacheAt = 0;
/** slug → {client-friendly name, typical-use, buy link} for the tissue_salt
 *  catalogue. Clients order cell salts by the SHORT biochemic name (Nat Mur,
 *  Kali Mur) + number, so we surface that — "Nat Mur (No. 8)" — not the chemical
 *  name. Buy link is an Amazon India search for the SBL 6X product (specific
 *  ASINs go out of stock; a search always resolves and lets them pick a brand). */
async function loadTissueSaltMap(): Promise<Map<string, { name: string; how: string; buyUrl: string }>> {
  if (tsSaltCache && Date.now() - tsSaltCacheAt < 60_000) return tsSaltCache;
  const dir = path.join(getCataloguePath(), "tissue_salts");
  const map = new Map<string, { name: string; how: string; buyUrl: string }>();
  let entries: string[] = [];
  try {
    entries = await fs.readdir(dir);
  } catch {
    return map;
  }
  for (const name of entries) {
    if (!name.endsWith(".yaml") && !name.endsWith(".yml")) continue;
    const d = await readYamlIfExists(path.join(dir, name));
    if (!d) continue;
    const slug = asStr(d.slug) || name.replace(/\.ya?ml$/, "");
    // aliases[0] is the short biochemic order-name ("Nat Mur", "Kali Mur").
    const aliases = Array.isArray(d.aliases) ? (d.aliases as unknown[]).map(asStr) : [];
    const abbrev = aliases[0] || clientRemedyName(asStr(d.display_name)) || humanize(slug);
    const num = d.salt_number;
    const displayName = num != null && `${num}`.trim() ? `${abbrev} (No. ${num})` : abbrev;
    const buyUrl = `https://www.amazon.in/s?k=${encodeURIComponent(`SBL ${abbrev} 6X tablets`)}`;
    map.set(slug, {
      name: displayName,
      how: asStr(d.typical_use).replace(/\s+/g, " ").trim(),
      buyUrl,
    });
  }
  tsSaltCache = map;
  tsSaltCacheAt = Date.now();
  return map;
}


async function loadRemedyLibrary(): Promise<AppRemedy[]> {
  if (remedyCache && Date.now() - remedyCacheAt < 60_000) return remedyCache;
  const dir = path.join(getCataloguePath(), "home_remedies");
  let entries: string[] = [];
  try {
    entries = await fs.readdir(dir);
  } catch {
    return [];
  }
  const out: AppRemedy[] = [];
  for (const name of entries) {
    if (!name.endsWith(".yaml") && !name.endsWith(".yml")) continue;
    const d = await readYamlIfExists(path.join(dir, name));
    if (!d) continue;
    const slug = asStr(d.slug) || name.replace(/\.ya?ml$/, "");
    const category = asStr(d.category) || "other";
    const route = asStr(d.route) === "external" ? "external" : "internal";
    const prep = asStr(d.preparation).trim();
    const summary = scrubAuthors(asStr(d.summary).replace(/\s+/g, " ").trim());
    const stub = !prep || /flesh out before clinical use/i.test(summary);
    const aliases = asStrArr(d.aliases);
    const prepSteps = prep
      ? prep
          .split(/\n(?=\d+[.)]\s)|(?<=\.)\s+(?=\d+[.)]\s)/)
          .flatMap((chunk) => chunk.split(/\n{2,}/))
          .map((s) => scrubAuthors(s.replace(/^\d+[.)]\s*/, "").replace(/\s+/g, " ").trim()))
          .filter(Boolean)
      : [];
    out.push({
      slug,
      name: clientRemedyName(asStr(d.display_name)) || humanize(slug),
      also: aliases.slice(0, 2).map(humanize).join(" · "),
      aliases,
      category,
      route,
      icon: remedyIcon(category, route, slug),
      summary,
      prepSteps,
      dose: scrubAuthors(asStr(d.typical_dose).replace(/\s+/g, " ").trim()),
      duration: scrubAuthors(asStr(d.duration).replace(/\s+/g, " ").trim()),
      timing: scrubAuthors(asStr(d.timing_notes).replace(/\s+/g, " ").trim()),
      cautions: asStrArr(d.contraindications).map(scrubAuthors),
      indications: asStrArr(d.indications),
      bal: asStrArr(d.balances_dosha),
      agg: asStrArr(d.aggravates_dosha),
      virya: asStr(d.virya) || null,
      stub,
      suitableSex: (asStr(d.suitable_sex) as "any" | "female" | "male") || "any",
      suitableStages: asStrArr(d.suitable_stages),
      avoidIn: asStrArr(d.avoid_in),
    });
  }
  out.sort((a, b) => a.name.localeCompare(b.name));
  remedyCache = out;
  remedyCacheAt = Date.now();
  return out;
}

// ── nutrition tier parsing ───────────────────────────────────────────────────

/** "Eggs (2–3 daily): excellent source of …" → "Eggs (2–3 daily)".
 *  No mid-phrase truncation — pills wrap, and the "is this okay?"
 *  lookup needs every food word intact (e.g. maida inside a paren). */
function shortFoodName(item: string): string {
  let s = item.split(":")[0].trim();
  // a dash before a number starts a quantity ("Eggs — 2 a day"); "omega-3" is a word
  s = s.replace(/(?:\s*[—–]|\s+-)\s*\d.*$/, "").trim();
  return s;
}

// ════ Option A: structured app_menu ⇆ WeekTable conversion ════════════════

/** plan.app_menu → the loader's internal WeekTable shape. */
export function appMenuToWeekTables(menu: Dict): WeekTable[] {
  const weeks = (menu.weeks as Dict[]) ?? [];
  return weeks.map((w) => {
    const days = (w.days as Dict[]) ?? [];
    // slot order = first-seen order across the week
    const slotOrder: string[] = [];
    for (const d of days)
      for (const s of (d.slots as Dict[]) ?? []) {
        const name = asStr(s.slot);
        if (name && !slotOrder.includes(name)) slotOrder.push(name);
      }
    return {
      week: Number(w.week) || 1,
      dayDates: Array.isArray(w.day_dates) ? (w.day_dates as (string | null)[]) : undefined,
      rows: slotOrder.map((slot) => ({
        slot,
        cells: Array.from({ length: 7 }, (_, di) => {
          const d = days[di];
          const hit = ((d?.slots as Dict[]) ?? []).find((s) => asStr(s.slot) === slot);
          return hit ? asStr(hit.dish) : "";
        }),
      })),
    };
  });
}





/** Cycle-timed cramp support: surface a ginger-tea prompt only on the dates
 *  that help — from ~2 days before the expected period through the first few
 *  crampy days — so the client never has to work out when to start it. Returns
 *  null outside that window (nothing shows). Pure + reuses the cycle math. */
export function computePeriodCare(
  enabled: boolean,
  client: Dict,
  todayUTC: Date,
): AppPeriodCare | null {
  if (!enabled) return null;
  const cs = String(client.cycle_status ?? "").toLowerCase();
  if (cs === "postmenopausal" || cs === "not_applicable") return null;
  const lmpStr = asStr(client.last_menstrual_period);
  const lmp = lmpStr ? new Date(`${lmpStr}T00:00:00Z`) : null;
  if (!lmp || isNaN(lmp.getTime())) return null;
  const rawLen = Number(client.cycle_length_days);
  const cycleLength =
    Number.isFinite(rawLen) && rawLen >= 20 && rawLen <= 45 ? Math.round(rawLen) : 28;
  const daysSince = Math.floor((todayUTC.getTime() - lmp.getTime()) / 86_400_000);
  const dayInCycle = (((daysSince % cycleLength) + cycleLength) % cycleLength) + 1;
  const isPre = dayInCycle >= cycleLength - 2; // ~2 days before the next period
  const isDuring = dayInCycle <= 4; // the first few days (cramps peak days 2-3)
  if (!isPre && !isDuring) return null;
  const recipe =
    "Simmer a 1-inch piece of fresh ginger (sliced or lightly smashed) in 1½ cups water for 7-8 minutes, strain, and add a squeeze of lemon. Have 2-3 cups through the day. A heat pad on your lower tummy helps alongside it.";
  if (isPre) {
    const daysToPeriod = cycleLength - dayInCycle + 1;
    return {
      heading: "Your period's due soon",
      line: `About ${daysToPeriod} day${daysToPeriod === 1 ? "" : "s"} to go — start your ginger tea now to get ahead of the cramps.`,
      recipe,
    };
  }
  return {
    heading: "Ginger tea for cramps",
    line: `Day ${dayInCycle} — keep the ginger tea going while the cramps are around.`,
    recipe,
  };
}

/** Today's cycle-phase card for the daily view. Pure + unit-testable.
 *  Delegates the phase math to the shared cycle-phase module (the same
 *  5-phase model the plan generator / checker act on) so the app can never
 *  tell the client a different phase than the plan was built for. Null when
 *  no phase applies (male / postmenopausal / pregnant / lactating / no LMP)
 *  — the card simply doesn't render.
 *
 *  HIGH CONFIDENCE ONLY, and this is the whole point of the function. The
 *  cycle day is a modulo of days-since-LMP, so a months-old date still
 *  yields a perfectly plausible "day 3 of 23" — on the coach's chip that is
 *  useful (she can see it is an estimate and go refresh the date), but
 *  telling a CLIENT she is on day 3 of her period when the app is
 *  extrapolating from a 25-day-old date on an irregular cycle is worse than
 *  telling her nothing. Every other phase-keyed surface (recipe scorer,
 *  exercise gate, suggester) already gates on confidence === "high"; this
 *  one was the outlier, and it was the only one a client could see.
 *
 *  Low confidence therefore renders nothing here. Her seed-cycling section
 *  already carries the "tell me when your period started" prompt, so the
 *  ask is made once, in the place built for it, rather than twice. */
export function computeCyclePhaseCard(
  client: Dict,
  todayUTC: Date,
): AppCyclePhase | null {
  const ctx = cyclePhaseForDisplay(client, todayUTC);
  if (!ctx || !ctx.phase || ctx.phase === "postmenopausal") return null;
  if (ctx.cycleDay == null) return null;
  if (ctx.confidence !== "high") return null;
  return {
    phase: ctx.phase,
    label: PHASE_LABELS[ctx.phase],
    dayInCycle: ctx.cycleDay,
    cycleLength: ctx.cycleLength,
    note: PHASE_NOTES[ctx.phase],
    estimate: false,
  };
}

/** Work out which seeds the client should eat TODAY from her cycle data, so
 *  she never has to count cycle days herself. Pure + unit-testable. */
export function computeSeedCycling(
  enabled: boolean,
  client: Dict,
  todayUTC: Date,
): AppSeedCycling | null {
  if (!enabled) return null;
  const FOLLICULAR = ["flaxseed", "pumpkin seed"];
  const LUTEAL = ["sesame (til)", "sunflower seed"];
  const schedule = {
    follicular: "1 tbsp ground flaxseed + 1 tbsp ground pumpkin seed daily",
    luteal: "1 tbsp ground sesame (til) + 1 tbsp ground sunflower seed daily",
  };
  const cycleStatus = String(client.cycle_status ?? "").toLowerCase();
  const suppressed =
    cycleStatus === "postmenopausal" || cycleStatus === "not_applicable";
  const rawLen = Number(client.cycle_length_days);
  const cycleLength =
    Number.isFinite(rawLen) && rawLen >= 20 && rawLen <= 45 ? Math.round(rawLen) : 28;

  // DAILY mode — no ovulatory cycle to phase to → all four seeds every day.
  if (suppressed) {
    return {
      mode: "daily",
      phase: null,
      dayInCycle: null,
      cycleLength,
      lastPeriodStart: null,
      needsDate: false,
      today: {
        seeds: [...FOLLICULAR, ...LUTEAL],
        line: "All four seeds today",
        note: "Grind about 1 tbsp each of flaxseed, pumpkin, sesame and sunflower (≈2 tbsp total) into your food. Take them together every day for the nutrients.",
      },
      schedule,
    };
  }

  // PHASED mode — needs the period start date.
  const lmpStr = asStr(client.last_menstrual_period);
  const lmp = lmpStr ? new Date(`${lmpStr}T00:00:00Z`) : null;
  if (!lmp || isNaN(lmp.getTime())) {
    return {
      mode: "phased",
      phase: null,
      dayInCycle: null,
      cycleLength,
      lastPeriodStart: null,
      needsDate: true,
      today: {
        seeds: [],
        line: "Tell me when your period started",
        note: "Tap “My period started today” on the first day of your next period and I'll pick the right seeds for you each day.",
      },
      schedule,
    };
  }

  const daysSince = Math.floor((todayUTC.getTime() - lmp.getTime()) / 86_400_000);
  // 1-indexed day within the cycle, robust to a stale or future date.
  const dayInCycle = (((daysSince % cycleLength) + cycleLength) % cycleLength) + 1;
  const ovulation = Math.round(cycleLength / 2);
  const phase: "follicular" | "luteal" = dayInCycle <= ovulation ? "follicular" : "luteal";
  const seeds = phase === "follicular" ? FOLLICULAR : LUTEAL;
  const note =
    phase === "follicular"
      ? "Grind 1 tbsp flaxseed + 1 tbsp pumpkin seed into your food today (curd, a smoothie or dal). These support the first half of your cycle."
      : "Grind 1 tbsp sesame (til) + 1 tbsp sunflower seed into your food today (curd, a smoothie or dal). These support the second half of your cycle.";
  return {
    mode: "phased",
    phase,
    dayInCycle,
    cycleLength,
    lastPeriodStart: lmpStr,
    needsDate: false,
    today: {
      seeds,
      line: `${phase === "follicular" ? "Follicular half" : "Luteal half"} · day ${dayInCycle}`,
      note,
    },
    schedule,
  };
}


// ── main loader ──────────────────────────────────────────────────────────────

/** Find the highest-versioned published plan for a given client. */
/** Order two published plans for the same client so the CURRENT phase wins:
 *  newest publish event, then latest plan_period_start, then highest version.
 *  Guards against a superseded plan lingering in the published bucket — e.g. a
 *  Mutagen delete that didn't propagate to the Fly replica stranded cl-005 on
 *  an old plan whose recheck window was open, so the app showed "finish line"
 *  for a plan the coach had already replaced (2026-07-02). Picking by version
 *  alone kept the alphabetically-first file on a tie. */
function isNewerPublishedPlan(a: Dict, b: Dict): boolean {
  const pa = extractPublishedAt(a) || "";
  const pb = extractPublishedAt(b) || "";
  if (pa !== pb) return pa > pb;
  const sa = asYmd(a.plan_period_start) || "";
  const sb = asYmd(b.plan_period_start) || "";
  if (sa !== sb) return sa > sb;
  const va = typeof a.version === "number" ? a.version : 0;
  const vb = typeof b.version === "number" ? b.version : 0;
  return va > vb;
}

/**
 * Every EARLIER plan on this client's record — the supersede chain's ancestors.
 * They live in `superseded/` (and `revoked/`, for a phase that was pulled), so
 * the published-only scan above cannot see them. Small dirs, read once per app
 * request, and a failure to read simply yields no ancestors: tenure then
 * degrades to "this plan only", which is the pre-tenure behaviour.
 */
async function priorPlansForClient(clientId: string): Promise<Dict[]> {
  const out: Dict[] = [];
  for (const bucket of ["superseded", "revoked"]) {
    const dir = path.join(getPlansRoot(), bucket);
    let entries: string[];
    try {
      entries = await fs.readdir(dir);
    } catch {
      continue;
    }
    for (const { d } of await readYamlsMentioning(dir, entries, clientId)) {
      if (d.client_id === clientId) out.push(d);
    }
  }
  return out;
}

/**
 * The `.yaml`/`.yml` files among `entries` whose text mentions `needle`,
 * parsed, in `entries` order. Speed only: every file is read at once, and a
 * file that never mentions the id/token being looked for is not parsed at all —
 * it cannot hold `client_id: <id>` or `app_token: <token>` without containing
 * the string (ids and tokens are plain, unquoted-safe text). A plan YAML runs to
 * hundreds of KB, so parsing every one per app open was most of the token
 * lookup. Unreadable or non-mapping files are skipped, exactly as
 * readYamlIfExists does.
 */
async function readYamlsMentioning(
  dir: string,
  entries: string[],
  needle: string,
): Promise<{ name: string; d: Dict }[]> {
  const names = entries.filter((n) => n.endsWith(".yaml") || n.endsWith(".yml"));
  const raws = await Promise.all(names.map((n) => readIfExists(path.join(dir, n))));
  const out: { name: string; d: Dict }[] = [];
  for (let i = 0; i < names.length; i++) {
    const raw = raws[i];
    if (raw == null || !raw.includes(needle)) continue;
    try {
      const d = yaml.load(raw);
      if (d && typeof d === "object") out.push({ name: names[i], d: d as Dict });
    } catch {
      /* malformed — skipped, as readYamlIfExists would */
    }
  }
  return out;
}

async function latestPublishedPlanForClient(
  clientId: string,
): Promise<{ plan: Dict } | null> {
  const dir = path.join(getPlansRoot(), "published");
  let entries: string[];
  try {
    entries = await fs.readdir(dir);
  } catch {
    return null;
  }
  let best: Dict | null = null;
  for (const { d } of await readYamlsMentioning(dir, entries, clientId)) {
    if (d.client_id !== clientId) continue;
    if (!best || isNewerPublishedPlan(d, best)) best = d;
  }
  return best ? { plan: best } : null;
}

/**
 * Resolve a stable client-level app_token → { plan, clientId }.
 * Scans clients/<id>/ AND prospects/<id>/ for app_token === token.
 */
/**
 * Every person directory across both buckets, as [id, dirPath] pairs.
 *
 * Token lookups MUST span both: someone parked in `prospects/` (never signed
 * up, gone quiet) can still be holding a live app token — the coach's call is
 * that parked people keep app access and are excluded from crons instead. A
 * scan of `clients/` alone would silently 404 their app.
 */
async function allPersonDirs(): Promise<Array<[string, string]>> {
  const root = getPlansRoot();
  const out: Array<[string, string]> = [];
  for (const bucket of ["clients", "prospects"] as const) {
    const dir = path.join(root, bucket);
    let subdirs: string[];
    try {
      subdirs = await fs.readdir(dir);
    } catch {
      continue;
    }
    for (const id of subdirs) {
      if (id.startsWith(".")) continue;
      out.push([id, path.join(dir, id)]);
    }
  }
  return out;
}

async function resolveClientAppToken(
  token: string,
): Promise<{ plan: Dict; clientId: string } | null> {
  // Every client.yaml read at once (order kept); only a file that actually
  // contains the token is parsed — the rest cannot match (speed only).
  const people = await allPersonDirs();
  const raws = await Promise.all(
    people.map(([, personDir]) => readIfExists(path.join(personDir, "client.yaml"))),
  );
  for (let i = 0; i < people.length; i++) {
    const [id] = people[i];
    const raw = raws[i];
    if (raw == null || !raw.includes(token)) continue;
    let d: Dict | null = null;
    try {
      const parsed = yaml.load(raw);
      d = parsed && typeof parsed === "object" ? (parsed as Dict) : null;
    } catch {
      d = null;
    }
    if (!d || d.app_token !== token) continue;
    const found = await latestPublishedPlanForClient(id);
    if (!found) return null;
    return { plan: found.plan, clientId: id };
  }
  return null;
}

/** Extract the ISO timestamp of the most recent content change the client
 *  should be told about — the later of the publish event and any post-publish
 *  in-place edit (e.g. the coach's quick remedy toggle stamps
 *  `app_content_updated_at`). Drives the "Plan updated" banner. */
function extractPublishedAt(plan: Dict): string | null {
  const history = Array.isArray(plan.status_history) ? plan.status_history : [];
  let latest: string | null = null;
  for (const ev of history as Dict[]) {
    const state = asStr(ev.to ?? ev.state ?? "");
    if (state !== "published") continue;
    const at = asStr(ev.at ?? ev.timestamp ?? "");
    if (!at) continue;
    if (!latest || at > latest) latest = at;
  }
  // Post-publish in-place edits (remedy toggle) advance this past the publish.
  const contentAt = asStr(plan.app_content_updated_at);
  if (contentAt && (!latest || contentAt > latest)) latest = contentAt;
  // Fall back to plan updated_at
  if (!latest && typeof plan.updated_at === "string") latest = plan.updated_at;
  return latest;
}

async function loadPublishedPlan(slugOrToken: { token: string }): Promise<{ plan: Dict; file: string } | null> {
  const dir = path.join(getPlansRoot(), "published");
  let entries: string[];
  try {
    entries = await fs.readdir(dir);
  } catch {
    return null;
  }
  for (const { name, d } of await readYamlsMentioning(dir, entries, slugOrToken.token)) {
    if (d.letter_token === slugOrToken.token) return { plan: d, file: name };
  }
  return null;
}

const DOSHA_LABEL: Record<string, string> = { vata: "Vata", pitta: "Pitta", kapha: "Kapha" };

// Lab-test catalogue loader (self-contained — mirrors loadLabTestsCatalogueAction
// but stays inside this server-only module rather than importing the action).
let _labCatCache: CatalogueLabRange[] | null = null;
async function loadLabCatalogue(): Promise<CatalogueLabRange[]> {
  if (_labCatCache) return _labCatCache;
  const dir = path.join(getCataloguePath(), "lab_tests");
  let files: string[] = [];
  try {
    files = (await fs.readdir(dir)).filter((f) => f.endsWith(".yaml"));
  } catch {
    return [];
  }
  const numOrNull = (v: unknown): number | null =>
    typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(parseFloat(v)) ? parseFloat(v) : null;
  const out: CatalogueLabRange[] = [];
  for (const f of files) {
    try {
      const t = (yaml.load(await fs.readFile(path.join(dir, f), "utf8")) as Dict) ?? {};
      const keys = new Set<string>();
      const add = (s: unknown) => {
        if (typeof s === "string" && s.trim()) keys.add(s.trim().toLowerCase());
      };
      add(t.slug);
      add(t.display_name);
      add(t.full_name);
      for (const a of asArr(t.aliases)) add(a);
      out.push({
        slug: asStr(t.slug),
        display_name: asStr(t.display_name) || asStr(t.slug),
        full_name: asStr(t.full_name) || undefined,
        units: asStr(t.units) || undefined,
        conventional_low: numOrNull(t.conventional_low),
        conventional_high: numOrNull(t.conventional_high),
        fm_optimal_low: numOrNull(t.fm_optimal_low),
        fm_optimal_high: numOrNull(t.fm_optimal_high),
        interpretation_low: asStr(t.interpretation_low) || undefined,
        interpretation_high: asStr(t.interpretation_high) || undefined,
        client_visible: t.client_visible !== false,
        ranges_by_sex: parseRangesBySex(t.ranges_by_sex),
        match_keys: Array.from(keys).filter(Boolean),
      });
    } catch {
      /* skip a malformed lab_test file */
    }
  }
  _labCatCache = out;
  return out;
}

/** Scan clients/<id>/client.yaml for app_token === token, returning the client
 *  dict REGARDLESS of whether a plan exists. resolveClientAppToken() returns
 *  null for a plan-less client; this is the consult-tier (discovery) path's
 *  resolver. Mirrors resolveClientAppToken's scan exactly. */
async function resolveDiscoveryClientByToken(
  token: string,
): Promise<{ client: Dict; clientId: string } | null> {
  // Spans clients/ + prospects/ — this is the resolver parked people actually
  // hit, since by definition they have no published plan.
  for (const [id, personDir] of await allPersonDirs()) {
    const d = await readYamlIfExists(path.join(personDir, "client.yaml"));
    if (!d || d.app_token !== token) continue;
    return { client: d, clientId: id };
  }
  return null;
}

/** Today in the given timezone as YYYY-MM-DD (en-CA formats that way) — for
 *  the credit-window / endgame resolvers, which compare day strings. */
function tzTodayYmd(tz: string): string {
  return new Date().toLocaleDateString("en-CA", { timeZone: tz });
}

/** Coerce a YAML date field to YYYY-MM-DD. js-yaml auto-parses an unquoted
 *  `2026-06-25` into a JS Date (YAML 1.1 timestamp), so asStr() would drop it —
 *  handle both the Date and string forms. Returns "" when unusable. */
function asYmd(v: unknown): string {
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? "" : v.toISOString().slice(0, 10);
  if (typeof v === "string") {
    const m = v.match(/^\d{4}-\d{2}-\d{2}/);
    return m ? m[0] : "";
  }
  return "";
}

/** Parse the coach-authored `discovery_summary` block off client.yaml into the
 *  Starting Map view-model. Every section is optional; empties render as
 *  graceful placeholders in the Summary screen. */
async function parseDiscoverySummary(client: Dict, firstName: string): Promise<DiscoverySummary> {
  const raw = (client.discovery_summary as Dict) ?? {};
  const points = (v: unknown): { title: string; note: string }[] =>
    asArr(v)
      .map((it) => {
        const o = (it ?? {}) as Dict;
        return { title: asStr(o.title).trim(), note: asStr(o.note).trim() };
      })
      .filter((p) => p.title || p.note);
  // Cap at 2 defensively, even if a hand-edited YAML has more — the read side
  // enforces the same limit the authoring UI does.
  const rawSupplements = asArr(raw.included_supplements)
    .map((it) => {
      const o = (it ?? {}) as Dict;
      return {
        supplementSlug: asStr(o.supplement_slug).trim(),
        name: asStr(o.name).trim(),
        dose: asStr(o.dose).trim(),
        timing: asStr(o.timing).trim(),
        why: asStr(o.why).trim(),
      };
    })
    .filter((s) => s.name)
    .slice(0, 2);
  // Same coach-curated supplement_links.yaml resolver + retailer priority
  // (vitaone > fmnutrition > amazon > iherb) the full package's supplement
  // schedule uses (see the ~line 2799 usage above). At most 2 lookups here.
  // Country-aware, exactly like the plan path: an international client (country
  // set and not India) resolves against the iHerb pool only — never an
  // India-only storefront like VitaOne.
  const international = isInternationalClient(client.country);
  const includedSupplements = await Promise.all(
    rawSupplements.map(async (s) => {
      try {
        const { resolveSupplementLink } = await import("@/lib/server-actions/supplement-links");
        const link = await resolveSupplementLink(s.name, s.supplementSlug || undefined, {
          international,
        });
        if (link.source !== "search") {
          return { ...s, buyUrl: link.url, buySource: link.source };
        }
        if (international) {
          // The international search fallback is a targeted iHerb keyword search
          // on the ingredient (referral attached) — fail-safe, unlike the
          // generic VitaOne shop link, so keep it.
          return { ...s, buyUrl: link.url, buySource: link.source };
        }
      } catch {
        /* no link — card renders without one */
      }
      return s;
    }),
  );
  return {
    headline: asStr(raw.headline).trim() || `Here's your starting map, ${firstName}`,
    hypotheses: points(raw.hypotheses),
    foundationalChanges: points(raw.foundational_changes),
    journeyPreview: asStrArr(raw.journey_preview),
    includedSupplements,
  };
}

/**
 * Build the consult-tier ("discovery") app payload — a client with an app_token
 * but NO published plan. Read-only: Lab Vault (discovery mode) + the Starting Map
 * summary; every plan-derived field is empty, and the app shell locks
 * Plan/Progress. Returns null when the client is actually package-tier (signed
 * up) so the caller falls through to the same null it would have returned.
 */
async function buildDiscoveryAppData(
  client: Dict,
  clientId: string,
  token: string,
  tz: string,
): Promise<ClientAppData | null> {
  // Serves BOTH pre-plan tiers off one builder:
  //   "discovery" — paid the consult, deciding. Gets the upgrade CTA + credit window.
  //   "enrolled"  — signed up, plan not written yet (the enrol→build gap). Same
  //                 onboarding + Lab Vault surface, commercial framing removed.
  // Anything else (package / guided) has a plan and belongs on the main path.
  // A founding member's gift recipient: the credit runs 7 days from their
  // SECOND Foundation call, not 15 from discovery_call_date (founding.ts).
  const creditWin = creditWindowFor(client, DISCOVERY_CREDIT_WINDOW_DAYS);
  const tierRes = resolveAppTier(
    {
      engagementStatus: asStr(client.engagement_status) || null,
      hasPublishedPlan: false,
      discoveryCallDate: creditWin.anchor,
      creditWindowDays: creditWin.days,
    },
    tzTodayYmd(tz),
  );
  if (tierRes.tier !== "discovery" && tierRes.tier !== "enrolled") return null;
  const isEnrolled = tierRes.tier === "enrolled";

  const displayName = asStr(client.display_name) || clientId;
  const firstName = displayName.split(/\s+/)[0] || displayName;
  const initials =
    displayName
      .split(/\s+/)
      .map((w) => w[0]?.toUpperCase() ?? "")
      .join("")
      .slice(0, 2) || "·";
  const sex: "M" | "F" | "" = asStr(client.sex).toUpperCase().startsWith("M")
    ? "M"
    : asStr(client.sex).toUpperCase().startsWith("F")
      ? "F"
      : "";

  // Lab Vault in DISCOVERY mode — pins out-of-optimal markers ("worth exploring
  // together"). No plan, so no plan-targeted markers.
  const labCatalogue = await loadLabCatalogue();
  const concernTerms = [
    ...concernConditions(client),
    ...asStrArr(client.goals),
    ...asStrArr(client.medical_history),
  ];
  // Normalise hand-authored snapshots: js-yaml turns an unquoted `date:
  // 2026-06-20` into a Date and `value: 34` into a number — coerce both to
  // strings so the Lab Vault (and its renderer) never sees a non-string.
  const snaps: LabSnapshot[] = (asArr(client.health_snapshots) as Dict[]).map((s) => ({
    date: asYmd(s.date) || asStr(s.date),
    source: asStr(s.source) || undefined,
    lab_values: (asArr(s.lab_values) as Dict[]).map((lv) => ({
      test_name: asStr(lv.test_name),
      value: typeof lv.value === "string" ? lv.value : String(lv.value ?? ""),
      unit: asStr(lv.unit) || undefined,
    })),
  })) as unknown as LabSnapshot[];
  const labVault = buildLabVault(
    snaps,
    labCatalogue,
    (client.lab_reference_ranges as LabReferenceRanges | undefined) ?? {},
    { mode: "discovery", targetedMarkers: [], concernTerms, sex: asStr(client.sex) },
  );
  // Redact our_cost_inr — never expose the coach's wholesale cost to the client.
  const discoveryLabOrders = await projectClientLabOrders(clientId);

  // today (client tz) — only the chrome reads this; weekStrip is empty in discovery.
  const now = new Date();
  const fmt = (o: Intl.DateTimeFormatOptions) =>
    now.toLocaleDateString("en-GB", { ...o, timeZone: tz });
  const DOW = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  const dowName = fmt({ weekday: "long" });

  // Onboarding stage — recommendations + countdown gate on `post_call` (coach
  // rule 2026-06-25: no recommendations until the labs are in and the discovery
  // call is done). The app renders an onboarding flow for every pre-call stage.
  const intakeSubmitted = !!asStr(client.intake_submitted_at).trim();
  const hasRecommendedOrder = discoveryLabOrders.some((o) => o.status === "recommended");
  const hasActiveOrder = discoveryLabOrders.some(
    (o) => o.status === "requested" || o.status === "paid" || o.status === "booked" || o.status === "sample_collected",
  );
  // Labs on file from ANY route — including reports the client already had done
  // privately, filed as a health_snapshot at record-creation time. Deliberately
  // NOT filtered to coach-ordered results: resolveDiscoveryStage gates this on
  // intakeSubmitted, so pre-existing labs can't skip the intake ask.
  const hasResults =
    snaps.length > 0 || discoveryLabOrders.some((o) => o.status === "results_in");
  const callDone = !!asYmd(client.discovery_call_date);
  const discoveryStage = resolveDiscoveryStage({
    intakeSubmitted,
    hasRecommendedOrder,
    hasActiveOrder,
    hasResults,
    callDone,
  });
  // One app link, intake inside: surface the intake form URL until it's
  // submitted. Token lives on client.yaml#intake_token (issued at share time).
  const intakeTok = asStr(client.intake_token).trim();
  const intakeUrl = !intakeSubmitted && intakeTok ? `/intake/${intakeTok}` : null;

  return {
    clientId,
    planSlug: "",
    token,
    timezone: tz,
    tier: tierRes.tier,
    // null for the enrolled tier — resolveAppTier withholds it, so the upgrade
    // CTA never renders to someone who has already bought the programme.
    discoveryCredit: tierRes.credit,
    discoverySummary: await parseDiscoverySummary(client, firstName),
    giftedFoundation: !!giftedSessionOf(client),
    discoveryStage,
    intakeUrl,
    mode: "ACTIVE",
    endgame: null,
    labOrders: discoveryLabOrders,
    client: {
      firstName,
      program: isEnrolled ? "Your programme" : "Discovery consult",
      week: 0,
      totalWeeks: 0,
      // No plan yet, so no tenure — a consult-tier client is by definition at
      // the start. Mirrors week/totalWeeks being 0 here.
      tenureWeek: 0,
      tenureTotalWeeks: 0,
      phaseNumber: 1,
      continued: false,
      startDateLabel: "",
      notStarted: false,
      startsInDays: 0,
      dosha: [],
      doshaLabel: "",
      coachLine: "",
    },
    coach: {
      name: "Shivani",
      role: "Functional medicine coach",
      initials: "SH",
      whatsappNumber: "918976563971",
      whatsappPrefill: isEnrolled
        ? `Hi Shivani, a question while my plan is being put together —`
        : `Hi Shivani, a question after my discovery call —`,
      nextSession: null,
    },
    today: { dow: dowName, dateLabel: fmt({ day: "numeric", month: "long" }), idx: Math.max(0, DOW.indexOf(dowName)) },
    weekStrip: [],
    meals: [],
    weekMenus: [],
    menuDays: [],
    menuCalendar: [],
    menuIsSample: false,
    recipePack: [],
    grocery: null,
    swapGroups: [],
    msqEntries: [],
    checkinPrefill: { supplements: {}, practices: {} },
    travel: null,
    mealExtra: {},
    supplements: [],
    upcomingSupplements: [],
    allSupplements: [],
    slotOrder: ["Morning", "With meals", "Bedtime"],
    practices: [],
    guidelines: [],
    practicesComingLater: 0,
    seedCycling: null,
    periodCare: null,
    cyclePhase: null,
    breathwork: null,
    somatic: [],
    // Discovery clients have no prescribed plan, so no session.
    exerciseSessions: [],
    eft: null,
    sleep: null,
    mindBody: null,
    mindBodyReads: [],
    mindBodyWithheld: 0,
    principles: [],
    labs: [],
    labVault,
    journey: [],
    faq: [],
    symptomScore: null,
    watchList: [],
    labCheckpoints: { note: "", list: [] },
    movementGoalMins: 180,
    remedies: [],
    remedyLib: [],
    remedyShelf: [],
    tissueSalts: null,
    coachPicks: [],
    planRef: {
      pattern: "",
      authoredBy: "Shivani",
      forNote: "",
      phase: { currentIdx: 0, list: [] },
      plate: [],
      accents: [],
      oils: { use: [], avoid: [], note: "" },
      foods: { eat: [], sometimes: [], avoid: [] },
      avoidWhy: "",
      cooking: [],
      focus: { why: "", conditions: [] },
      ayurveda: null,
      flags: [],
    },
    mealsNote: "",
    lessons: [],
    resources: [],
    aiSuggested: [],
    account: {
      name: displayName,
      contact: asStr(client.mobile_number) || asStr(client.email),
      plan: "Discovery consult",
      member: "",
      avatar: initials,
      photoUrl: null,
      collectionAddress: resolveCollectionAddress(client).address,
      collectionPincode: resolveCollectionAddress(client).pincode,
    },
    body: {
      heightCm: null,
      ageYears: null,
      sex,
      latest: { weightKg: null, waistCm: null, hipCm: null, bpSystolic: null, bpDiastolic: null, measuredOn: null },
      history: [],
    },
    reminders: [],
    weightLoss: null,
    planUpdatedAt: null,
    clientUpdateNote: null,
  };
}

export async function loadClientAppData(
  token: string,
  opts?: {
    deviceTz?: string | null;
    /** Attach recipes to EVERY day of every menu week, not just the next seven.
     *  Only the print page asks: it prints a whole week on request. */
    allRecipes?: boolean;
    /** YYYY-MM-DD to render as "today" — checking scripts only (what did the
     *  app show on 28 Dec?). Never set by a page. */
    asOf?: string;
  },
): Promise<ClientAppData | null> {
  if (!token || token.length < 16) return null;

  // 1. Try stable client-level app_token (survives plan superseding)
  let plan: Dict;
  let clientId: string;
  const clientMatch = await resolveClientAppToken(token);
  if (clientMatch) {
    plan = clientMatch.plan;
    clientId = clientMatch.clientId;
  } else {
    // 2. Fall back to per-plan letter_token (backward compat for old shared links)
    const found = await loadPublishedPlan({ token });
    if (!found) {
      // 3. Consult tier: an app_token with NO published plan → the read-only
      //    "discovery" app. Additive — only reached where we'd have returned
      //    null, so every package client is byte-for-byte unaffected.
      const disc = await resolveDiscoveryClientByToken(token);
      if (disc) {
        const discoveryData = await buildDiscoveryAppData(
          disc.client,
          disc.clientId,
          token,
          resolveAppTz(disc.client, opts?.deviceTz),
        );
        if (discoveryData) return discoveryData;
      }
      // 4. Guided tier: a self-serve subscriber running a standard protocol
      //    (guided-tier.ts). Additive exactly like the discovery branch —
      //    only reached where we'd have returned null.
      const sub = await resolveGuidedSubscriberByToken(token);
      // A course place closes after its year (guided-tier.ts::courseAccessEnded);
      // the page then shows the year-ended screen.
      if (sub && sub.status === "active" && !courseAccessEnded(sub)) {
        // 4a. A course-only buyer (Calm Gut): no protocol, the course is the app.
        const courseOnly = sub.product === "course" ? getCourse(sub.courses[0] ?? "") : null;
        if (courseOnly) {
          return buildCourseAppData(sub, courseOnly, validTz(opts?.deviceTz) ?? sub.timezone);
        }
        const guidedData = await buildGuidedAppData(sub, validTz(opts?.deviceTz) ?? sub.timezone);
        if (guidedData) return guidedData;
      }
      return null;
    }
    plan = found.plan;
    clientId = asStr(plan.client_id);
  }

  const planSlug = asStr(plan.slug);
  if (!clientId || !planSlug) return null;

  const clientDir = path.join(getPlansRoot(), "clients", clientId);
  const client = (await readYamlIfExists(path.join(clientDir, "client.yaml"))) ?? {};
  const appTz = resolveAppTz(client, opts?.deviceTz);

  // Non-India client → every buy link must ship to their country. Restricts
  // supplement/remedy link resolution to international retailers (iHerb) and
  // swaps the India search fallbacks for iHerb keyword searches. Empty
  // country = India default (US_CLIENT_AFFILIATE_SYSTEM.md).
  const international = isInternationalClient(client.country);

  // Travel/illness pause inputs (coach 2026-07-05). week_overrides lives under
  // weight_loss (the panel is generic — non-weight-loss clients still get travel
  // rows there). Genuine travel/illness freezes the week counter + extends the
  // recheck; weight-loss clients also get the post-travel weigh-in buffer.
  const wlForTravel = client.weight_loss as
    | { enabled?: boolean; week_overrides?: TravelOverrideLike[] }
    | undefined;
  const travelOverrides = wlForTravel?.week_overrides ?? undefined;
  const weightLossEnabled = wlForTravel?.enabled === true;

  // ---- letters: the issued letters ARE the content contract ---------------
  // Base letter = `<slug>.md` (consolidated) or `<slug>-meal_plan.md`.
  // Meals come from the PHASE letter covering the current week when one has
  // been issued (`<slug>-meal_plan-wkA-B.md`) — exactly what the client was
  // sent for this fortnight. Recipes merge the base letter's appendix with
  // every `-recipes.md` sidecar (the post-reformat home of recipe packs).
  const mealPlansDir = path.join(clientDir, "meal-plans");
  let allLetterFiles: string[] = [];
  try {
    allLetterFiles = await fs.readdir(mealPlansDir);
  } catch {
    /* no letters dir */
  }
  // LETTERS RETIRED (2026-07-04): the plan YAML + the recipe library ARE the
  // content contract. The only file still read from meal-plans/ is the
  // `-recipes.md` sidecar — the ACTIVE weekly recipe pipeline's output
  // (generate-week-recipes.py via recipes.ts), coach-managed plan content,
  // not a client letter. Everything the worded letters used to personalise
  // (supplement why/dose/buy, menus, phases, food tiers, coach note) now
  // renders from the plan's own fields — the same fallback path every
  // never-sent client already exercised.
  const recipeFiles = new Set<string>();
  for (const n of allLetterFiles) {
    if (n.endsWith("-recipes.md") && n.startsWith(planSlug)) recipeFiles.add(n);
  }
  let recipesMd = "";
  for (const n of recipeFiles) {
    recipesMd += "\n\n" + ((await readIfExists(path.join(mealPlansDir, n))) ?? "");
  }

  // Filtered to this client's diet + avoid list below (`recipes`), once those
  // gates are defined — nothing downstream may read the unfiltered pack.
  const recipesAll = parseRecipes(recipesMd);
  // Structured library = plan-side recipe source (no recipes letter needed).
  // Letter recipes stay the personalised first choice; the library fills
  // gaps via a STRICT name match (the letter pack was authored for these
  // exact dishes so loose matching is safe there — the library is 124
  // unrelated recipes, so a loose match would attach wrong methods).
  const libraryRecipesAll = await loadLibraryRecipes();
  // ── DIET + AVOID-LIST SAFETY ──────────────────────────────────────────────
  // One gate (buildClientRecipeGate, module scope) decides whether this client
  // may see a recipe at all: diet level, the Jain allium/root screen, and the
  // avoid list. Applied to the WHOLE library BEFORE any matching, recipe pack,
  // or calorie pricing — and to the same library the recipe GENERATOR consults,
  // so it can never skip writing a dish this client's gate will then remove.
  const clientRecipeGate = buildClientRecipeGate(client);
  // Gate → adapt → re-gate. A recipe whose only problem is a tempering onion is
  // now shown WITHOUT the onion rather than withheld (recipe-adapt.ts).
  const adaptForClient = buildClientRecipeAdapter(client, await loadNutrientTable());
  const libraryRecipes = libraryRecipesAll.flatMap((l) => {
    const shown = adaptForClient(l.recipe);
    return shown ? [{ ...l, recipe: shown }] : [];
  });
  // The client's own AI recipe pack is re-gated at READ time, not just when it
  // was written: a pack authored before the coach edited foods_to_avoid /
  // dietary_preference would otherwise keep serving the old rules for ever,
  // and the pack is exactly where a dish lands when the library drops out.
  const recipes = recipesAll.map(adaptForClient).filter((r): r is LetterRecipe => r !== null);
  // recipe-name → kcal/serving, unscaled: only the FALLBACK for a component
  // the grams engine can't place (mealKcal below drives meal calories).
  const recipeKcalLookup = buildRecipeKcalLookup(
    libraryRecipes.map((l) => ({ title: l.recipe.title, kcalPerServing: l.recipe.kcalPerServing })),
  );
  // Grams on each meal (meal-macros.ts). Built for every client: meal
  // CALORIES are matched and scaled the same way (mealKcal). The grams
  // themselves are shown only while the coach has not switched nutrients off.
  const portionTable = await loadNutrientTable();
  const gramsLookup = buildMacroLookup(
    libraryRecipes.map((l) => ({
      title: l.recipe.title,
      aliases: l.recipe.aliases,
      macros: l.recipe.macros,
      kcal: l.recipe.kcalPerServing,
      portion: recipePortion(
        l.recipe.title,
        l.recipe.nutrientLines,
        l.recipe.nutrientServings,
        (k) => (portionTable?.entries[k] as { category?: string; basis?: string } | undefined) ?? null,
        l.recipe.servingPortion,
      ),
    })),
  );
  const plainAll = buildPlainFoodLookup(portionTable?.entries as Parameters<typeof buildPlainFoodLookup>[0]);
  const macroLookup = nutrientsShown(client, diaryGentle(client)) ? gramsLookup : null;
  const plainLookup = macroLookup ? plainAll : undefined;
  const dishKcal = (dish: string): number | undefined => {
    const k = mealKcal(splitDishComponents(dish), gramsLookup, plainAll, (raw) =>
      estimateComponentKcal(raw, recipeKcalLookup),
    );
    // Whole numbers only. A per-serving figure can now carry a decimal (an
    // adapted recipe's calories are re-derived, not read off the YAML), and a
    // client should never be shown "691.4000000000001 kcal" — nor a swap
    // difference of "-41.30000000000001".
    return k > 0 ? Math.round(k) : undefined;
  };
  const pinnedSlugs = new Set(
    (asArr((plan.nutrition as Dict | undefined)?.recipes) as unknown[]).map((s) => String(s)),
  );
  /** Does this library recipe answer to a slug the coach pinned? Alias-aware:
   *  when a near-duplicate recipe is absorbed (`moong-chilla` → an alias of
   *  `moong-dal-chilla`), the pins written against the retired slug must keep
   *  working — the coach pinned a DISH, not a filename. Without this, merging
   *  a duplicate silently drops the recipe from that client's pack. */
  const isPinned = (l: { slug: string; recipe: LetterRecipe }): boolean =>
    pinnedSlugs.has(l.slug) ||
    (l.recipe.aliases ?? []).some((a) => pinnedSlugs.has(slugify(a)));
  // Dish → library-recipe resolver (exact-identity first, fuzzy fallback).
  // Built from the diet-filtered library so a client never resolves a dish to
  // an out-of-diet recipe. Shared with the dashboard menu-image coverage scan
  // via buildLibraryRecipeResolver — one source of truth, no drift.
  const libraryRecipeFor = buildLibraryRecipeResolver(libraryRecipes);
  // Dish → home-remedy resolver, the last-resort method source. Runs through
  // the SAME diet + avoid-list gates as the recipe library: a remedy names its
  // foods in prose, so the probe hands that prose in as the ingredient list —
  // otherwise a dairy-avoider could be served a buttermilk remedy whose title
  // never says milk.
  const remedyRecipeFor = buildHomeRemedyResolver(
    (await loadRemedyFallbackLibrary()).filter((r) => {
      const probe: LetterRecipe = {
        ...homeRemedyAsRecipe(r),
        ingredients: [...r.prepSteps, r.dose],
      };
      return clientRecipeGate(probe);
    }),
  );
  // Letter-derived personalisation layers are gone; the payload keeps their
  // (empty) shapes so no app screen changes contract.
  const watchList: { name: string; note: string }[] = [];

  // ---- dates / week math (12-week clock anchored on meal_plan_started_on) --
  // Single source of truth (plan-timing.ts) so the client's week counter and
  // the coach's retest dates can't drift: meal_plan_started_on when confirmed,
  // else plan_period_start + the 3-day adoption lag (same floor the dashboard
  // recheck uses). The notStarted/hold gate below is independent and still
  // keys on meal_plan_started_on directly.
  const startStr = effectiveMealPlanStart({
    meal_plan_started_on: plan.meal_plan_started_on as string | Date | null | undefined,
    plan_period_start: plan.plan_period_start as string | Date | undefined,
  });
  const startDate = startStr ? new Date(`${startStr}T00:00:00Z`) : null;
  const now = tzNow(appTz);
  const todayUTC = opts?.asOf && /^\d{4}-\d{2}-\d{2}$/.test(opts.asOf)
    ? new Date(`${opts.asOf}T00:00:00Z`)
    : new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
  // "Effective today" for plan CONTENT (which day's menu, week number, the
  // header date + week strip). Before the start date we clamp FORWARD to the
  // start date, so the app renders the Day-1 view frozen — exactly as it will
  // look on the start morning — and then advances with the real date once the
  // plan begins. The notStarted / startsInDays flags further below still use
  // the REAL todayUTC so the "starts on" banner is accurate.
  const refUTC =
    startDate && todayUTC.getTime() < startDate.getTime() ? startDate : todayUTC;
  // Journey length — read from the plan (12-week default, but some plans run
  // 16). Drives the week counter, progress arc, lab checkpoints, the coach
  // line, and the "X-week reset" labels. Day 1 is immutable once set.
  const pw = Number(plan.plan_period_weeks);
  const totalWeeks = Number.isFinite(pw) && pw >= 1 && pw <= 52 ? Math.round(pw) : 12;

  // Tenure — weeks with the coach across EVERY phase, plus the week within the
  // current one. `weekOfPhase` used to be computed inline here and again in
  // client-journey.ts; all three now come from programme-tenure.ts, so the app
  // and the coach's strip cannot drift the way the recheck date once did.
  // (Travel/illness pauses freeze the counter — she resumes at the same week on
  // return — which the helper handles the same way it extends the recheck.)
  const tenurePlans = [plan as unknown as TenurePlanLike, ...(await priorPlansForClient(clientId))];
  const tenure = buildTenure(
    plan as unknown as TenurePlanLike,
    tenurePlans,
    refUTC.toISOString().slice(0, 10),
    { overrides: travelOverrides, weightLossEnabled },
  );
  const week = startDate ? tenure.weekOfPhase : 1;

  // week strip: Sunday-start calendar week around today
  const dows = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const todayDow = refUTC.getUTCDay();
  const weekStrip = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(refUTC.getTime() + (i - todayDow) * 86_400_000);
    return { dow: dows[d.getUTCDay()], num: d.getUTCDate(), today: i === todayDow };
  });

  // ---- meals for today ------------------------------------------------------
  // Source: the phase letter covering the current week (what the client was
  // actually sent for this fortnight), falling back to the base letter.
  // ---- coach app-overrides (read once; used for remedies further down).
  // Written by the "What the client sees" panel. The legacy meal_overrides
  // patch layer died with letter-parsed menus — plan.app_menu carries every
  // coach edit directly now. -------------------------------------------------
  let appOverrides: {
    hidden_remedies?: string[];
    approved_suggestions?: string[];
  } = {};
  try {
    const ovRaw = await readIfExists(path.join(clientDir, "app-overrides.yaml"));
    if (ovRaw) appOverrides = (yaml.load(ovRaw) as typeof appOverrides) ?? {};
  } catch {
    /* none yet */
  }

  // ════ plan.app_menu is THE (only) menu source ════ Letters retired; a
  // plan without app_menu renders the principle-based framework instead.
  const planMenuRaw = plan.app_menu as Dict | undefined;
  const weekTables: WeekTable[] =
    planMenuRaw && Array.isArray(planMenuRaw.weeks) && (planMenuRaw.weeks as Dict[]).length
      ? appMenuToWeekTables(planMenuRaw)
      : [];

  const sampleWeekNote = "";

  // Pick today's column (menu-dates.ts — the one rule every surface uses):
  // REAL DATE match first (format-B tables carry dates per day), else the
  // weekday column of the client's plan week, else the nearest loaded week
  // before it (client frozen past her last approval, or a successor plan
  // still carrying its predecessor's weeks).
  const planWeekOn = (ymd: string): number =>
    startDate
      ? buildTenure(
          plan as unknown as TenurePlanLike,
          tenurePlans,
          ymd,
          { overrides: travelOverrides, weightLossEnabled },
        ).weekOfPhase
      : 1;
  const todayCell = pickMenuCell(weekTables, refUTC, week);
  const table: WeekTable | undefined = todayCell ? weekTables[todayCell.index] : undefined;
  const colIdx = todayCell ? todayCell.di : (todayDow + 6) % 7; // table columns are Mon..Sun
  // Today and the next 13 dates, each with the cell it shows. The day row,
  // the "next 7 days" print and the recipes attached below all walk THIS list,
  // never the stored Mon..Sun weeks: a Friday start's plan week runs Fri..Thu.
  const menuDays: MenuDay[] = menuDaysFrom(weekTables, refUTC, planWeekOn, 14);
  // Every date of the plan (start date .. end of the last menu week), plus any
  // of the next fourteen days past it: the whole-week menu screen, the kitchen
  // sheet and "print week N" lay the menu out by these dates, so the same date
  // shows the same meals there as on Today and the day row.
  const menuCalendar: MenuDay[] = startDate ? buildMenuCalendar(weekTables, startDate, planWeekOn) : [];
  if (menuCalendar.length) {
    const last = menuCalendar[menuCalendar.length - 1].ymd;
    for (const md of menuDays) if (md.ymd > last) menuCalendar.push(md);
  }
  // The client's own swaps (menu-swaps.ts): a day's meal they swapped for
  // another meal on their plan reads as the swapped-in meal everywhere that
  // day is shown — Today, the day row, its "You need", the shopping list and
  // print. The published plan is untouched.
  const menuSwaps = loadMenuSwaps(clientId, planSlug);
  const swappedDish = (week: number, di: number, slot: string): string | undefined =>
    menuSwaps.get(swapKey(week, DOWS[di] ?? "", slot.replace(/\s*\([^)]*\)\s*$/, "").trim()));
  const SLOT_GLYPH: Record<string, string> = {
    "on waking": "sun",
    breakfast: "sun",
    "mid-morning": "leaf",
    lunch: "bowl",
    snack: "leaf",
    "evening snack": "leaf",
    dinner: "moon",
  };
  const mealTiming = asStr((plan.nutrition as Dict | undefined)?.meal_timing);
  const slotTime = (slot: string): string => {
    const s = slot.toLowerCase();
    // The plan's own clock time wins (meal-time-hint.ts, cl-911 8 Dec 2026).
    const own = planMealTime(mealTiming, s.includes("breakfast") ? "breakfast" : s.includes("lunch") ? "lunch" : "dinner");
    if (own && (s.includes("breakfast") || s.includes("lunch") || s.includes("dinner"))) return own;
    if (s.includes("breakfast")) return "Within an hour of waking";
    if (s.includes("mid")) return "After breakfast — never on an empty stomach";
    if (s.includes("lunch")) return "Midday — protein + fibre on the plate";
    if (s.includes("evening") || s.includes("snack")) return "Late afternoon, if genuinely hungry";
    if (s.includes("dinner")) return "Finish by 7–8 pm";
    return "";
  };
  const slotNote = (slot: string): string | undefined => {
    const s = slot.toLowerCase();
    if (s.includes("breakfast") && /breakfast within/i.test(mealTiming))
      return "Eat breakfast within an hour of waking — it anchors your blood sugar and cortisol rhythm for the whole day.";
    if (s.includes("dinner") && /bedtime|overnight fast|dinner by/i.test(mealTiming))
      return "Keep dinner light and early — aim to finish by 7–8 pm so your body gets its 12-hour overnight rest.";
    return undefined;
  };
  const meals: AppMeal[] = [];
  const mealExtra: Record<string, AppMealExtra> = {};
  const SLOT_GRAD: Record<string, string> = {
    breakfast: "linear-gradient(140deg,#edcf93 0%,#d8a257 60%,#bf872f 100%)",
    "mid-morning": "linear-gradient(140deg,#e3cf9a 0%,#c3b06f 60%,#9a8a4f 100%)",
    lunch: "linear-gradient(140deg,#cdbf86 0%,#9aa05c 55%,#6f8350 100%)",
    "evening snack": "linear-gradient(140deg,#e8dcc0 0%,#cdbf86 60%,#a89a63 100%)",
    dinner: "linear-gradient(140deg,#c9a98a 0%,#9a7e63 55%,#6f5a44 100%)",
  };
  // Library → the client's own recipe pack → the home-remedy catalogue.
  // The order (and why each branch judges only the dish's primary component)
  // is documented on buildDishRecipeResolver.
  const recipeFor = buildDishRecipeResolver({
    fromLibrary: libraryRecipeFor,
    packRecipes: recipes,
    fromRemedy: remedyRecipeFor,
  });
  /** A dish's recipe in the shape the day row and the swap list carry. */
  const slotRecipeFor = (dish: string): SlotRecipe | undefined => {
    const rec = recipeFor(dish);
    if (!rec || (rec.method.length === 0 && rec.ingredients.length === 0)) return undefined;
    return {
      title: rec.title || dish,
      imageUrl: rec.imageUrl ?? libraryRecipeFor(dish)?.imageUrl,
      mins: rec.time,
      serves: rec.serves,
      yourPortion: yourPortionLine(dish, rec.title || dish),
      ingredients: rec.ingredients ?? [],
      method: rec.method ?? [],
      omits: rec.omits,
      omitsInSteps: rec.omitsInSteps,
      more: componentRecipesFor(dish, rec, recipeFor),
    };
  };
  if (table) {
    for (const row of table.rows) {
      const slotL = row.slot.toLowerCase();
      if (slotL.includes("bedtime")) continue; // bedtime drinks are remedies, folded in separately
      const planCell = row.cells[colIdx] ?? row.cells[0] ?? "";
      if (!planCell) continue;
      const cell = swappedDish(table.week, colIdx, row.slot) ?? planCell;
      const pills = splitDishPills(cell);
      // strip header qualifiers like "Breakfast (≥25 g protein)" for the label
      const slotName = row.slot.replace(/\s*\([^)]*\)\s*$/, "").trim();
      const slotKey = slotName.toLowerCase();
      // Match against the WHOLE cell, not pills[0] — buildLibraryRecipeResolver
      // already splits internally on " + "/"→"/"⇒"/":" and scans every
      // resulting piece, so it finds the real dish even when a drafter lists a
      // tempering ingredient first (e.g. "Garlic (…) + ginger (…) + … — then:
      // Pointed gourd sabzi (…) + Rajma (…) + …" — pills[0] alone is just
      // "Garlic (…)", which never matches any recipe title).
      const rec = recipeFor(cell);
      meals.push({
        slot: slotName,
        timeHint: slotKey.includes("waking") ? "First thing, before tea" : slotTime(slotL),
        glyph:
          SLOT_GLYPH[slotKey] ??
          (slotKey.includes("waking") || slotKey.includes("breakfast")
            ? "sun"
            : slotKey.includes("dinner")
              ? "moon"
              : slotKey.includes("snack") || slotKey.includes("mid")
                ? "leaf"
                : "bowl"),
        pills,
        components: splitDishComponents(cell),
        note: slotNote(slotL),
        kcal: dishKcal(cell),
        ...(macroLookup ? { macros: mealMacros(splitDishComponents(cell), macroLookup, plainLookup) } : {}),
        ayurveda: pills.some((p) => AYURVEDIC_DISH_RE.test(p)),
        dishTitle: rec?.title || pills[0],
      });
      // coach-approved swaps = the other dishes this plan serves in the SAME
      // slot. Collect them ALL, then rank — taking the first three in table
      // order meant the headline alternative to a 350 kcal lunch could be a
      // 700 kcal one, which for a client eating to a target spends the day's
      // deficit with nothing on screen saying so.
      const candidates: { name: string; note: string; kcal?: number }[] = [];
      const seen = new Set<string>([cell]);
      for (const wt of weekTables) {
        const r2 = wt.rows.find((r) => r.slot.toLowerCase() === slotL);
        if (!r2) continue;
        for (const c of r2.cells) {
          if (!c || seen.has(c)) continue;
          seen.add(c);
          candidates.push({ name: c, note: `On your plan — week ${wt.week} rotation`, kcal: dishKcal(c) });
        }
      }
      const swaps: AppSwap[] = rankSwaps(candidates, dishKcal(cell), weightLossEnabled).map((sw) => {
        const recipe = slotRecipeFor(sw.name);
        return recipe ? { ...sw, recipe } : sw;
      });
      mealExtra[slotName] = {
        grad: SLOT_GRAD[slotL] ?? "linear-gradient(140deg,#e3cf9a,#9a8a4f)",
        // Letter recipes (personalised) win the method match but carry no
        // photo — fall back to the library recipe's image so the thumbnail
        // shows a picture instead of the gradient (mirrors the recipe-card
        // fix below; fixes "all the food pictures disappeared" 2026-06-15).
        imageUrl: rec?.imageUrl ?? libraryRecipeFor(cell)?.imageUrl ?? snackCategoryImage(cell),
        mins: rec?.time,
        serves: rec?.serves,
        yourPortion: rec ? yourPortionLine(cell, rec.title || cell) : undefined,
        ingredients: rec?.ingredients ?? [],
        recipe: rec?.method ?? [],
        omits: rec?.omits,
        omitsInSteps: rec?.omitsInSteps,
        swaps,
        componentRecipes: componentRecipesFor(cell, rec, recipeFor),
      };
    }
  }

  // ---- full-week menus + grocery list ---------------------------------------
  // The week×slot×day matrix is already parsed (weekTables) — expose it so
  // the app can show the whole week for grocery shopping, not just today.
  const DOW_FULL = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const weekMenus: AppWeekMenu[] = weekTables.map((t) => ({
    week: t.week,
    current: t === table,
    days: DOW_FULL.map((dow, di) => ({
      dow,
      dateLabel: t.dayDates?.[di] ?? undefined,
      today: t === table && di === colIdx ? true : undefined,
      slots: t.rows
        .filter((r) => !r.slot.toLowerCase().includes("bedtime"))
        .map((r) => {
          const planDish = r.cells[di] ?? "";
          const swapped = planDish ? swappedDish(t.week, di, r.slot) : undefined;
          const dish = swapped ?? planDish;
          return {
            slot: r.slot.replace(/\s*\([^)]*\)\s*$/, "").trim(),
            dish,
            ...(swapped ? { planDish } : {}),
            components: splitDishComponents(dish),
            ayurveda: AYURVEDIC_DISH_RE.test(dish) || undefined,
          };
        })
        .filter((s) => s.dish),
    })),
  }));

  // Recipes for the day row: today and the next thirteen dates (menuDays),
  // so a client can plan (and swap) next week's meals too. The print page
  // asks for every day of every week instead.
  {
    const attach = (wi: number, di: number) => {
      const day = weekMenus[wi]?.days[di];
      if (!day) return;
      for (const slot of day.slots) {
        if (slot.recipe) continue;
        const recipe = slotRecipeFor(slot.dish);
        if (recipe) slot.recipe = recipe;
      }
    };
    if (opts?.allRecipes) {
      weekMenus.forEach((w, wi) => w.days.forEach((_, di) => attach(wi, di)));
    } else {
      for (const md of menuDays) attach(weekMenus.findIndex((w) => w.week === md.week), md.di);
    }
    // A swapped-in meal always carries its recipe, whichever week it is in:
    // the shopping list lists what it needs.
    for (const w of weekMenus)
      for (const d of w.days)
        for (const slot of d.slots)
          if (slot.planDish && !slot.recipe) {
            const recipe = slotRecipeFor(slot.dish);
            if (recipe) slot.recipe = recipe;
          }
  }

  // Warm, food-first "nourishment" note per week — what the week's dishes are
  // collectively rich in, from their rich_in tags (Phase-2 nutrient engine).
  // Client-facing, so NO grams and NO lab data (labs stay coach-mediated); see
  // nourishment.ts. Resolves each dish component to its library recipe and
  // tallies the tags across the whole week.
  for (const wm of weekMenus) {
    const tagCounts: Record<string, number> = {};
    for (const day of wm.days) {
      for (const slot of day.slots) {
        for (const part of splitDishPills(slot.dish)) {
          const rec = recipeFor(part);
          for (const tag of rec?.richIn ?? []) tagCounts[tag] = (tagCounts[tag] ?? 0) + 1;
        }
      }
    }
    const note = weekNourishment(tagCounts);
    if (note.line) wm.nourishment = note.line;
  }

  // Hybrid/principle plans carry ONE illustrative week — present it as a
  // mix-and-match "Sample menu", not a prescriptive week-by-week schedule
  // (coach rule 2026-06-11). Source of truth is the STORED app_menu.is_sample
  // flag — NOT the week count. A real fortnight plan can legitimately carry a
  // single live week (e.g. the current week after a catch-up relabel), and
  // must NOT be mislabelled "Sample menu". Fall back to the 1-week heuristic
  // only when the flag was never set (legacy).
  const storedSample = (plan.app_menu as { is_sample?: boolean } | undefined)?.is_sample;
  const menuIsSample = storedSample ?? weekMenus.length === 1;

  // The full recipe pack, exposed for IN-APP rendering (letters are being
  // retired; the dish overlay and Plan → Resources both render from this).
  // Letter-parsed recipes all ship; library recipes ship when the coach
  // pinned them on the plan OR a dish on the live menu matches them — the
  // plan tab is the source of truth, no recipes letter required.
  const usedLibrary = new Set<LetterRecipe>();
  for (const l of libraryRecipes) if (isPinned(l)) usedLibrary.add(l.recipe);
  for (const w of weekMenus)
    for (const d of w.days)
      for (const s of d.slots)
        // per component, not the whole cell — matching the joined string lets
        // tokens from DIFFERENT components combine into a recipe nothing on
        // the menu actually is ("methi water + amla …" ⇏ "Amla Water").
        for (const c of splitDishComponents(s.dish)) {
          const r = recipeFor(c.title);
          if (r && !recipes.includes(r)) usedLibrary.add(r);
        }
  // One dish, one recipe: an AI recipe from an early week sitting beside the
  // library's curated twin of the same dish is collapsed onto the library
  // copy (recipe-pack-dedup.ts) — which is what the dish overlay shows anyway.
  const deduped = dedupeRecipePack(recipes, [...usedLibrary]);
  const packRecipes = [...deduped.pack, ...deduped.library];
  // Legacy letter-parsed recipes have no structured quantities / kcal. Borrow
  // them from a same-named library recipe so the cook-for-N scaler + calories
  // light up wherever the dish exists in the library.
  const normTitle = (s: string) => s.toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
  const libByTitle = new Map(libraryRecipes.map((l) => [normTitle(l.recipe.title), l.recipe]));
  const recipePack: AppRecipe[] = packRecipes.map((r) => {
    const lib = r.kcalPerServing ? undefined : libByTitle.get(normTitle(r.title));
    return {
      title: r.title,
      serves: r.serves ?? (lib?.servingsNum ? String(lib.servingsNum) : undefined),
      servingsNum: r.servingsNum ?? lib?.servingsNum,
      kcalPerServing: r.kcalPerServing ?? lib?.kcalPerServing,
      time: r.time ?? lib?.time,
      ingredients: r.ingredients,
      ingredientsStructured: r.ingredientsStructured ?? lib?.ingredientsStructured,
      method: r.method,
      tip: r.tip,
      imageUrl: r.imageUrl ?? lib?.imageUrl, // was dropped here → recipe cards never showed a photo
      imageCredit: r.imageCredit ?? lib?.imageCredit,
      omits: r.omits,
      omitsInSteps: r.omitsInSteps,
      ayurveda: AYURVEDIC_DISH_RE.test(r.title) || undefined,
      translations: r.translations ?? borrowedTranslations(r, lib),
    };
  });

  // Shopping list — written by scripts/generate-grocery-list.py; read-only here.
  // Whether the client SEES it is the stage's call (app-surfaces.ts), applied
  // where the data is handed to the app.
  let grocery: AppGrocery | null = null;
  const groceryRaw = await readIfExists(path.join(mealPlansDir, `${planSlug}-grocery.yaml`));
  if (groceryRaw) {
    try {
      const g = yaml.load(groceryRaw) as AppGrocery;
      if (g && Array.isArray(g.weeks) && g.weeks.length) {
        // One line per food: the generator sometimes lists a food twice in a
        // week ("Dahi" as a staple and again for recipes). grocery-merge.ts.
        grocery = { ...g, weeks: g.weeks.map((w) => ({ ...w, items: mergeGroceryLines(w.items ?? []) })) };
      }
    } catch {
      /* malformed file — app simply shows no list */
    }
  }

  // ---- ingredient swap groups (compliance-gated per client) -----------------
  // Curated equivalences from fm-database/data/swap_groups.yaml. A member is
  // dropped when its match words appear in the client's "leave out" tier or
  // when it's animal-derived and the client is vegan — so the app can never
  // offer a swap the plan forbids. Groups need ≥2 survivors to be useful.
  let swapGroups: SwapGroupT[] = [];
  try {
    const raw = await readIfExists(path.join(getCataloguePath(), "swap_groups.yaml"));
    if (raw) {
      const doc = yaml.load(raw) as {
        groups?: { id?: string; label?: string; note?: string; members?: Dict[] }[];
      };
      // The avoid tier, from every source the plan uses: nutrition.reduce
      // (plan YAML) + the client's own foods_to_avoid memory field.
      const avoidTexts = [
        ...asStrArr(((plan.nutrition as Dict) ?? {}).reduce),
        ...clientSafeFoods(asStr(client.foods_to_avoid).split(/[,\n]/)),
      ]
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
      const isVegan = /vegan/i.test(asStr(client.dietary_preference));
      for (const g of doc?.groups ?? []) {
        const members: SwapMemberT[] = [];
        for (const m of g.members ?? []) {
          const name = asStr(m.name);
          const match = asStrArr(m.match).map((t) => t.toLowerCase());
          if (!name || !match.length) continue;
          if (isVegan && m.vegan_excluded) continue;
          // gated out when ANY avoid-tier entry mentions this ingredient
          if (avoidTexts.some((a) => match.some((t) => swapTermMatches(a, t)))) continue;
          members.push({ name, match, note: asStr(m.note) || undefined });
        }
        if (members.length >= 2 && g.id && g.label)
          swapGroups.push({ id: g.id, label: g.label, note: asStr(g.note) || undefined, members });
      }
    }
  } catch {
    swapGroups = []; // malformed file — swaps simply don't appear
  }

  // ---- supplements ----------------------------------------------------------
  // Dose/timing/why: the PLAN YAML is canonical; buy links resolve from the
  // coach-curated supplement_links.yaml catalogue (retailer-priority).
  const supplements: AppSupplement[] = [];
  const upcomingSupplements: AppSupplement[] = [];
  // Every supplement in the protocol, tagged with its phase + status — drives
  // the Plan tab's "whole plan, by week" view. Today's routine reads the gated
  // `supplements` (status === 'current') only.
  const allSupplements: AppSupplement[] = [];
  const protocol = asArr(plan.supplement_protocol) as Dict[];
  for (let i = 0; i < protocol.length; i++) {
    const p = protocol[i];
    // Phase status against the client's current week. 'current' = on it now;
    // 'upcoming' = starts next week (heads-up to order ahead); 'later' = a
    // future phase; 'past' = course finished. Today's surfaces use 'current'
    // only; the Plan tab shows the whole arc grouped by start week.
    const startWeek = Number(p.start_week) || 1;
    const durWeeks = Number(p.duration_weeks) || 0;
    const status: "current" | "upcoming" | "later" | "past" =
      durWeeks > 0 && week >= startWeek + durWeeks
        ? "past"
        : week >= startWeek
          ? "current"
          : startWeek === week + 1
            ? "upcoming"
            : "later";
    const startsNextWeek = status === "upcoming";
    const slug = asStr(p.supplement_slug);
    // Prefer the coach-set display_name (e.g. "Vegetarian Omega-3"), then a
    // known override, then the humanised slug. Strip the brand prefix either
    // way so clients see the supplement, not the seller — "Vitaone Magnesium
    // Glycinate" → "Magnesium Glycinate", "vitaone-d3" → "D3". (Brand
    // attribution belongs on the buy-link badge.)
    const name = stripBrand(asStr(p.display_name) || SUPP_NAME_OVERRIDES[slug] || humanize(slug));
    const timing = asStr(p.timing);
    const dose = asStr(p.dose);
    let buyUrl: string | undefined;
    let suppImageUrl: string | undefined;
    let suppPack: PackSize | null = null;
    let suppStrength: string | undefined;
    let suppOptions: { label: string; url: string }[] | undefined;
    {
      // Coach-set per-plan buy-link override WINS — a specific product the coach
      // pinned on the plan entry (e.g. "Autoimmunity Care UTI Care") that may not
      // resolve to a supplement_links.yaml catalogue entry by slug/name. This
      // mirrors the letter generator's buy_link override; without it the app's
      // Reorder button hid whenever the pinned product wasn't in the catalogue.
      const overrideBuy = asStr((p as Dict).buy_link).trim();
      if (overrideBuy) buyUrl = overrideBuy;
      // Then the coach-curated supplement_links.yaml catalogue — fills the URL
      // only when there's no override, and always supplies the product image.
      // resolveSupplementLink applies the retailer priority VitaOne →
      // fmnutrition → amazon, so the client's Reorder button lands on the
      // preferred store. International clients resolve against the iHerb
      // pool only — never an India-only storefront.
      try {
        const { resolveSupplementLink } = await import("@/lib/server-actions/supplement-links");
        // Pass the catalogue slug so the product binds deterministically by
        // `covers`/slug — never by a coincidental name substring.
        const link = await resolveSupplementLink(name, slug, { international });
        if (link.source !== "search") {
          if (!buyUrl) buyUrl = link.url;
          // The label photo, like the pack size below, belongs to the product the
          // client actually buys: cl-022's FMN gluten enzyme showed VitaOne's
          // "with every meal daily" label beside the FMN link (11 Dec 2026).
          suppImageUrl = buyUrl === link.url ? link.image_url : undefined;
          // Pack size only when the client buys THIS product: a coach-pinned
          // buy_link to another product would count the wrong pack.
          if (buyUrl === link.url) {
            suppPack = parsePackSize(link.pack_size);
            suppStrength = link.unit_strength;
            if (link.options && link.options.length > 1) suppOptions = link.options;
          }
        } else if (!buyUrl && international) {
          // The international search fallback is a targeted iHerb keyword
          // search on the ingredient — fail-safe (right ingredient, referral
          // attached), unlike the generic VitaOne shop link, so keep it.
          buyUrl = link.url;
        }
      } catch {
        /* no catalogue link — the override (if any) still applies; else the button hides */
      }
      // She already has this one: no order button, whatever the catalogue matches.
      if ((p as Dict).no_buy_link === true) {
        buyUrl = undefined;
        suppOptions = undefined;
      }
    }
    // "…with gluten you can't avoid" is as-needed too: cl-022's gluten enzyme was
    // ticked every morning because only "as needed" counted (11 Dec 2026).
    const asNeeded = /as.?needed|at.?risk meals?|prn\b|immediately before at.?risk|as a precaution|precaution only|when(?:ever)? needed|as required|can[’']?t (?:be )?avoid/i.test(timing);
    const emptyStomach = !asNeeded && /empty stomach|before breakfast|first thing in the morning|on empty|upon waking/i.test(timing);
    const chronoRank = timingRank(timing, dose, emptyStomach, asNeeded);
    // Auto-tier: a supplement is "core" when the coach's rationale frames it as
    // a primary, driver-targeting therapeutic (not a continuation/top-up).
    const rawRationale = asStr(p.coach_rationale);
    const core =
      !asNeeded &&
      /\b(critical gap|critical|central driver|main driver|key driver|primary (driver|fuel|target)|directly targets?|single biggest|biggest (gap|driver)|foundational|cornerstone|first.?line|non.?negotiable|essential|most important|the priority|highest priority)\b/i.test(
        rawRationale,
      );
    const suppItem = {
      id: `s-${slug || i}`,
      name,
      dose: shortDose(dose),
      slot: slotFromRank(chronoRank),
      chronoRank,
      timing: displayTiming(timing),
      // `client_note` is the coach answering "what is this doing for ME" in
      // her own words, and it wins outright. Only when it is empty do we fall
      // back to mining the coach rationale.
      //
      // clientFacingWhy, not clientifyWhy(firstSentence(...)) — the coach's
      // opening sentence is very often bookkeeping or a lab readout, and the
      // real reason is the one after it. That fallback is a good guess, but it
      // is still a guess: it hands the client whichever sentence happened to
      // survive scrubbing. When the coach has written the answer, use it.
      why: asStr(p.client_note).trim() || clientFacingWhy(asStr(p.coach_rationale)),
      buyUrl,
      ...(suppOptions ? { buyOptions: suppOptions } : {}),
      imageUrl: suppImageUrl,
      ...(asNeeded ? { asNeeded: true } : {}),
      ...(emptyStomach ? { emptyStomach: true } : {}),
      ...(core ? { core: true } : {}),
      ...(startsNextWeek ? { startsNextWeek: true } : {}),
      startWeek,
      durationWeeks: durWeeks || null,
      status,
    };
    // Full arc → allSupplements (Plan tab, by week). Today's routine reads only
    // 'current'; the next-week heads-up reads 'upcoming'. 'later'/'past' live in
    // allSupplements so the Plan tab can show the whole plan but they never leak
    // into today's slots / check-in / counts.
    const cad = asNeeded ? null : supplementCadence(dose, timing);
    if (cad) (suppItem as AppSupplement).notDaily = cad.cadence;
    if (suppPack && buyUrl) {
      const perDay = asNeeded || cad ? null : unitsPerDay(dose, timing, suppStrength, suppPack);
      if (perDay) (suppItem as AppSupplement).pack = { ...suppPack, perDay };
    }
    allSupplements.push(suppItem);
    // A supplement with named days ("Mon/Wed/Fri") is on Today only on those
    // days; one that just says "once weekly" is offered every day, uncounted.
    const dueToday = !cad?.days || cad.days.includes(refUTC.getUTCDay());
    if (status === "current" && dueToday) supplements.push(suppItem);
    else if (status === "upcoming") upcomingSupplements.push(suppItem);
  }
  // Order each list by when it's taken (stable: authored order is kept within
  // the same time). Every downstream surface — Today's slots, the Plan tabs,
  // the order page, counts — reads this single chronological order.
  supplements.sort((a, b) => a.chronoRank - b.chronoRank);
  upcomingSupplements.sort((a, b) => a.chronoRank - b.chronoRank);
  // Plan-tab order: by start week, then by daily timing within a week.
  allSupplements.sort((a, b) => (a.startWeek ?? 1) - (b.startWeek ?? 1) || a.chronoRank - b.chronoRank);

  // ---- demographic + dosha context (drives the remedy gates) ---------------
  const sexRaw = asStr(client.sex).trim().toUpperCase().slice(0, 1); // 'M' | 'F' | ''
  const dobStr = asStr(client.date_of_birth);
  let ageYears: number | null = null;
  if (dobStr) {
    ageYears = Math.floor((todayUTC.getTime() - new Date(`${dobStr}T00:00:00Z`).getTime()) / (365.25 * 86_400_000));
  } else {
    const band = asStr(client.age_band).match(/(\d+)\s*[-–]\s*(\d+)/);
    if (band) ageYears = Math.round((parseInt(band[1], 10) + parseInt(band[2], 10)) / 2);
  }
  const pregnancyStatus = asStr(client.pregnancy_status);
  const isPregnant = /^pregnant/.test(pregnancyStatus);
  const isLactating = pregnancyStatus === "lactating" || !!asStr(client.lactation_started);
  const cycleStatus = asStr(client.cycle_status);
  // Life stage: explicit fields win (pregnancy > lactation > cycle_status,
  // which the cycle-tracking panel maintains and the coach can edit); age
  // fallback only when nothing is on file.
  const stages: string[] = [];
  if (sexRaw === "F") {
    if (isPregnant) stages.push("pregnancy");
    else if (isLactating) stages.push("lactation");
    else if (cycleStatus === "menstruating") stages.push("menstruating");
    else if (cycleStatus === "perimenopausal") stages.push("perimenopausal");
    else if (cycleStatus === "postmenopausal") stages.push("postmenopausal");
    else if (cycleStatus !== "not_applicable" && ageYears != null) {
      if (ageYears < 45) stages.push("menstruating");
      else if (ageYears < 55) stages.push("perimenopausal");
      else stages.push("postmenopausal");
    }
  }
  const stageSet = new Set(stages);

  const ayurAssessment = (client.ayurveda_assessment as Dict) ?? {};
  const prakrutiLabel = asStr(client.ayurveda_constitution) || asStr(ayurAssessment.prakruti_label);
  let dosha: string[] = [];
  if (/vata/i.test(prakrutiLabel)) dosha.push("vata");
  if (/pitta/i.test(prakrutiLabel)) dosha.push("pitta");
  if (/kapha/i.test(prakrutiLabel)) dosha.push("kapha");
  if (!dosha.length) dosha = asStrArr(ayurAssessment.vikruti_doshas);
  const doshaLabel = dosha.map((d) => DOSHA_LABEL[d] ?? humanize(d)).join("–");
  const vikruti = asStrArr(ayurAssessment.vikruti_doshas);

  // ---- remedies: assigned (plan letter + ayurveda block) + library ----------
  const remedyLib = await loadRemedyLibrary();
  const bySlug = new Map(remedyLib.map((r) => [r.slug, r]));
  const nutrition = (plan.nutrition as Dict) ?? {};
  const dailyRemedySlugs = asStrArr(nutrition.home_remedies);
  const ayur = (plan.ayurveda as Dict) ?? {};
  const ayurRemedySlugs = asStrArr(ayur.remedies);
  const assignedSlugs = [...new Set([...dailyRemedySlugs, ...ayurRemedySlugs])];
  // Coach's per-client handling for an assigned remedy, keyed by slug. The
  // catalogue record is shared by everyone, so client-specific instructions
  // ("serve warm with cardamom", "add ashwagandha from week 5") live on the
  // plan. Before this field they were written as a separate freeform practice,
  // which prescribed the same drink a second time.
  const remedyNotes = (nutrition.home_remedy_notes ?? {}) as Record<string, unknown>;
  // Letter remedy blurbs retired — catalogue copy (preparation/timing/benefit
  // on the remedy record) is the client-facing text.
  const blurbFor = (_r: AppRemedy): LetterRemedyBlurb | undefined => undefined;
  const remedies: AppRemedy[] = [];
  for (const slug of assignedSlugs) {
    const base = bySlug.get(slug);
    if (!base) continue;
    const daily = dailyRemedySlugs.includes(slug) || slug === "triphala-churan";
    const blurb = blurbFor(base);
    const isChuran = base.category === "ayurvedic_churan";
    const bedtime = /bed|night/i.test(base.timing) || /bed|night/i.test(blurb?.how ?? "");
    const beforeBreakfast = /empty stomach|before breakfast|first thing in the morning|on empty|upon waking|20.?30 minutes before breakfast/i.test(`${base.timing} ${blurb?.how ?? ""}`);
    remedies.push({
      ...base,
      // Screening an assigned remedy against the client's record is the
      // coach's job, done before she prescribes it — handing the catalogue's
      // contraindication list to the client as "check before you start"
      // shifts that duty onto her (coach rule 2026-10-03). Library remedies
      // the client browses unprescribed keep their cautions.
      cautions: [],
      assigned: true,
      daily,
      supplementLike: isChuran && daily,
      suppSlot: bedtime ? "Bedtime" : "Morning",
      suppTiming: bedtime ? "Before bed" : "Morning",
      when: remedyWhenLabel(
        `${base.timing} ${blurb?.how ?? ""}`,
        bedtime ? "Bedtime" : /between meals|through the day/i.test(`${base.timing} ${blurb?.how ?? ""}`) ? "Between meals" : /morning/i.test(base.timing) ? "Morning" : "Daily",
      ),
      why: blurb?.what || firstSentence(base.summary),
      ...(asStr(remedyNotes[slug]).trim()
        ? { coachNote: clientifyPracticeDetail(asStr(remedyNotes[slug]).trim()) }
        : {}),
      ...(beforeBreakfast ? { beforeBreakfast: true } : {}),
    });
  }

  // ── one drink per slot (coach rule 2026-06-10) ─────────────────────────
  // The plan + ayurveda block can stack several remedies into the same
  // moment (Hariharan: golden milk + ghee-milk + jatamansi tea, ALL at
  // bedtime) — a client reads "Picked for you" on each and thinks she must
  // take all three. Keep ONE primary drinkable remedy per timing slot;
  // the rest stay visible as clearly-labelled swap options and never hit
  // the daily log. Priority: mentioned in the issued letter > in the plan's
  // nutrition protocol > ayurveda-block order. Churans folded into the
  // supplement schedule and external remedies are different surfaces —
  // they don't compete with drinks.
  {
    const drinkPriority = (r: AppRemedy): number =>
      blurbFor(r) ? 0 : dailyRemedySlugs.includes(r.slug) ? 1 : 2;
    const bySlot = new Map<string, AppRemedy[]>();
    for (const r of remedies) {
      if (!r.assigned || r.route === "external" || r.supplementLike) continue;
      const key = r.when ?? "Daily";
      if (!bySlot.has(key)) bySlot.set(key, []);
      bySlot.get(key)!.push(r);
    }
    for (const group of bySlot.values()) {
      if (group.length < 2) continue;
      group.sort((a, b) => drinkPriority(a) - drinkPriority(b));
      const primary = group[0];
      for (const r of group.slice(1)) {
        r.alternative = true;
        r.alternativeTo = primary.name.split(" (")[0].trim();
        r.daily = false;
        r.why = `A swap option for ${r.alternativeTo.toLowerCase()} — ${firstSentence(r.why ?? r.summary).toLowerCase()}`;
      }
    }
    // primaries first, alternatives after, original order otherwise
    remedies.sort((a, b) => Number(a.alternative ?? false) - Number(b.alternative ?? false));
  }

  // ---- bespoke per-client rituals (plan.nutrition.custom_remedies) ----------
  // Coach-authored drinks/foods/churans that are NOT catalogue slugs — warm ghee
  // water on waking, soaked raisins, a bespoke morning tea, plus the auto-appended
  // morning rituals (morning_rituals.py). These live in nutrition.custom_remedies
  // and were never projected to the app, so they silently didn't render. Add them
  // as assigned daily remedies AFTER the drink-dedup so a coach-authored morning
  // SEQUENCE (ghee water → tea → raisins) isn't collapsed to a single item.
  {
    const existingNames = new Set(remedies.map((r) => r.name.toLowerCase().trim()));
    // Order within the morning sequence: the true first-thing / before-tea items
    // list first, then other empty-stomach items, then the morning beverage —
    // "what goes in on an empty stomach lists first" (ghee water → soaked raisins
    // → morning tea).
    // Chronological, not just "empty-stomach first". The old three-tier version
    // put everything that wasn't first-thing or empty-stomach into one bucket,
    // so a MORNING item with no magic words landed in the same tier as an
    // afternoon one and could sort to the end of the day. That is how Gopi's
    // morning chai — timed "Morning, after the methi water and nuts" — rendered
    // at the BOTTOM of his day, after dinner.
    const ritualOrder = (t: string): number =>
      /first thing|on waking|before (?:your )?(?:morning )?(?:tea|breakfast)/i.test(t)
        ? 0
        : /empty stomach/i.test(t)
          ? 1
          : /\bmorning\b|\bbreakfast\b/i.test(t)
            ? 2
            : /\bmid-?morning\b|\bnoon\b|\blunch\b|\bafternoon\b/i.test(t)
              ? 3
              : /\bevening\b|\bdinner\b|\bsupper\b/i.test(t)
                ? 4
                : /\bbed\b|\bnight\b/i.test(t)
                  ? 5
                  : 3; // genuinely unstated — keep it mid-day, never last
    const customEntries: AppRemedy[] = [];
    for (const cr of asArr(nutrition.custom_remedies) as Dict[]) {
      const name = asStr(cr.name).trim();
      if (!name || existingNames.has(name.toLowerCase())) continue;
      const kind = asStr(cr.kind).toLowerCase();
      const category =
        kind === "churan"
          ? "ayurvedic_churan"
          : /tea|infused|drink|decoction|juice|water|milk/.test(kind)
            ? "infused_water"
            : "kitchen_remedy";
      const timing = asStr(cr.timing);
      const prep = asStr(cr.preparation);
      const reason = asStr(cr.reason);
      const bedtime = /bed|night/i.test(timing);
      const beforeBreakfast =
        /waking|empty stomach|first thing|before (?:your )?(?:morning )?(?:tea|breakfast|meal)/i.test(timing);
      const slug = "custom-" + name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
      customEntries.push({
        slug,
        name,
        also: "",
        aliases: [], // bespoke, off-catalogue — it answers to its name only
        category,
        route: "internal",
        icon: remedyIcon(category, "internal", slug),
        summary: reason || prep,
        prepSteps: prep ? [prep] : [],
        dose: asStr(cr.ingredients),
        duration: "",
        timing,
        cautions: [],
        indications: [],
        bal: [],
        agg: [],
        virya: null,
        stub: false,
        suitableSex: "any",
        suitableStages: [],
        avoidIn: [],
        assigned: true,
        daily: true,
        when: remedyWhenLabel(
          timing,
          bedtime ? "Bedtime" : /morning|waking/i.test(timing) ? "Morning" : "Daily",
        ),
        why: reason || firstSentence(prep || name),
        ...(beforeBreakfast ? { beforeBreakfast: true } : {}),
      });
      existingNames.add(name.toLowerCase());
    }
    customEntries.sort((a, b) => ritualOrder(a.timing) - ritualOrder(b.timing));
    remedies.push(...customEntries);
  }

  // ---- remedy eligibility (hard gates) + relevance shelf --------------------
  // Gates run SERVER-SIDE so an ineligible remedy never reaches the phone:
  //   sex-specific remedies only for that sex; stage-specific remedies only
  //   when the client's life stage matches (no period tea for a man or a
  //   postmenopausal woman); avoid_in (pregnancy/lactation) is an outright
  //   hide; dosha-aggravating remedies stay excluded as before.
  // Coach-assigned remedies bypass relevance (she prescribed them) — they
  // come from `bySlug` above, untouched by this filter.
  const assignedSet = new Set(assignedSlugs);
  const eligibleLib = remedyLib.filter((r) => {
    if (r.suitableSex === "female" && sexRaw !== "F") return false;
    if (r.suitableSex === "male" && sexRaw !== "M") return false;
    if (r.suitableStages.length && !r.suitableStages.some((s) => stageSet.has(s))) return false;
    if (r.avoidIn.some((s) => stageSet.has(s))) return false;
    if (dosha.length) {
      if ((r.agg ?? []).some((d) => dosha.includes(d))) return false;
      if (!(r.bal ?? []).some((d) => dosha.includes(d))) return false;
    }
    return true;
  });

  // Relevance: match remedy indications against what the client actually
  // came in with (conditions, goals, plan topics). A remedy with no match
  // doesn't make the shelf no matter how well it suits the constitution.
  const NEED_RULES: { re: RegExp; ind: RegExp; label: string }[] = [
    { re: /anxiet|stress|panic/i, ind: /anxiet|stress|nervous|tension|calm/i, label: "anxiety" },
    { re: /sleep|insomnia/i, ind: /insomnia|sleep/i, label: "sleep" },
    { re: /hypertension|blood pressure|\bbp\b/i, ind: /hypertens|blood pressure|cardiovascular|heart/i, label: "blood pressure" },
    { re: /constipation/i, ind: /constipat|sluggish bowel|elimination/i, label: "constipation" },
    { re: /dry skin/i, ind: /dry.{0,12}skin|skin (?:dryness|nourish)/i, label: "dry skin" },
    { re: /scalp|hair/i, ind: /scalp|hair|dandruff/i, label: "scalp & hair" },
    { re: /knee|joint|tendon|arthrit/i, ind: /joint|knee|tendon|arthrit|stiffness/i, label: "joints" },
    { re: /bloat/i, ind: /bloat|\bgas\b|flatulence/i, label: "bloating" },
    { re: /diabet|blood sugar|insulin|glucose/i, ind: /blood sugar|glucose|diabet|insulin/i, label: "blood sugar" },
    { re: /cholesterol|lipid/i, ind: /cholesterol|lipid|triglycer/i, label: "cholesterol" },
    { re: /thyroid|hashimoto/i, ind: /thyroid/i, label: "thyroid" },
    { re: /migraine|headache/i, ind: /migraine|headache/i, label: "headaches" },
    { re: /acidity|gerd|heartburn|reflux/i, ind: /\bacid|heartburn|reflux|gerd|hyperacid/i, label: "acidity" },
    { re: /fatigue|energy|tired/i, ind: /fatigue|energy|debility|vitality/i, label: "energy" },
    { re: /depress|low mood|mood/i, ind: /depress|low mood|mood/i, label: "mood" },
    { re: /memory|brain fog|concentrat/i, ind: /memory|cognit|concentrat|brain fog/i, label: "memory & focus" },
    { re: /\bgut\b|digest|ibs|dysbiosis/i, ind: /digest|\bgut\b|dysbiosis|ibs/i, label: "digestion" },
    { re: /immun|frequent cold/i, ind: /immun|\bcold\b|cough/i, label: "immunity" },
    { re: /period|menstrual|cramps|pms/i, ind: /menstrua|period|pms|dysmenorrh|cramp/i, label: "period comfort" },
    { re: /menopaus|hot flash|hot flush/i, ind: /menopaus|hot flash|hot flush/i, label: "menopause comfort" },
    { re: /anaemia|anemia|\biron\b/i, ind: /\biron\b|an(?:a)?emia/i, label: "iron" },
  ];
  const clientConditionTerms = [...concernConditions(client), ...asStrArr(client.goals)].join(" | ");
  const clientTerms = [
    clientConditionTerms,
    ...asStrArr(plan.primary_topics).map(humanize),
    ...asStrArr(plan.contributing_topics).map(humanize),
  ].join(" | ");
  const needs = NEED_RULES.filter((rule) => rule.re.test(clientTerms));
  // Condition-contraindication gate: if a remedy's cautions name one of the
  // client's OWN conditions (licorice ↔ hypertension), it's not self-serve —
  // it disappears from the client's library entirely. The coach can still
  // assign it deliberately (assigned remedies bypass this filter).
  const conditionNeeds = NEED_RULES.filter((rule) => rule.re.test(clientConditionTerms));
  const contraindicatedForClient = (r: AppRemedy): boolean => {
    const cautions = r.cautions.join(" | ");
    return conditionNeeds.some((n) => n.ind.test(cautions));
  };
  // Dietary gate for edible remedies — an eggetarian must never be offered
  // bone broth. Indian convention: vegetarian = no meat/fish/egg;
  // eggetarian = vegetarian + eggs; jain additionally no onion/garlic/roots;
  // vegan additionally no dairy/honey.
  const diet = asStr(client.dietary_preference).toLowerCase();
  const dietExcludes: RegExp[] = [];
  if (isVegetarianPref(diet)) {
    dietExcludes.push(/\bbone broth|\bchicken|\bmutton|\bfish\b|\bmeat\b|\bprawn|\bliver\b/i);
  }
  if (isVegetarianPref(diet) && !/eggetarian/.test(diet)) {
    dietExcludes.push(/\begg\b|\beggs\b/i);
  }
  if (/vegan/.test(diet)) {
    dietExcludes.push(/\bmilk\b|\bghee\b|\bcurd\b|\byogh?urt\b|\bbuttermilk\b|\bpaneer\b|\bhoney\b/i);
  }
  if (/jain/.test(diet)) {
    dietExcludes.push(/\bgarlic\b|\bonion\b/i);
  }
  const dietBlocked = (r: AppRemedy): boolean => {
    if (r.route === "external" || !dietExcludes.length) return false;
    const text = r.name + " | " + r.summary + " | " + r.prepSteps.join(" | ");
    return dietExcludes.some((re) => re.test(text));
  };
  const safeLib = eligibleLib.filter((r) => !contraindicatedForClient(r) && !dietBlocked(r));

  // Antagonist gate (shelf only): don't recommend a remedy built for the
  // OPPOSITE problem — a colitis/loose-stool remedy to a constipated client.
  const ANTAGONISTS: { has: RegExp; not: RegExp }[] = [
    { has: /constipation/i, not: /diarrh|loose stool|colitis|\bibs-d\b/i },
    { has: /diarrh|loose stool/i, not: /constipat|laxative/i },
    { has: /hypertension|high blood pressure/i, not: /hypotension|low blood pressure|raises blood pressure/i },
    { has: /insomnia|sleepless/i, not: /daytime drowsiness cure|stimulant|keeps you alert/i },
  ];
  const activeAntagonists = ANTAGONISTS.filter((a) => a.has.test(clientConditionTerms));
  const antagonistic = (r: AppRemedy): boolean => {
    const text = r.name + " | " + r.indications.join(" | ");
    return activeAntagonists.some((a) => a.not.test(text));
  };

  // Meal-food gate (coach directive 2026-06-15): on a DETAILED plan (a real
  // multi-week menu, not a one-week sample), foods you eat as a dish —
  // kitchari, buttermilk, lassi, vegetable juices — are delivered IN the
  // weekly menu, so they must not ALSO surface as standalone "remedies".
  // Principle/hybrid plans keep them: the shelf is their ONLY food-as-medicine
  // surface. The menu generators weave the condition-relevant ones into meals.
  // Coach-assigned remedies bypass the shelf entirely, so an explicit
  // prescription is never suppressed.
  const MEAL_FOOD_CATEGORIES = new Set(["kitchen_remedy", "vegetable_juice"]);
  const hasDetailedMenu = weekMenus.length > 0 && !menuIsSample;
  const scored = safeLib
    .filter(
      (r) =>
        !assignedSet.has(r.slug) &&
        !r.stub &&
        !antagonistic(r) &&
        !(hasDetailedMenu && MEAL_FOOD_CATEGORIES.has(r.category)),
    )
    .map((r) => {
      // Match against INDICATIONS only — the remedy's stated purpose. The
      // summary prose inflates matches (an earache compress whose summary
      // praises asafoetida's digestive properties is not a digestion remedy).
      const indText = r.indications.join(" | ");
      const matched = needs.filter((n) => n.ind.test(indText));
      // A shelf match must hit the remedy's PRIMARY purpose (first two
      // indications) — castor-oil EYE DROPS list "cataract prevention in
      // diabetics" third, which is not a blood-sugar recommendation.
      const primary = r.indications.slice(0, 2).join(" | ");
      if (!matched.some((n) => n.ind.test(primary))) matched.length = 0;
      const balHit = (r.bal ?? []).filter((d) => dosha.includes(d));
      const vikrutiHit = (r.bal ?? []).some((d) => vikruti.includes(d));
      const score = matched.length * 10 + (vikrutiHit ? 3 : 0) + balHit.length;
      let whyFor = "";
      if (matched.length) {
        const labels = matched.map((m) => m.label);
        whyFor =
          `For your ${labels.slice(0, 2).join(" and ")}` +
          (labels.length > 2 ? ` (and ${labels.length - 2} more)` : "") +
          (balHit.length ? ` — and it settles ${balHit.map((d) => DOSHA_LABEL[d] ?? d).join("–")}` : "") +
          ".";
      }
      return { remedy: { ...r, whyFor }, score, matched: matched.length };
    })
    .filter((x) => x.matched >= 1) // the relevance cut-off
    .sort((a, b) => b.score - a.score || a.remedy.name.localeCompare(b.remedy.name));

  // Diversity pass: don't stack three brahmi/jatamansi variations — and skip
  // anything herbally redundant with what the coach already assigned. Greedy
  // pick by score, skipping candidates that share a distinctive herb word
  // with an earlier pick or an assigned remedy (relaxed only if the shelf
  // would otherwise come up short).
  const GENERIC_WORDS = new Set([
    "water", "drink", "juice", "tonic", "churan", "tea", "milk", "formula", "remedy",
    "application", "massage", "compress", "pack", "stress", "relief", "sleep",
    "morning", "night", "bedtime", "daily", "warm", "fresh", "roasted", "soaked",
  ]);
  const herbWords = (name: string): string[] =>
    name.toLowerCase().split(/[^a-z]+/).filter((w) => w.length >= 5 && !GENERIC_WORDS.has(w));
  const usedHerbs = new Set<string>();
  for (const slug of assignedSlugs) {
    const a = bySlug.get(slug);
    if (a) herbWords(a.name).forEach((w) => usedHerbs.add(w));
  }
  const remedyShelf: AppRemedy[] = [];
  const skipped: typeof scored = [];
  for (const cand of scored) {
    if (remedyShelf.length >= 5) break;
    const words = herbWords(cand.remedy.name);
    if (words.some((w) => usedHerbs.has(w))) {
      skipped.push(cand);
      continue;
    }
    words.forEach((w) => usedHerbs.add(w));
    remedyShelf.push(cand.remedy);
  }
  for (const cand of skipped) {
    if (remedyShelf.length >= 3) break;
    remedyShelf.push(cand.remedy);
  }

  // ---- coach app-overrides: hidden suggestions (read above, with meals) ----
  // Anything the coach hides never reaches the app's shelf or search.
  // Assigned remedies are managed via the plan (ManageRemedies).
  const hiddenRemedies = new Set((appOverrides.hidden_remedies ?? []).map(String));
  const visibleShelf = remedyShelf.filter((r) => !hiddenRemedies.has(r.slug));
  const visibleLib = safeLib.filter((r) => !hiddenRemedies.has(r.slug));

  // Purchase links for remedies that need buying (punarnava, triphala…) —
  // curated supplement_links.yaml only, never a search URL. International
  // clients match against the iHerb pool only; with no curated iHerb entry
  // the Get-it button hides rather than pointing at an India-only store.
  try {
    const { resolveSupplementLink } = await import("@/lib/server-actions/supplement-links");
    for (const r of [...remedies, ...visibleShelf]) {
      const link = await resolveSupplementLink(r.name.split("(")[0].trim(), undefined, {
        international,
      });
      if (link.source !== "search") r.buyUrl = link.url;
    }
  } catch {
    /* links file unavailable — Get-it buttons simply hide */
  }

  // ---- practices (exclude the remedy drinks — they live with meals) --------
  const practices: { id: string; name: string; when: string; details?: string }[] = [];
  const lifestyle = asArr(plan.lifestyle_practices) as Dict[];
  // A weekly-frequency phrase anywhere in the name or cadence — "2 sessions
  // per week", "3x/week", "3× week", "2x weekly". Group 1 = the count.
  const FREQ_RE = /(\d+)\s*(?:x|times|sessions?|days?)\s*(?:\/|per|a|each)?\s*(?:week|wk)/i;
  const PART_WHEN: Partial<Record<DayPart, string>> = {
    waking: "On waking",
    morning: "Morning",
    meals: "With meals",
    midday: "Midday",
    evening: "Evening",
    bedtime: "Before bed",
  };
  const TWO_MOMENTS_RE =
    /\b(?:breakfast|lunch|morning|waking|rising)\b.*\b(?:lunch|dinner|supper|evening|night|bed(?:time)?)\b/i;
  const practiceWhen = (name: string, cadence: string): string => {
    const text = `${name} ${cadence}`;
    const n = name.toLowerCase();
    // an explicit weekly cadence ALWAYS wins over a "Daily" default — this was
    // the bug: strength training ("2 sessions per week") showed a "Daily" chip.
    const fm = text.match(FREQ_RE);
    if (fm) return `${fm[1]}× / week`;
    if (/alternate days?|every other day/i.test(text)) return "Alternate days";
    // "As needed" practices (EFT tapping is the house convention — 5 clients
    // carry it) had NO handler here, so they fell through to the "Daily"
    // default — telling the client to do an as-needed practice every single
    // day. Caught 2026-07-26 adding EFT for cl-017; swept and confirmed the
    // same silent mislabel on 5 other clients' plans.
    if (/as\s*[- ]?needed|whenever needed|when needed|as required|\bprn\b/i.test(text))
      return "As needed";
    // The coach's own time cue in the CADENCE wins over the name guesses below —
    // the same cue that places the practice in the day. cl-911, 7 Dec 2026: "Every night
    // before bed" sat in the bedtime band but was labelled "Morning & night",
    // because every practice with "breath" in its name got that label.
    // Cadence only, and only when it names ONE moment ("lunch and dinner" or
    // "morning and night" keep the name rules below).
    if (!TWO_MOMENTS_RE.test(cadence)) {
      const part = partOfDay("", cadence);
      const cued = part === "midday" && /afternoon/i.test(cadence) ? "Afternoon" : PART_WHEN[part];
      if (cued) return cued;
    }
    if (n.includes("sunlight")) return "Morning";
    if (n.includes("breath")) return "Morning & night";
    if (n.includes("sleep schedule") || n.includes("lights out")) return "Night";
    if (n.includes("journal")) return "Evening";
    if (n.includes("screen") || n.includes("digital")) return "Night";
    if (n.includes("stretch")) return "Morning";
    if (/\bweekly\b/i.test(cadence) || /\bweekly\b/i.test(name)) return "Weekly";
    return "Daily";
  };
  // Drop a frequency phrase from the displayed name so it isn't redundant with
  // the chip ("Strength training — 2 sessions per week" → "Strength training").
  const cleanPracticeName = (name: string): string =>
    name
      .replace(new RegExp(`\\s*[—–-]\\s*${FREQ_RE.source}.*$`, "i"), "")
      .replace(new RegExp(`\\s*\\(\\s*${FREQ_RE.source}\\s*\\)`, "i"), "")
      .replace(new RegExp(`\\s*${FREQ_RE.source}`, "i"), "")
      .replace(/\s*\(([^)]{25,})\)/, "")
      .replace(/\s+/g, " ")
      .trim();
  // Order the day the way it's lived: waking → meals → daytime → evening →
  // bedtime. Practices with no time-of-day cue get a neutral mid rank and,
  // because the sort below is stable, keep their authored order ("where
  // possible"). A practice that's both morning AND night (e.g. breathwork
  // "morning and before bed") anchors to the morning so it leads the day.
  const practiceTimeRank = (name: string, cadence: string): number => {
    const t = `${name} ${cadence}`.toLowerCase();
    if (/wak(e|ing)|on rising|first thing|sunrise|sunlight|morning sun/.test(t)) return 10;
    if (/\bmorning\b|\bam\b|a\.m\./.test(t)) return 15; // incl. "morning & night"
    if (/post-?meal|after (each |every )?meals?|after lunch|after dinner|with meals|with food/.test(t)) return 30;
    if (/midday|noon|lunch|afternoon/.test(t)) return 40;
    if (/night|bed|bedtime|sleep|lights out|nightly|screens?|digital|wind-?down|before sleep|\bpm\b|p\.m\./.test(t)) return 70;
    if (/evening|sunset|journal|after work/.test(t)) return 60;
    return 50; // anytime / weekly / no cue — stays mid, original order preserved
  };
  const practiceRaw: Dict[] = []; // index-aligned with practices[]
  // Collect first so we can stable-sort by time of day before assigning ids.
  const collected: { name: string; when: string; rank: number; raw: Dict }[] = [];
  // Any remedy drink already assigned via nutrition.home_remedies (or the
  // ayurveda block) has its correct, single home in the Remedies shelf above
  // — swap-option handling, buy links, "why" framing all live there. When a
  // coach/AI rework ALSO writes it up as a freeform lifestyle_practices entry
  // (narrative dosing detail, e.g. hibiscus tea + brahmi tea for Hariharan
  // 2026-07-27), it must not additionally render as a hard "Daily practice"
  // card — that duplicates the same drink and hides the swap-option framing
  // behind a second, seemingly-mandatory card. Match by slug-derived phrase
  // so any newly-assigned remedy is covered, not just the two hardcoded below.
  const assignedRemedyPhrases = assignedSlugs.map((s) => s.replace(/-/g, " ").toLowerCase());
  // Seed cycling gets its OWN computed section under the menu (which seeds
  // today), so it's pulled out of the flat practices list here.
  let seedCyclingPrescribed = false;
  // Ginger-tea-for-cramps is a cycle-timed prompt, not a daily practice — it's
  // pulled out here and surfaced only on the relevant period dates.
  let gingerCrampPrescribed = false;
  for (const p of lifestyle) {
    const name = asStr(p.name);
    if (!name) continue;
    if (/ccf tea|golden milk|haldi doodh/i.test(name)) continue;
    if (assignedRemedyPhrases.some((phrase) => name.toLowerCase().includes(phrase))) continue;
    if (/seed.?cycl/i.test(name)) { seedCyclingPrescribed = true; continue; }
    if (/ginger/i.test(name) && /cramp|period|menstru/i.test(name)) { gingerCrampPrescribed = true; continue; }
    const cadence = asStr(p.cadence);
    collected.push({
      name: cleanPracticeName(name),
      when: practiceWhen(name, cadence),
      rank: practiceTimeRank(name, cadence),
      raw: p,
    });
  }
  // Array.prototype.sort is stable (ES2019+), so equal-rank practices keep
  // their authored order — only the clearly time-anchored ones move.
  collected.sort((a, b) => a.rank - b.rank);

  // ---- staged release: the plan arrives a layer at a time ------------------
  // A plan can prescribe fourteen practices, seven of them needing their own
  // stopped moment in the day. All fourteen used to land on day one, and a
  // client with seven stopped moments does one and feels behind on six.
  //
  // The plan is unchanged; only WHEN each practice appears is gated. Anything
  // without a phase is phase 1, so plans written before this behave exactly as
  // they did. The gate is monotone — a practice, once shown, is never taken
  // away — and time-driven, so a quiet client can never stall on phase 1.
  const phaseGate = gatePhases({
    week,
    totalWeeks,
    maxPhase: maxPhaseOf(collected, (c) => c.raw.phase),
    stateAtDue: stateAtDueFrom({
      startMs: startDate ? startDate.getTime() : null,
      opens: await readAppOpens(clientId),
      polls: await readPollHistory(clientDir),
      dormantDays: DORMANT_DAYS,
    }),
  });
  // Ids are the position in the WHOLE list, assigned before the split — NOT
  // the position among what happens to be released. The client's daily ticks
  // and the check-in adherence report are keyed by id, so numbering the
  // released set would renumber every practice after a newly-opened one on the
  // morning a phase lands, and yesterday's ticks would reappear against the
  // wrong rows.
  const withIds = collected.map((c, i) => ({ ...c, id: `p${i}` }));
  const staged = splitByPhase(withIds, (c) => c.raw.phase, phaseGate.openPhase);
  const practicesComingLater = staged.later.length;

  for (const c of staged.open) {
    // Surface the coach's instructions to the client (e.g. seed-cycling's
    // follicular-vs-luteal steps) — the card shows name + cadence, tap "How"
    // to read the full details. Light-scrubbed; omitted when empty.
    // `client_note` wins outright — it is the coach writing FOR the client.
    // The scrub below is only light, so a practice whose `details` carry real
    // clinical reasoning (marker values, drug interactions, what to tell the
    // doctor) would otherwise leak that straight onto his phone. Alcohol
    // harm-reduction is the case that forced this: the coach's version has to
    // say "metformin plus heavy drinking" and the client's version must not.
    const rawDetails = asStr(c.raw.details);
    const clientNote = asStr(c.raw.client_note).trim();
    const details = clientNote || (rawDetails ? clientifyPracticeDetail(rawDetails) : "");
    practices.push({
      id: c.id,
      name: c.name,
      when: c.when,
      ...(details ? { details } : {}),
    });
    practiceRaw.push(c.raw);
  }

  // ---- seed cycling: its own computed section under the menu ----------------
  // Works out today's seeds from the client's cycle data so she never has to
  // count cycle days herself.
  const seedCycling = computeSeedCycling(seedCyclingPrescribed, client, todayUTC);
  const periodCare = computePeriodCare(gingerCrampPrescribed, client, todayUTC);
  // Today's cycle phase — always computed (not gated on a prescription):
  // any menstruating client with an LMP on file sees where she is in her
  // cycle. Uses the real todayUTC, NOT refUTC — phase is about her body's
  // calendar, never the plan's start-clamped one.
  const cyclePhase = computeCyclePhaseCard(client, todayUTC);

  // ---- guided breathwork (paced exactly to the prescribed technique) -------
  // The animation is driven entirely from these numbers, so it can never
  // drift from what the coach prescribed in the plan.
  // Practices that name a catalogue somatic_practice are resolved BY SLUG and
  // rendered from their real steps. They must be withheld from the name-matchers
  // below: gastrocolic-rhythm contains "breathing", so deriveBreathwork would
  // otherwise catch it and degrade a specific practice into a generic session.
  const somatic = deriveSomatic(practices, practiceRaw);
  const somaticFiltered = excludeSomaticLinked(practices, practiceRaw, somatic);

  // A practice row carrying `exercises` is a SESSION — resolved by slug from the
  // catalogue, same as somatic. Withheld from the name-matchers for the same
  // reason: "Movement session" would otherwise be caught on wording alone and
  // rendered as a generic breathing or sleep session, losing the exercises that
  // ARE the practice.
  const exerciseSessions = deriveExerciseSessions(
    somaticFiltered.practices,
    somaticFiltered.raw,
  );
  const { practices: nameMatchPractices, raw: nameMatchRaw } = excludeExerciseLinked(
    somaticFiltered.practices,
    somaticFiltered.raw,
    exerciseSessions,
  );

  // What the book says about the conditions this client actually came in for.
  // Resolved from THEIR conditions, never from the practice — and shown only
  // when the coach has opened the mind-body layer for this person.
  const mindBodySet = deriveMindBodyReads(
    asStr((client as Record<string, unknown>).mind_body_depth),
    concernConditions(client),
    somatic,
    asStrArr((client as Record<string, unknown>).mind_body_shared),
  );
  const mindBodyReads = mindBodySet.reads;
  const mindBodyWithheld = mindBodySet.withheldCount;

  const breathwork = deriveBreathwork(nameMatchPractices, nameMatchRaw);
  const eft = deriveEft(
    nameMatchPractices,
    nameMatchRaw,
    `${asStrArr(client.goals).join(" ")} ${concernConditions(client).join(" ")} ${asStr(client.reported_triggers)}`,
    Array.isArray((client as Record<string, unknown>).eft_themes)
      ? ((client as Record<string, unknown>).eft_themes as string[])
      : undefined,
  );
  const sleep = deriveSleep(nameMatchPractices, nameMatchRaw);

  // ---- mind-body drip: graduated techniques (EFT, sleep wind-down) unlock ONE
  // AT A TIME as the prior one becomes a habit. Breathing (#1) is always open.
  // Order: the client's primary issue goes first after breathing — sleep-primary
  // clients get the wind-down at #2. Foundation gate = ≥3 distinct breathing days
  // in the trailing week; each later technique gates on the prior being used ≥2
  // distinct days (lighter — these are as-needed). Per-technique coach override
  // via client.mindbody_<tech> = auto | unlocked | locked.
  type DripTech = { key: "eft" | "sleep"; practiceId: string; label: string };
  const sleepPrimary = eft?.theme === "sleep";
  const order: ("eft" | "sleep")[] = sleepPrimary ? ["sleep", "eft"] : ["eft", "sleep"];
  const seq: DripTech[] = order
    .map((k): DripTech | null =>
      k === "eft" && eft
        ? { key: "eft", practiceId: eft.practiceId, label: "EFT tapping" }
        : k === "sleep" && sleep
          ? { key: "sleep", practiceId: sleep.practiceId, label: "Sleep wind-down" }
          : null,
    )
    .filter((t): t is DripTech => t !== null);

  const cli = client as Record<string, unknown>;
  const breathDays = breathwork && seq.length ? await practiceDaysInWindow(clientDir, "breath", 7) : 0;
  let eftVisible: AppEft | null = null;
  let sleepVisible: AppSleep | null = null;
  let mindBody: ClientAppData["mindBody"] = null;
  const hideIds: string[] = [];
  // frontier: is the prior step established enough to open the next?
  let priorSatisfied = breathwork ? breathDays >= 3 : true;
  let priorLabel = "breathing";
  let priorDone = breathDays;
  let priorNeeded = 3;

  for (const tech of seq) {
    const override = asStr(cli[`mindbody_${tech.key}`]).toLowerCase();
    const unlocked = override === "unlocked" ? true : override === "locked" ? false : priorSatisfied;
    if (unlocked) {
      if (tech.key === "eft") eftVisible = eft;
      else sleepVisible = sleep;
      const days = await practiceDaysInWindow(clientDir, tech.key, 14);
      priorSatisfied = days >= 2;
      priorLabel = tech.key === "eft" ? "tapping" : "your wind-down";
      priorDone = days;
      priorNeeded = 2;
    } else {
      hideIds.push(tech.practiceId);
      if (!mindBody && override !== "locked") {
        mindBody = { nextUp: tech.label, priorLabel, doneCount: priorDone, needed: priorNeeded, locked: true };
      }
      priorSatisfied = false; // everything after a locked step stays locked
    }
  }
  // Drop any locked technique from the daily checklist too — don't surface a
  // to-do the client has no way to do yet.
  const practicesOpen = hideIds.length ? practices.filter((p) => !hideIds.includes(p.id)) : practices;

  // ---- what kind of thing each practice is (practice-kind.ts) --------------
  // Rules leave the daily checklist; weekly items appear on their days; as-
  // needed tools go to the guidance card. The FULL list above still feeds the
  // guided-session matchers (EFT, breathwork, sleep) — this split is display
  // only, so an as-needed EFT practice keeps its player in the Practices tab.
  const rawById = new Map(practices.map((p, i) => [p.id, practiceRaw[i]] as const));
  const todayDowNum = refUTC.getUTCDay();
  // Day of the plan for a phased cadence ("twice a day for 21 days, then twice
  // a week"): 1 on the start day; before the start it reads as the first phase.
  const practiceDayOfPlan = startDate ? Math.floor((todayUTC.getTime() - startDate.getTime()) / 86_400_000) + 1 : 0;
  const practicesVisible: AppPractice[] = [];
  const guidelines: AppGuideline[] = [];
  for (const p of practicesOpen) {
    const raw = rawById.get(p.id) ?? {};
    const guided =
      !!asStr(raw.somatic_practice) ||
      asArr(raw.exercises).length > 0 ||
      somatic.some((sm) => sm.practiceId === p.id) ||
      exerciseSessions.some((ex) => ex.practiceId === p.id);
    const kind = classifyPracticeKind(asStr(raw.name) || p.name, asStr(raw.cadence), {
      override: raw.app_kind,
      guided,
      dayOfPlan: practiceDayOfPlan,
    });
    if (kind.kind === "daily" || kind.kind === "weekly") {
      practicesVisible.push({
        ...p,
        kind: kind.kind,
        part: kind.part,
        // Weekly items not due today stay in the list (the check-in asks about
        // them) but the day view leaves them off.
        dueToday: kind.kind === "daily" || weeklyDueToday(kind, todayDowNum),
        ...(kind.perWeek ? { perWeek: kind.perWeek } : {}),
      });
    } else if (kind.kind === "guideline" || (kind.kind === "as_needed" && !guided)) {
      // A guided as-needed tool (EFT) already has its home and its player on
      // the Practices tab; only the plain ones need the guidance card.
      guidelines.push({ id: p.id, name: p.name, ...(p.details ? { details: p.details } : {}), kind: kind.kind });
    }
  }

  // ---- principles (from the letter's meals note + plan meal_timing) --------
  const principles: { t: string; b: string }[] = [];
  if (mealTiming) {
    principles.push({
      t: "Protein and rhythm at every meal",
      b: mealTiming.replace(/\s+/g, " ").trim(),
    });
  }

  // ---- labs we're watching ---------------------------------------------------
  const recheck = asStr(plan.plan_period_recheck_date);
  const recheckLabel = recheck
    ? new Date(`${recheck}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" })
    : "your recheck";
  const labs = (asArr(plan.lab_orders) as Dict[]).map((l, i) => {
    let name = asStr(l.test);
    name = name.split(/ \(|\+ |, /)[0].trim();
    if (name.length > 30) name = name.slice(0, 28) + "…";
    const due = Number(l.due_in_weeks);
    const dueWeek = Number.isFinite(due) && due > 0 ? Math.round(due) : null;
    // a test never done before is a first test, not a "retest"
    const verb = asStr(l.kind).toLowerCase() === "new" ? "Test" : "Retest";
    const meta = dueWeek ? `${verb} in week ${dueWeek}` : `${verb} around ${recheckLabel}`;
    return { name, meta, dueWeek, tone: i % 3 === 0 ? "ochre" : "forest" };
  });

  // ---- journey ----------------------------------------------------------------
  const coachName = "Shivani Hari";
  const journey: JourneyItem[] = [];
  const ymdOf = (d: Date): string => (Number.isNaN(d.getTime()) ? "" : d.toISOString().slice(0, 10));
  const weekOf = (d: Date): number =>
    startDate ? Math.max(Math.floor((d.getTime() - startDate.getTime()) / 86_400_000 / 7) + 1, 0) : 0;
  if (startDate) {
    journey.push({
      kind: "start",
      week: 0,
      when: fmtDay(startDate),
      date: ymdOf(startDate),
      title: startDate.getTime() > Date.now() ? "Your plan starts" : "Your plan began",
      // A maintenance plan is not "twelve weeks" (Naz, 11 Dec 2026: a 26-week
      // maintenance plan opened with the programme's line).
      note: {
        who: coachName,
        text: plan.is_maintenance === true
          ? "Holding on to what you built, one day at a time. I'm with you."
          : `${totalWeeks === 12 ? "Twelve" : totalWeeks} weeks, one day at a time. I'm with you.`,
      },
    });
  }
  // real plan edits from status_history (skip the initial activation noise)
  for (const ev of asArr(plan.status_history) as Dict[]) {
    const reason = asStr(ev.reason);
    const at = asStr(ev.at);
    if (!reason || !at || /^activated/i.test(reason)) continue;
    const d = new Date(at);
    const clean = reason
      .replace(/\(see quick note[^)]*\)\.?/i, "")
      .replace(/^Quick edit\s*[—-]\s*/i, "")
      .replace(/\s+/g, " ")
      .trim();
    journey.push({
      kind: "update",
      week: weekOf(d),
      when: fmtDay(d),
      date: ymdOf(d),
      title: "Plan updated",
      note: { who: coachName, text: clean },
    });
  }
  // weekly check-in / poll replies from sessions (+ MSQ submissions).
  // Polls and in-app check-ins are collected separately and merged one-per-week
  // below: a client who tapped the WhatsApp poll AND filled the in-app check-in
  // used to put two points on the wellbeing line for the same week — the
  // 5-level in-app rating is the richer signal, so it wins.
  const pollPoints: { wk: number; v: number }[] = [];
  const checkinPoints: { wk: number; v: number }[] = [];
  const msqEntries: AppMsqEntry[] = [];
  // Programme-feedback stages she has already answered (see programme-feedback.ts).
  const feedbackDone = new Set<FeedbackStage>();
  // latest travel flag wins (a later "cancelled" entry clears the window)
  let latestTravel: { from: string; to: string; kind: string; location: string; context: string; cancelled: boolean; at: string; localFoodsRaw: unknown } | null = null;
  try {
    const sessDir = path.join(clientDir, "sessions");
    const names = (await fs.readdir(sessDir)).filter((n) => n.endsWith(".yaml"));
    for (const n of names) {
      const s = await readYamlIfExists(path.join(sessDir, n));
      if (!s) continue;
      const poll = s.poll_response as Dict | undefined;
      const checkin = s.checkin_response as Dict | undefined;
      const msq = s.msq_response as Dict | undefined;
      const travelResp = s.travel_response as Dict | undefined;
      const feedbackResp = s.feedback_response as Dict | undefined;
      if (feedbackResp) {
        const st = asStr(feedbackResp.stage) as FeedbackStage;
        if (FEEDBACK_STAGES.includes(st)) feedbackDone.add(st);
        continue;
      }
      const dateStr = asStr(s.date);
      if (!dateStr) continue;
      if (travelResp) {
        const at = asStr(travelResp.received_at) || dateStr;
        if (!latestTravel || at > latestTravel.at) {
          latestTravel = {
            from: asStr(travelResp.from),
            to: asStr(travelResp.to),
            kind: asStr(travelResp.kind) || "travel",
            location: asStr(travelResp.location),
            localFoodsRaw: travelResp.local_foods,
            context: asStr(travelResp.context),
            cancelled: travelResp.cancelled === true,
            at,
          };
        }
        continue;
      }
      const d = new Date(`${dateStr}T00:00:00Z`);
      if (msq && Number(msq.total) >= 0) {
        msqEntries.push({
          date: dateStr,
          week: Number(msq.week) || weekOf(d),
          total: Number(msq.total) || 0,
          band: asStr(msq.band) || "mild",
          categoryTotals: (msq.category_totals as Record<string, number>) ?? {},
        });
        journey.push({
          kind: "checkin",
          week: weekOf(d),
          when: fmtDay(d),
          date: ymdOf(d),
          title: "Symptom check",
          summary: `You scored ${Number(msq.total) || 0} — every retake shows the trend.`,
        });
        continue;
      }
      if (poll) {
        const score = asStr(poll.score);
        const raw = asStr(poll.raw_text);
        const v = score === "good" ? 4 : score === "partial" ? 3 : 2;
        pollPoints.push({ wk: weekOf(d), v: v * 20 });
        journey.push({
          kind: "checkin",
          week: weekOf(d),
          when: fmtDay(d),
          date: ymdOf(d),
          title: "Weekly check-in",
          summary: raw ? `You replied: “${raw}”` : "You checked in over WhatsApp.",
        });
      } else if (checkin) {
        const rating = Number(checkin.rating) || 0;
        if (rating > 0) checkinPoints.push({ wk: weekOf(d), v: rating * 20 });
        journey.push({
          kind: "checkin",
          week: weekOf(d),
          when: fmtDay(d),
          date: ymdOf(d),
          title: "Weekly check-in",
          summary: asStr(checkin.feel) || `You rated the week ${rating} of 5.`,
        });
      }
    }
  } catch {
    /* no sessions dir */
  }
  journey.sort((a, b) => b.week - a.week || (a.kind === "start" ? 1 : -1));
  msqEntries.sort((a, b) => a.date.localeCompare(b.date));

  // ---- symptom score (only from real check-ins; null until ≥2 points) --------
  // One point per week: the in-app check-in supersedes a poll tap for the same
  // week rather than sitting next to it as a second dot.
  const checkinWeeks = new Set(checkinPoints.map((p) => p.wk));
  const sessionPoints = [...checkinPoints, ...pollPoints.filter((p) => !checkinWeeks.has(p.wk))];
  sessionPoints.sort((a, b) => a.wk - b.wk);
  const symptomScore =
    sessionPoints.length >= 2
      ? {
          goodAt: 70,
          points: sessionPoints,
          deltaLabel:
            sessionPoints[sessionPoints.length - 1].v - sessionPoints[0].v >= 0
              ? `+${sessionPoints[sessionPoints.length - 1].v - sessionPoints[0].v} since start`
              : `${sessionPoints[sessionPoints.length - 1].v - sessionPoints[0].v} since start`,
          next: "Updates at your weekly check-in",
          caption: "Built from your weekly check-ins — how you feel is the proof of progress.",
        }
      : null;

  // ---- travel window (client-flagged from the app) ---------------------------
  // Active when today ∈ [from, to] and the latest flag isn't a cancellation.
  // Window shown a touch early (from − 2d) so the client sees the travel
  // card while packing; expires silently the day after return.
  let travel: ClientAppData["travel"] = null;
  const travelTodayYmd = new Date().toISOString().slice(0, 10);
  const travelSoonYmd = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
  if (latestTravel && !latestTravel.cancelled && latestTravel.from && latestTravel.to) {
    if (latestTravel.from <= travelSoonYmd && travelTodayYmd <= latestTravel.to) {
      const tkind = latestTravel.kind;
      travel = {
        from: latestTravel.from,
        to: latestTravel.to,
        kind:
          tkind === "festival" || tkind === "illness" ? tkind : "travel",
        location: latestTravel.location,
        context: latestTravel.context,
        active: latestTravel.from <= travelTodayYmd,
        ...(weightLossEnabled ? { holdNotLose: true } : {}),
      };
    }
  }
  // Fallback: COACH-set travel/illness/festival from weight_loss.week_overrides
  // (the Communicate travel panel). The client-flagged travel_response above
  // wins; this ensures a coach-entered trip drives the card too — the gap that
  // left Dhanishta's app blank during her Australia holiday (2026-07-05).
  if (!travel && travelOverrides?.length) {
    const active = travelOverrides
      .filter((o) => !o.cancelled && o.date_from && o.date_to)
      .map((o) => ({
        from: String(o.date_from).slice(0, 10),
        to: String(o.date_to).slice(0, 10),
        context: o.context ?? "travel",
        location: o.location ?? "",
      }))
      .filter((o) => o.from <= travelSoonYmd && travelTodayYmd <= o.to)
      // latest-returning active window wins if several overlap
      .sort((a, b) => (a.to < b.to ? 1 : a.to > b.to ? -1 : 0))[0];
    if (active) {
      const ctx = active.context;
      travel = {
        from: active.from,
        to: active.to,
        kind: ctx === "festival" || ctx === "illness" ? ctx : "travel",
        location: active.location,
        context: ctx,
        active: active.from <= travelTodayYmd,
        ...(weightLossEnabled ? { holdNotLose: true } : {}),
      };
    }
  }

  // ---- lab checkpoints ---------------------------------------------------------
  const baseline = (plan.baseline_snapshot as Dict) ?? {};
  const baseMarkers = asArr(baseline.lab_markers) as Dict[];
  const pickMarker = (frag: string) =>
    baseMarkers.find((m) => asStr(m.marker_name).toLowerCase().includes(frag));
  const homo = pickMarker("homocysteine");
  const tsh = pickMarker("tsh");
  const baselineVal = [homo, tsh]
    .filter(Boolean)
    .map((m) => `${asStr(m!.marker_name).split(" ")[0]} ${m!.value}`)
    .join(" · ");
  const recheckWeek = startDate && recheck
    ? // the same week count as every other "Week N" (floor + 1): a round() put the recheck a week early
      Math.max(Math.floor((new Date(`${recheck}T00:00:00Z`).getTime() - startDate.getTime()) / 86_400_000 / 7) + 1, 1)
    : 8;
  const labCheckpoints = {
    note: "Bloods are only occasional — we confirm the picture at these points.",
    list: buildLabCheckpoints({
      orders: labs.map((l) => ({ name: l.name, dueWeek: l.dueWeek })),
      recheckWeek,
      totalWeeks,
      week,
      baselineVal,
    }),
  };

  // ---- plan reference (plate, tiers, oils, cooking) ----------------------------
  const addList = asStrArr(nutrition.add);
  const reduceList = asStrArr(nutrition.reduce);
  const addShort = addList.map(shortFoodName);
  const reduceShort = reduceList.map(shortFoodName);
  const dietPref = asStr(client.dietary_preference);
  const clientAvoid = clientSafeFoods(
    asStr(client.foods_to_avoid)
      .split(/[,\n]/)
      .map((s) => s.trim())
      .filter(Boolean),
  );
  const nonNeg = clientSafeFood(asStr(client.non_negotiables).trim());

  // ---- travel local foods — render cascade ----------------------------------
  // Attached after dietPref/clientAvoid exist.
  //   A/B: a guide cached on the flag (pre-authored by coach, or copilot)
  //        wins — it's tailored to this exact destination + client.
  //   C:   else the curated dataset, gated to this client's plan.
  //   null: no match → card shows generic rules + a "Get foods" button (B).
  if (travel) {
    const cached = coerceGuide(latestTravel?.localFoodsRaw);
    travel.localFoods =
      cached ??
      (await resolveTravelGuide({
        kind: travel.kind,
        location: travel.location,
        dietPref,
        avoidTerms: [...clientAvoid, ...asStrArr(client.known_allergies)],
      }));
  }

  const pickAdds = (re: RegExp, max: number): string[] =>
    addShort.filter((s) => re.test(s)).slice(0, max);
  const vegExamples = pickAdds(/greens|palak|methi|amaranth|gourd|lauki|bhindi|veget/i, 6);
  const proteinExamples = pickAdds(/egg|dal|moong|curd|paneer|seed|legume/i, 6);
  const carbExamples = pickAdds(/ragi|millet|jowar|bajra/i, 5);
  // The plate's fats and ferments follow the client's dairy reaction
  // (dairy-reaction.ts), never a fixed "curd and ghee": a milk-protein-allergic
  // client was told to "cook in ghee" and eat curd daily (cl-t03, 7 Dec 2026).
  // Lactose intolerance keeps curd and ghee; an allergy or `unsure` drops curd,
  // and ghee goes unless the record says it is tolerated.
  const plateDairy = resolveDairy(client as DairyClient);
  const plateNoDairy = treatsAsAllergy(plateDairy);
  const plateGheeOk = !plateDairy || plateDairy.gheeOk;
  const fatExamples = pickAdds(/ghee|coconut|walnut|flax|sesame|seed/i, 6).filter((s) => plateGheeOk || !/ghee/i.test(s));
  const fermentExamples = pickAdds(/curd|dahi|buttermilk|ferment/i, 4).filter(
    (s) => !plateNoDairy || !/curd|dahi|buttermilk|yogh?urt|lassi|chaas/i.test(s),
  );

  const plate: PlateItem[] = [
    {
      key: "veg",
      label: "Vegetables",
      portion: "Half your plate",
      pct: 50,
      tone: "forest",
      examples: vegExamples.length ? vegExamples : ["Leafy greens", "Seasonal sabzi", "Salad vegetables"],
      note: "Cooked or raw, the more colour the better. Half of every plate, every meal.",
    },
    {
      key: "protein",
      label: "Protein",
      portion: "A quarter",
      pct: 25,
      tone: "ochre",
      examples: proteinExamples.length ? proteinExamples : ["Dal & legumes", "Curd", "Paneer"],
      note: `A palm-sized portion at every meal keeps energy even${dietPref ? ` — built around your ${dietPref} diet` : ""}.`,
    },
    {
      key: "carb",
      label: "Smart carbs",
      portion: "A quarter",
      pct: 25,
      tone: "sand",
      examples: carbExamples.length ? carbExamples : ["Millets", "Whole grains"],
      note: "Millets over refined grains — same comfort, steadier blood sugar.",
    },
  ];
  const accents: PlateItem[] = [
    {
      key: "fats",
      label: "Healthy fats",
      portion: "A thumb",
      pct: 0,
      tone: "gold",
      icon: "droplet",
      examples: fatExamples.length ? fatExamples : plateGheeOk ? ["Ghee", "Nuts", "Seeds"] : ["Cold-pressed oil", "Nuts", "Seeds"],
      note: `About a thumb-sized amount per meal — cook in ${plateGheeOk ? "ghee or cold-pressed oil" : "cold-pressed oil"}. Fats help you absorb vitamins and stay full.`,
    },
    {
      key: "ferments",
      label: "Fermented",
      portion: "A spoon",
      pct: 0,
      tone: "clay",
      icon: "leaf",
      examples: fermentExamples.length ? fermentExamples : plateNoDairy ? ["Idli / dosa", "Kanji"] : ["Curd / dahi", "Buttermilk"],
      note: plateNoDairy
        ? "A fermented food most days, like idli, dosa or a little kanji, feeds the good bacteria in your gut."
        : "A small katori of curd or a glass of buttermilk most days feeds the good bacteria in your gut.",
    },
  ];

  const seedOilItem = reduceList.find((r) => /seed oils|sunflower|soybean|canola/i.test(r));
  const oils = {
    use: ["Ghee", "Cold-pressed coconut", "Cold-pressed groundnut", "Mustard oil"].filter((o) => plateGheeOk || o !== "Ghee"),
    avoid: ["Refined sunflower", "Refined soybean", "Canola", "Vanaspati / margarine"],
    note: seedOilItem
      ? seedOilItem.split(":").slice(1).join(":").trim() || firstSentence(seedOilItem)
      : `Cook in ${plateGheeOk ? "ghee or cold-pressed oils" : "cold-pressed oils"}, which hold up to heat. Refined seed oils oxidise when heated and quietly nudge inflammation.`,
  };

  const sometimes: string[] = [];
  if (nonNeg) sometimes.push(`${nonNeg} — after food, not before`);
  const chaiItem = reduceList.find((r) => /chai|coffee|tea/i.test(r));
  if (chaiItem && !sometimes.some((s) => /tea|chai/i.test(s))) sometimes.push("Chai — up to 2 cups, after food");
  sometimes.push("Jaggery — a little, in cooking", "Seasonal fruit — whole, not juiced");

  const foods = {
    eat: addShort,
    sometimes,
    avoid: [...reduceShort.filter((s) => !/chai|coffee/i.test(s)), ...clientAvoid],
  };
  const avoidWhy =
    "These spike blood sugar, disturb sleep, or push blood pressure and inflammation the wrong way — working against the calm and energy we're building. Not forever; we revisit as you progress.";

  // cooking adjustment cards from the catalogue
  const cooking: { t: string; b: string; links?: { label: string; url: string }[] }[] = [];
  for (const slug of asStrArr(nutrition.cooking_adjustments)) {
    const d = await readYamlIfExists(path.join(getCataloguePath(), "cooking_adjustments", `${slug}.yaml`));
    if (!d) continue;
    const how = asStr(d.how_to_use).replace(/\s+/g, " ").trim();
    const summ = asStr(d.summary).replace(/\s+/g, " ").trim();
    // "Where to buy" for a swap that needs a product (a potassium salt, roselle,
    // natural cocoa). Only http(s) links reach the client.
    const links = (Array.isArray(d.buy_links) ? d.buy_links : [])
      .map((l: unknown) => (l && typeof l === "object" ? (l as Record<string, unknown>) : {}))
      .map((l) => ({ label: asStr(l.label), url: asStr(l.url) }))
      .filter((l) => l.label && /^https?:\/\//.test(l.url));
    cooking.push({
      t: asStr(d.display_name) || humanize(slug),
      b: firstSentence(how || summ) + (how && summ ? " " + firstSentence(summ) : ""),
      ...(links.length ? { links } : {}),
    });
  }

  // ---- phases ribbon: standard three arcs over the plan length --------------
  // A CONTINUING plan (`supersedes` set) must NOT restart at "Foundation" —
  // that client already did the foundation. Nidhi Jain hit this on day 1 of
  // her phase 3: "Week 1 — you're in the Foundation phase now. Calming the
  // system and building a steady daily rhythm", said to someone twelve weeks
  // in who had already halved her HbA1c. Same three arcs, worded as the
  // continuation it is. Names are chosen to read naturally in `coachLine`
  // ("you're in the X phase now").
  const continuedPlan = tenure.continued;
  let ribbon: { name: string; weeks: string; note: string }[] = [];
  {
    const tw = Math.max(totalWeeks || 12, 3);
    const a = Math.ceil(tw / 3);
    const spans = [`Weeks 1–${a}`, `Weeks ${a + 1}–${a * 2}`, `Weeks ${a * 2 + 1}–${tw}`];
    ribbon = phaseArcs(continuedPlan).map((arc, i) => ({ ...arc, weeks: spans[i] }));
  }
  const ribbonIdx = ribbon.findIndex((r) => {
    const m = r.weeks.match(/(\d+)–(\d+)/);
    return m && week >= parseInt(m[1], 10) && week <= parseInt(m[2], 10);
  });

  // ---- lessons (education modules — already client-voiced) --------------------
  const LESSON_TITLES: Record<string, string> = {
    "cortisol-steal": "Cortisol steal — where your energy went",
    "methylation-cycle-dysfunction": "Homocysteine & your active B-vitamins",
    "hpa-axis-dysregulation": "Your stress system, explained",
    "ambivalence-in-coaching": "When past attempts felt futile",
    "gut-brain-axis": "Your gut makes your mood",
  };
  const lessons: AppLesson[] = (asArr(plan.education) as Dict[]).map((e, i) => {
    const slug = asStr(e.target_slug);
    const body = asStr(e.client_facing_summary);
    const mins = Math.max(1, Math.round(body.split(/\s+/).length / 180));
    return {
      id: `l${i}`,
      title: LESSON_TITLES[slug] ?? humanize(slug),
      kind: "read",
      mins: `${mins} min read`,
      summary: firstSentence(body).slice(0, 110),
      body,
    };
  });

  // ---- resources (assembled from real plan content) ----------------------------
  const resources: AppResource[] = [];
  const windDownBits = lifestyle
    .filter((p) => /sleep|screen|journal|breathing|golden milk/i.test(asStr(p.name)))
    .map((p) => `• ${asStr(p.name)}${asStr(p.details) ? ` — ${firstSentence(asStr(p.details))}` : ""}`);
  if (windDownBits.length) {
    resources.push({
      id: "r-winddown",
      title: "Your evening wind-down",
      kind: "Cheat-sheet",
      icon: "doc",
      desc: "The simple sequence that sets up deep sleep.",
      body: `FROM 9 PM\n${windDownBits.join("\n")}\n\nConsistency is what matters — same wind-down, most nights. Your sleep rebuilds itself around the rhythm.`,
    });
  }
  const breathPractice = lifestyle.find((p) => /4-7-8|breathing/i.test(asStr(p.name)));
  if (breathPractice && asStr(breathPractice.details)) {
    // The card names the breath the plan prescribes. It used to say "4-7-8"
    // for every breathing practice, so a client told to breathe in 4 / out 6
    // got a 4-7-8 card beside it (cl-911, 7 Dec 2026).
    resources.push({
      id: "r-breath",
      title: `${breathTitle(`${asStr(breathPractice.name)} ${asStr(breathPractice.details)}`)} — the script`,
      kind: "Practice",
      icon: "breath",
      desc: "The breath that switches on “rest and digest”.",
      body: asStr(breathPractice.details),
    });
  }
  if (labs.length) {
    resources.push({
      id: "r-labs",
      title: "Your lab order list",
      kind: "Lab form",
      icon: "clock",
      desc: `What to ask your lab to run before ${recheckLabel}.`,
      body:
        `Take this to your lab before your retest:\n\n` +
        (asArr(plan.lab_orders) as Dict[]).map((l) => `• ${asStr(l.test)}`).join("\n") +
        `\n\nMorning, fasting, and before your morning supplements. Share the report on WhatsApp and your coach will read it before your session.`,
    });
  }
  if (recipePack.length) {
    resources.push({
      id: "r-recipes",
      title: "Your full recipe pack",
      kind: "Recipes",
      icon: "leaf",
      desc: "Every dish in your meal plan — ingredients and method, right here.",
      // No body / no url: DocOverlay renders the pack IN-APP from
      // data.recipePack (letters are retiring — nothing links out).
      body: "",
    });
  }
  // Handouts the coach attached to the plan (same list the WhatsApp drip
  // sends) — each opens its full printable page.
  for (const h of await loadPlanHandouts(plan.attached_resources)) {
    resources.push({
      id: `r-handout-${h.slug}`,
      title: h.title,
      kind: "Handout",
      icon: "doc",
      desc: h.desc || "A guide from your coach — tap to read.",
      body: `${h.desc ? `${h.desc}\n\n` : ""}Tap Open for the full guide — you can print it or share it from there.`,
      url: h.url,
    });
  }
  // (no separate supplement-order resource — each supplement on the Plan tab
  // already carries its own Reorder link; a second page was just noise)

  // ---- co-pilot canned chips (templated from real plan data) -------------------
  const dinner = meals.find((m) => m.slot.toLowerCase().includes("dinner"));
  // Swaps are screened against the client's avoid list here too: the chip
  // quotes them as "good swaps from your plan", and a gluten-free client was
  // offered a wrap and a pizza (cl-022, 11 Dec 2026).
  const swapSafe = buildAvoidFilter(asStr(client.foods_to_avoid)).safe;
  const dinnerSwaps = (dinner ? mealExtra[dinner.slot]?.swaps ?? [] : []).filter((s) =>
    swapSafe({ title: s.name, ingredients: [s.name] }),
  );
  const snackRow = table?.rows.find((r) => /evening/i.test(r.slot));
  const snackOptions = [...new Set(snackRow?.cells ?? [])].slice(0, 3);
  const methylLesson = lessons.find((l) => /homocysteine|b-vitamins/i.test(l.title));
  const aiSuggested: { q: string; a: string }[] = [];
  if (dinner && dinnerSwaps.length) {
    aiSuggested.push({
      q: "Can I swap tonight’s dinner?",
      a: `Yes — keep the shape of the plate: vegetables, a protein and a millet. Tonight is ${dinner.components.map((c) => c.title).join(", ").toLowerCase()}. Good swaps from your plan: ${dinnerSwaps.slice(0, 2).map((s) => s.name.toLowerCase()).join(", or ")}. Try to finish by about 7:45.`,
    });
  }
  aiSuggested.push({
    q: "I forgot my morning supplements — what now?",
    a: "No harm done. If it's still before lunch, take them now with a little food. If it's later, just skip today and carry on tomorrow — never double up. Consistency over the weeks matters far more than any single dose.",
  });
  if (methylLesson) {
    aiSuggested.push({
      q: "Why am I taking active B6 and methylfolate?",
      a: firstSentence(methylLesson.body) + " " + (methylLesson.body.split(". ").slice(1, 3).join(". ") || ""),
    });
  }
  if (snackOptions.length) {
    aiSuggested.push({
      q: "What can I snack on if I’m still hungry?",
      a: `Reach for the snacks on your plan: ${snackOptions.map((s) => s.toLowerCase()).join("; ")}. Pairing protein with fibre keeps your energy even and avoids an afternoon dip.`,
    });
  }

  // ---- identity / dosha ----------------------------------------------------------
  const displayName = asStr(client.display_name) || clientId;
  const firstName = displayName.split(" ")[0];

  // program label from the client's goals
  const goals = asStrArr(client.goals).join(" ").toLowerCase();
  const programBits: string[] = [];
  if (/anxiet|calm|stress|feel better/.test(goals)) programBits.push("Calm");
  if (/sleep/.test(goals)) programBits.push("sleep");
  if (/energy/.test(goals)) programBits.push("energy");
  if (/pressure|bp/.test(goals) && programBits.length < 3) programBits.push("heart");
  // Oxford-style join: 1 → "Calm reset"; 2 → "Calm & sleep reset";
  // 3 → "Calm, sleep & energy reset". (Old slice(1,-1) form emitted a stray
  // ", " on exactly-2 goals → "Calm,  & sleep reset".)
  // A later phase is not a "reset" — calling it one erases the work behind
  // her. programmeLabel() keeps the goal-derived wording for a first plan and
  // switches to "Phase N · your next 12 weeks" once she is continuing.
  const goalsLabel =
    programBits.length === 0
      ? undefined
      : programBits.length === 1
        ? programBits[0]
        : `${programBits.slice(0, -1).join(", ")} & ${programBits[programBits.length - 1]}`;
  const program = programmeLabel(
    totalWeeks,
    tenure.phaseNumber,
    tenure.continued,
    goalsLabel,
  );

  const arcNow = ribbonIdx >= 0 ? ribbon[ribbonIdx] : undefined;
  const coachLine = arcNow
    ? `Week ${week} — you're in the ${arcNow.name} phase now. ${arcNow.note} Keep going.`
    : `Week ${week} of ${totalWeeks} — steady, one day at a time. Keep going.`;

  const startLabel = startDate
    ? startDate.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })
    : "";

  const intake = asStr(client.intake_date);
  const member = intake
    ? `Since ${new Date(`${intake}T00:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" })}`
    : "";
  const initials = displayName
    .split(/\s+/)
    .map((w) => w[0])
    .slice(0, 2)
    .join("")
    .toUpperCase();

  // Avatar: expose a token-scoped photo URL when ANY avatar file exists on
  // disk — the client's own in-app photo (_app_photo.*) or the coach/intake
  // photo (photo.*). The GET route prefers the in-app override. null → the app
  // renders initials. (The coach dashboard only ever reads photo.*, so an
  // in-app photo never flows back to the coach record.)
  const photoDir = path.join(getPlansRoot(), "clients", clientId);
  let hasAvatar = false;
  for (const f of [
    "_app_photo.jpg", "_app_photo.jpeg", "_app_photo.png", "_app_photo.webp",
    "photo.jpg", "photo.jpeg", "photo.png", "photo.webp",
  ]) {
    try {
      await fs.access(path.join(photoDir, f));
      hasAvatar = true;
      break;
    } catch {
      /* keep probing */
    }
  }
  const photoUrl = hasAvatar ? `/api/app-photo/${token}` : null;

  // Reminders are DERIVED from this client's live plan (supplement timings +
  // check-in cadence), capped at 3, then overlaid with the client's saved
  // on/off + pinned-time overrides. Republishing the plan regenerates them.
  const reminders = effectiveReminders(
    deriveReminders(plan, client, {
      lastMsqDate: msqEntries.length ? msqEntries[msqEntries.length - 1].date : null,
      // The client's own day — the diary reminders exist only on diary days.
      todayIso: tzTodayYmd(appTz),
      // Resolved through the shared source so the app can never offer a switch
      // for a push the cron does not send.
      remedies: await remediesForReminders(plan),
    }),
    (await readOverrides(clientId)).overrides,
  );

  // Food diary — only while the coach's diary is running on the client's day.
  // The view gets the client record for her diet / allergies (the end-of-diary
  // swap) and the gentle rule; grams are computed ONLY when the coach switched
  // them on and the client is not a gentle one (diaryDisplay).
  const bpAsk = parseBpTracking(client.bp_tracking);
  const bp: ClientBpView = {
    tracking: bpAsk && bpPhase(bpAsk, tzTodayYmd(appTz)) !== "finished" ? { start: bpAsk.start, days: bpAsk.days } : null,
    readings: loadBp(clientId).slice(-60),
  };
  const qnAsk = openAsk(parseAsk(client.questionnaire_ask), loadResults(clientId));
  const diaryCfg = parseDiaryConfig(client.food_diary);
  let foodDiary: ClientDiaryView | null = null;
  if (diaryCfg) {
    const folded = loadDiary(clientId, diaryCfg);
    const gramsOn = diaryDisplay(diaryCfg, diaryGentle(client)).grams;
    foodDiary = clientDiaryView(diaryCfg, folded, tzTodayYmd(appTz), {
      client,
      gramsByDate: gramsOn ? gramsByDate(diaryEstimate(diaryCfg, folded.entries, client, null)) : undefined,
    });
  }

  const faq = [
    {
      q: "What if I miss a dose?",
      a: "No harm done — just carry on with the next one. Skip a missed dose rather than doubling up. Consistency over weeks matters far more than any single day.",
    },
    {
      q: "Can I swap a meal?",
      a: "Yes. Keep the shape of the plate — vegetables, a protein and a millet — and you can swap the specific dish. Your plan's same-slot dishes are always safe swaps. When unsure, message your coach a photo.",
    },
    {
      q: "Do I need to be online?",
      a: "Your plan loads from the coach's records, so opening the app needs a connection — but your daily ticks are saved on your phone either way. Messaging your coach happens on WhatsApp.",
    },
    {
      q: "Who sees what I log?",
      a: "Your weekly check-in goes to your coach. Daily ticks (supplements, practices, movement) stay on your phone to keep you on rhythm — share anything you like at check-in.",
    },
  ];

  const nextContact = asStr(client.next_contact_date);
  const nextSession = nextContact
    ? new Date(`${nextContact}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" })
    : null;

  // ---- plan focus + dietary flags (Plan-tab header) --------------------------
  // Plain-language "what this plan is, and why you're on it". Built only from
  // on-file conditions + the eating pattern — never invented.
  // Condition label → clean client-facing name. Drop the "(confirmed: …)"
  // parentheticals AND the lab-value / detail clause after a dash
  // ("Type 2 diabetes — HbA1c 6.6%" → "Type 2 diabetes") so the why-line reads
  // as a plain list of conditions, not a wall of numbers.
  const cleanCondition = (c: string): string =>
    c
      .replace(/\([^)]*\)/g, "")
      .split(/\s+[—–]\s+|\s+-\s+/)[0] // strip the lab/detail tail after a dash
      .replace(/\s*\/\s*/g, " / ")
      .replace(/\s{2,}/g, " ")
      .trim();
  // Lowercase for mid-sentence flow but keep acronyms intact (NAFLD, GERD, PCOS)
  // — never "nafld" / "gerd".
  const softLower = (s: string): string =>
    s
      .split(/\s+/)
      .map((w) => (/^[A-Z0-9/&-]{2,}$/.test(w) || /[a-z][A-Z]/.test(w) ? w : w.toLowerCase()))
      .join(" ");
  const joinAnd = (a: string[]): string =>
    a.length <= 1
      ? a[0] ?? ""
      : a.length === 2
        ? `${a[0]} and ${a[1]}`
        : `${a.slice(0, -1).join(", ")} and ${a[a.length - 1]}`;
  const focusConditions = concernConditions(client)
    .map(cleanCondition)
    .filter(Boolean)
    // life-stage labels aren't therapeutic targets — keep them out of the "why"
    .filter((c) => !/^(post|peri)?menopaus|menstruat|pregnan|lactat/i.test(c))
    .slice(0, 4);
  // pattern label: take the clause before the em/en-dash AND before the
  // first comma (NOT before a hyphen — that breaks "Anti-inflammatory").
  const patternShort = (asStr(nutrition.pattern).split(/[—–]/)[0].split(",")[0] || "whole-food")
    .trim()
    .toLowerCase()
    .replace(/\s*\+\s*/g, " and ");
  const patternArticle = /^[aeiou]/.test(patternShort) ? "an" : "a";
  const focusList = focusConditions.slice(0, 3).map(softLower);
  const focusWhy =
    (focusList.length
      ? `This plan focuses on what's on your file — ${joinAnd(focusList)}. `
      : "") +
    `You'll work through ${patternArticle} ${patternShort} way of eating, the supplements your coach chose for you, and a few daily practices — each piece picked for your body, not a generic template.`;

  // Ayurvedic assessment (only clients on the Ayurveda track have one) + a
  // short client-friendly line on how the plan works with it. Pulled straight
  // from the client's quiz-derived constitution + the plan's ayurveda block.
  const ayurConstitution = prakrutiLabel.replace(/\s*\([^)]*\)\s*$/, "").trim();
  const ayurBalance = firstSentence(asStr(ayur.balancing_focus).replace(/\s+/g, " ")).trim();
  const ayurDiet = firstSentence(asStr(ayur.dietary_guidance).replace(/\s+/g, " ")).trim();
  const ayurHow = [ayurBalance, ayurDiet].filter(Boolean).join(" ");
  const focusAyurveda =
    (client.ayurveda_enabled === true || ayurConstitution) && ayurConstitution
      ? {
          constitution: ayurConstitution,
          imbalance: asStr(ayurAssessment.vikruti_label).replace(/\s+/g, " ").trim() || undefined,
          how:
            ayurHow ||
            `Your meals and routine are shaped to bring ${ayurConstitution} back into balance.`,
        }
      : null;

  // Dietary highlights → chips. NO hallucination: a food is only flagged as
  // "free" when the plan ELIMINATES it (replace/swap/instead, with no
  // "reduce to N/day" qualifier), or it's a declared preference / allergy /
  // exclusionary protocol. "Reduce cow's milk to 1 cup/day" is NOT dairy-free.
  const dietPrefLc = dietPref.toLowerCase();
  const allergiesLc = asStrArr(client.known_allergies).join(" ").toLowerCase();
  const curatedAvoidLc = clientAvoid.join(" ").toLowerCase(); // foods_to_avoid = curated eliminations
  const protocolsText = asStrArr(plan.attached_protocols).join(" ").toLowerCase();
  const eliminatedText = [...asStrArr(nutrition.reduce), ...asStrArr(nutrition.avoid)]
    .filter((e) => {
      const lc = e.toLowerCase();
      const isFull = /\b(replace|swap|instead of|switch to|eliminate|cut out|remove|drop)\b/.test(lc);
      const isPartial = /\b(reduce to|limit to|in excess|in moderation|moderate|large quantit|occasional|small amount|1[-–]?2?\s*(cup|tsp|tbsp|serving)|per day|\/day|a day)\b/.test(lc);
      return isFull && !isPartial;
    })
    .join(" ")
    .toLowerCase();
  const findRes = (...kw: string[]): string | undefined =>
    resources.find((res) => kw.some((k) => `${res.title} ${res.desc}`.toLowerCase().includes(k)))?.id;
  const flags: { label: string; detail: string; resourceId?: string }[] = [];
  const isVegan = /vegan/.test(dietPrefLc);
  // Milk-protein allergy vs lactose intolerance (dairy-reaction.ts). A
  // lactose-intolerant client is NOT dairy-free — curd, paneer and ghee stay —
  // so they get their own chip, and a "milk" in their allergies doesn't flip
  // the dairy-free one. Only the plan eliminating dairy still does.
  const dairyStatus = resolveDairy(client as DairyClient);
  const lactoseOnly = dairyStatus?.kind === "lactose_intolerance";
  const dairyFree =
    !isVegan &&
    (/dairy.?free/.test(dietPrefLc) ||
      (!lactoseOnly && /dairy|lactose|casein|\bmilk\b/.test(allergiesLc)) ||
      (!lactoseOnly && /\bdairy\b|lactose|casein/.test(curatedAvoidLc)) ||
      treatsAsAllergy(dairyStatus) ||
      /\bdairy\b|lactose|casein|\bmilk\b|paneer|curd/.test(eliminatedText));
  if (isVegan) {
    flags.push({ label: "Vegan", detail: "Fully plant-based — your plan keeps B12, iron and omega-3 covered so nothing slips.", resourceId: findRes("vegan", "b12", "iron") });
  } else if (isVegetarianPref(dietPrefLc)) {
    flags.push({
      label: "Vegetarian",
      detail: dairyFree
        ? "Plant protein at every meal — dals, legumes, tofu and seeds keep it complete."
        : "Plant protein at every meal — dals, paneer, curd and seeds keep it complete.",
    });
  } else if (isNonVegPref(dietPrefLc)) {
    flags.push({ label: "Non-vegetarian", detail: "Lean fish, eggs and poultry are in — paired with plenty of plants and fibre." });
  }
  if (/jain/.test(dietPrefLc)) {
    flags.push({ label: "Jain — no root vegetables", detail: "No onion, garlic, potato or other underground vegetables. Every recipe in your plan already respects this." });
  }
  if (/egg/.test(dietPrefLc) && !/no egg|egg.?free/.test(dietPrefLc)) {
    flags.push({ label: "Eggetarian", detail: "Eggs are in — a clean, complete protein you can lean on." });
  }
  const glutenFree =
    /gluten.?free/.test(dietPrefLc) ||
    /gluten|wheat|celiac|coeliac/.test(allergiesLc) ||
    /\bgluten\b|\bwheat\b|maida/.test(curatedAvoidLc) ||
    /\bgluten\b|\bwheat\b|maida/.test(eliminatedText) ||
    /aip|autoimmune.?paleo/.test(protocolsText);
  if (glutenFree) {
    flags.push({
      label: "Gluten-free",
      detail: "Watch the hidden sources — hing/asafoetida blends, sauces, masala mixes and processed snacks often carry wheat.",
      resourceId: findRes("gluten"),
    });
  }
  if (!isVegan && !dairyFree && lactoseOnly) {
    flags.push({ label: "Lactose-free", detail: "Swap ordinary milk for lactose-free milk — curd, paneer, buttermilk and ghee are all fine.", resourceId: findRes("dairy", "lactose") });
  }
  if (dairyFree) {
    flags.push({ label: "Dairy-free", detail: "No milk, curd or paneer — your calcium and protein come from other sources in the plan.", resourceId: findRes("dairy", "calcium") });
  }
  if (/low.?fodmap/.test(`${protocolsText} ${dietPrefLc}`)) {
    flags.push({ label: "Low-FODMAP (gut reset)", detail: "A short, structured reduction of fermentable carbs to calm the gut — reintroduced step by step.", resourceId: findRes("fodmap") });
  }
  if (/\bonion|\bgarlic/.test(curatedAvoidLc) && !/jain/.test(dietPrefLc)) {
    flags.push({ label: "No onion / garlic", detail: "Left out per your preference — flavour comes from ginger, herbs and hing-free spice blends." });
  }

  const planUpdatedAt = extractPublishedAt(plan);
  const clientUpdateNote = typeof plan.client_update_note === "string" && plan.client_update_note.trim()
    ? plan.client_update_note.trim()
    : null;

  // ---- body composition (read-only height/age + editable weight/waist/hip) --
  //
  // Goes through the SAME canonical union reader the coach dashboard uses
  // (collectMeasurementSnapshots / latestMeasurements) instead of reading
  // client.health_snapshots or the flat client.measurements block directly.
  // Landmine this fixes: weight/BP/waist live in three stores that don't
  // sync (health_snapshots from the app + labs, measurements_log from the
  // coach's own "Log entry" editor, and the flat intake block) — a value
  // last touched by a DIFFERENT source than the most recent entry must
  // still surface here, not silently disappear because it wasn't repeated
  // on that same date.
  const num = (v: unknown): number | null => {
    const n = typeof v === "number" ? v : typeof v === "string" ? parseFloat(v) : NaN;
    return Number.isFinite(n) && n > 0 ? n : null;
  };
  const meas = (client.measurements as Dict) || {};
  const measurementsLike = client as Parameters<typeof collectMeasurementSnapshots>[0];
  // mood is a sibling of `measurements` on a health_snapshot entry (a daily
  // energy tap, not a body measurement — see save-app-body.py), so it isn't
  // carried by the shared union reader; build a small date lookup directly.
  const moodByDate = new Map<string, number>();
  for (const s of asArr(client.health_snapshots) as Dict[]) {
    const d = asStr(s.date);
    const m = num(s.mood_score);
    if (d && m != null) moodByDate.set(d, m);
  }
  // height: prefer the dashboard measurement, else the most recent snapshot
  let bodyHeight = num(meas.height_cm);
  const bodyHistory = collectMeasurementSnapshots(measurementsLike)
    .map((s) => ({
      date: s.date,
      weightKg: s.measurements.weight_kg ?? null,
      waistCm: s.measurements.waist_cm ?? null,
      hipCm: s.measurements.hip_cm ?? null,
      heightCm: s.measurements.height_cm ?? null,
      bpSystolic: s.measurements.bp_systolic ?? null,
      bpDiastolic: s.measurements.bp_diastolic ?? null,
      moodScore: moodByDate.get(s.date) ?? null,
    }))
    .filter(
      (e) =>
        e.weightKg != null || e.waistCm != null || e.hipCm != null || e.bpSystolic != null || e.moodScore != null,
    );
  // collectMeasurementSnapshots() already returns ascending-by-date, one
  // merged entry per date across all three stores.
  if (bodyHeight == null) {
    const withH = bodyHistory.filter((e) => e.heightCm != null);
    if (withH.length) bodyHeight = withH[withH.length - 1].heightCm;
  }
  const latest = latestMeasurements(measurementsLike);
  const body: ClientAppData["body"] = {
    heightCm: bodyHeight,
    ageYears,
    sex: sexRaw === "M" ? "M" : sexRaw === "F" ? "F" : "",
    latest: {
      weightKg: latest?.measurements.weight_kg ?? null,
      waistCm: latest?.measurements.waist_cm ?? null,
      hipCm: latest?.measurements.hip_cm ?? null,
      bpSystolic: latest?.measurements.bp_systolic ?? null,
      bpDiastolic: latest?.measurements.bp_diastolic ?? null,
      measuredOn: latest?.date ?? null,
    },
    history: bodyHistory.map(({ date, weightKg, waistCm, hipCm, bpSystolic, bpDiastolic, moodScore }) => ({
      date,
      weightKg,
      waistCm,
      hipCm,
      bpSystolic,
      bpDiastolic,
      moodScore,
    })),
  };

  // ---- coach's quick picks (off-catalogue product / remedy tips) ------------
  const coachPicks = (Array.isArray(plan.coach_recommendations) ? (plan.coach_recommendations as Dict[]) : [])
    .map((r) => ({
      title: asStr(r.title).trim(),
      forWhat: asStr(r.for_what).trim(),
      note: asStr(r.note).trim(),
      buyUrl: asStr(r.buy_url).trim(),
    }))
    .filter((r) => r.title);

  // ---- weight-loss daily calorie guide --------------------------------------
  // Only for clients whose goals mention weight loss. Same maths as the letter
  // generator's _calc_calorie_targets: Mifflin-St Jeor BMR → TDEE → a deficit
  // that builds gradually across the plan. Activity + pace come from the
  // client's own weight_loss.activity_level / .pace (same mapping as the
  // Python _calc_calorie_targets docstring); default to "light"/"moderate"
  // only when those fields are unset, so existing clients keep their old
  // numbers unless the coach actually recorded a different activity/pace.
  let weightLoss: ClientAppData["weightLoss"] = null;
  // Structured client.weight_loss.enabled (set via the intake/coach weight-loss
  // questionnaire) is the reliable signal — free-text goals ("goals: []" is
  // common when the coach fills weight_loss directly and never types a goals
  // sentence) is a fallback heuristic only, not the sole gate.
  const wlGoal = (client.weight_loss as Dict | undefined) ?? undefined;
  const wlEnabled = wlGoal?.enabled === true;
  const wantsWeightLoss = wlEnabled || /\b(weight|lose|loose|slim|fat ?loss)\b/.test(goals);
  if (wantsWeightLoss && body.heightCm && body.latest.weightKg && body.ageYears) {
    const w = body.latest.weightKg;
    const bmr =
      body.sex === "M"
        ? 10 * w + 6.25 * body.heightCm - 5 * body.ageYears + 5
        : 10 * w + 6.25 * body.heightCm - 5 * body.ageYears - 161;
    const ACTIVITY_MULT: Record<string, number> = {
      sedentary: 1.2,
      light: 1.375,
      moderate: 1.55,
      active: 1.725,
    };
    const PACE_DEFICIT: Record<string, number> = { slow: 250, moderate: 500, faster: 750 };
    const activityMult = ACTIVITY_MULT[String(wlGoal?.activity_level || "")] ?? ACTIVITY_MULT.light;
    const tdee = Math.round(bmr * activityMult);
    const fullDeficit = PACE_DEFICIT[String(wlGoal?.pace || "")] ?? PACE_DEFICIT.moderate;
    // deficit builds gradually (same phase shape as the letter generator)
    const frac = week <= 2 ? 0.4 : week <= 4 ? 0.7 : week <= 8 ? 1.0 : week <= 10 ? 0.8 : 0.6;
    const dailyTarget = Math.max(1200, Math.round(tdee - fullDeficit * frac));
    const phaseNote =
      frac < 1
        ? week <= 4
          ? "A gentle start — the deficit eases in over the first weeks."
          : "Easing off as you near your goal."
        : "Your steady fat-loss phase.";

    // Estimate what THIS week's menu actually delivers (avg kcal/day) and
    // whether it's tracking the target. Bedtime drinks are excluded as noise.
    const curWeek = weekMenus.find((w) => w.current) ?? weekMenus[0];
    let estimatedDailyKcal: number | null = null;
    let adherence: "on_track" | "high" | "low" | null = null;
    if (curWeek && curWeek.days.length) {
      // recipes carry accurate AI-computed kcal/serving — the shared
      // recipeKcalLookup uses those for matched dishes, table for the rest
      const dayTotals = curWeek.days.map((d) =>
        d.slots.filter((s) => !/bedtime/i.test(s.slot)).reduce((a, s) => a + (dishKcal(s.dish) ?? 0), 0),
      );
      const filled = dayTotals.filter((v) => v > 0);
      if (filled.length) {
        estimatedDailyKcal = Math.round(filled.reduce((a, b) => a + b, 0) / filled.length);
        adherence = calorieAdherence(estimatedDailyKcal, dailyTarget);
      }
    }
    const goal =
      wlGoal &&
      typeof wlGoal.starting_weight_kg === "number" &&
      typeof wlGoal.goal_kg === "number" &&
      wlGoal.starting_date &&
      wlGoal.goal_target_date
        ? {
            startKg: Number(wlGoal.starting_weight_kg),
            startDate: String(wlGoal.starting_date),
            targetKg: Number(wlGoal.starting_weight_kg) - Number(wlGoal.goal_kg),
            targetDate: String(wlGoal.goal_target_date),
          }
        : null;
    weightLoss = { dailyTarget, tdee, phaseNote, estimatedDailyKcal, adherence, goal };
  }

  // ---- lab vault (results vs FM-optimal + standard ranges) ------------------
  const labCatalogue = await loadLabCatalogue();
  const targetedMarkers = (asArr(plan.lab_orders) as Dict[]).map((l) => asStr(l.test)).filter(Boolean);
  const concernTerms = [
    ...concernConditions(client),
    ...asStrArr(client.goals),
    ...asStrArr(client.medical_history),
  ];
  const labVault = buildLabVault(
    asArr(client.health_snapshots) as unknown as LabSnapshot[],
    labCatalogue,
    (client.lab_reference_ranges as LabReferenceRanges | undefined) ?? {},
    { mode: "plan", targetedMarkers, concernTerms, sex: asStr(client.sex) },
  );

  // Coach-recommended lab orders (Thyrocare / Acumen) — payable in app. Redacts our_cost_inr
  // and attaches list_inr (à-la-carte deal anchor); the coach dashboard reads the
  // un-redacted order separately.
  const labOrders = await projectClientLabOrders(clientId, client.lab_markers_date);

  // ── Tissue salts (Schüssler) — gentle optional adjunct ─────────────────
  // Only when the client is on the schussler_salts module AND the plan carries
  // an authored tissue_salts section. Resolve slug → catalogue name + dose.
  let tissueSalts: ClientAppData["tissueSalts"] = null;
  if (asStrArr(client.plan_modules).includes("schussler_salts")) {
    const tsBlock = (plan.tissue_salts as Dict) ?? {};
    const tsItems = Array.isArray(tsBlock.salts) ? (tsBlock.salts as Dict[]) : [];
    if (tsItems.length) {
      const tsMap = await loadTissueSaltMap();
      // Coach policy: cell salts are a gentle adjunct — keep it to 1–2 per
      // client so the section never overwhelms. Even if more are authored (or
      // the AI suggests a long list), only the first MAX_TISSUE_SALTS show.
      const MAX_TISSUE_SALTS = 2;
      const tsList = tsItems
        .map((it) => {
          const slug = asStr(it.salt_slug).trim();
          if (!slug) return null;
          const cat = tsMap.get(slug);
          // The catalogue buyUrl is an amazon.in search (SBL brand) — India
          // only. International clients get an iHerb search on the biochemic
          // name instead (Hyland's carries the cell-salt range there).
          const abbrev = (cat?.name ?? humanize(slug)).replace(/\s*\(No\..*\)$/, "");
          const intlBuyUrl = `https://www.iherb.com/search?kw=${encodeURIComponent(
            `${abbrev} 6X cell salt`,
          )}&rcode=WNB6015`;
          return {
            name: cat?.name ?? humanize(slug),
            // Coach-written rationale — same leak class as supplement
            // coach_rationale, so it goes through the same scrub. It was
            // rendered raw, which put "This client's anxiety, chronic
            // sleeplessness…" on a client's own plan screen.
            reason: clientifyWhy(asStr(it.reason).trim()),
            how: asStr(it.typical_use).trim() || (cat?.how ?? ""),
            buyUrl: international ? intlBuyUrl : (cat?.buyUrl ?? ""),
          };
        })
        .filter((x): x is { name: string; reason: string; how: string; buyUrl: string } => x !== null)
        .slice(0, MAX_TISSUE_SALTS);
      if (tsList.length) {
        tissueSalts = { overview: asStr(tsBlock.overview).trim(), list: tsList };
      }
    }
  }

  // ── plan "on hold" state ───────────────────────────────────────────────
  // A plan is ON HOLD until the coach-confirmed meal-plan start arrives.
  // Freshly generated plans have meal_plan_started_on = null → on hold BY
  // DEFAULT (they don't show active content until the coach sets a start
  // date or makes the first menu live). plan_period_start is the authoring
  // anchor, NOT a "started" signal — so it is deliberately not a fallback here.
  const _mealStart = asDayStr(plan.meal_plan_started_on)
    ? new Date(`${asDayStr(plan.meal_plan_started_on)}T00:00:00Z`)
    : null;
  const _ppsDate = asDayStr(plan.plan_period_start)
    ? new Date(`${asDayStr(plan.plan_period_start)}T00:00:00Z`)
    : null;
  const notStarted = !_mealStart || todayUTC.getTime() < _mealStart.getTime();
  // The future date to count down to on the hold screen: the confirmed meal
  // start if it's still ahead, else a future plan_period_start (a coach who
  // set the authoring date forward but hasn't confirmed the meal start).
  // Null → no committed date yet → the hold screen shows "coach will confirm".
  const _holdDate =
    _mealStart && _mealStart.getTime() > todayUTC.getTime()
      ? _mealStart
      : !_mealStart && _ppsDate && _ppsDate.getTime() > todayUTC.getTime()
        ? _ppsDate
        : null;
  const startsInDays = _holdDate
    ? Math.max(0, Math.ceil((_holdDate.getTime() - todayUTC.getTime()) / 86_400_000))
    : 0;
  // The new front (app_shell: v2) — which day of the plan today is, for its
  // first-day card. 1 on the start day; 0 before the plan has started.
  const sqShell = parseAppShell(client.app_shell);
  const sqPlanDay =
    !notStarted && _mealStart ? Math.floor((todayUTC.getTime() - _mealStart.getTime()) / 86_400_000) + 1 : 0;

  // End-game app mode (graduation → maintenance/grace/library). Built from a
  // clean AppModePlan (dates coerced) + the client's maintenance fields. ACTIVE
  // for an in-protocol client → endgame is null and the app renders normally.
  const modePlan: AppModePlan = {
    plan_period_start: asYmd(plan.plan_period_start) || undefined,
    plan_period_weeks: typeof plan.plan_period_weeks === "number" ? plan.plan_period_weeks : undefined,
    meal_plan_started_on: asYmd(plan.meal_plan_started_on) || null,
    supplements_started_on: asYmd(plan.supplements_started_on) || null,
    supersedes: asStr(plan.supersedes) || null,
    status: asStr(plan.status) || null,
  };
  // Record-derived maintenance window — a fresh Razorpay payment lands as a PAID
  // record on Fly before the Mac reconcile folds it into client.yaml; fold it in
  // here so the app reflects the renewal immediately.
  const recordThrough = await latestPaidMaintenanceThrough(clientId).catch(() => null);
  // Quarterly auto-debit subscription offer: available when the Razorpay plan is
  // configured; "active" hides the offer once the client has a live mandate.
  const subAvailable = !!process.env.RAZORPAY_QUARTERLY_PLAN_ID;
  const subInr = Number(process.env.RAZORPAY_QUARTERLY_PLAN_AMOUNT_INR || 6000);
  const subActive = subAvailable ? await hasLiveSubscription(clientId).catch(() => false) : false;
  const { mode: appMode, endgame } = buildEndgame(client, modePlan, tzTodayYmd(appTz), plan.monthly_cards, recordThrough, {
    available: subAvailable,
    inr: subInr,
    active: subActive,
  }, { overrides: travelOverrides, weightLossEnabled });

  // A maintenance client has started: their (paid) maintenance runs now, even
  // when the plan behind it carries a future meal start. Without this the app
  // showed the programme's "Your plan starts Monday 14 December" getting-ready
  // view and the first-day start card to a maintenance client (cl-t06, 7 Dec 2026).
  // What the stage shows is ONE table (app-surfaces.ts), not a check per screen.
  const shownNotStarted = notStarted && shows(appMode, "startCard");
  const shownStartsInDays = shows(appMode, "startCard") ? startsInDays : 0;

  // Maintenance is a deliberately lighter tier — the movement/exercise module is
  // retired (coach decision 2026-09-07: maintenance must not feel like the full
  // plan at a lower price). Zero the sessions so the Practices tab drops its
  // movement lead + list entirely in MAINTENANCE.
  const exerciseSessionsVisible = shows(appMode, "movement") ? exerciseSessions : [];

  // Programme feedback — ask once at each stage (midpoint / end / 3-month).
  const feedback: AppFeedback = {
    due: resolveFeedbackDue({
      mode: appMode,
      approaching: endgame?.approaching ?? false,
      week,
      totalWeeks,
      recheckDate: endgame?.recheckDate ?? null,
      todayYmd: tzTodayYmd(appTz),
      done: feedbackDone,
    }),
    done: FEEDBACK_STAGES.filter((s) => feedbackDone.has(s)),
    goals: parseClientGoals(client.goals),
  };

  return {
    clientId,
    planSlug,
    weightLoss,
    labVault,
    planUpdatedAt,
    clientUpdateNote,
    token,
    timezone: appTz,
    tier: "package",
    discoveryCredit: null,
    discoverySummary: null,
    discoveryStage: null,
    intakeUrl: null,
    mode: appMode,
    endgame,
    appShell: sqShell,
    sq: sqShell === "v2" ? await loadSqData(clientId, clientDir, appTz, sqPlanDay, releasedResults(client, labVault), await loadAlcoholRisk(client, clientId, planSlug), releasedProgress(client as Record<string, unknown>, week, todayUTC.toISOString().slice(0, 10))) : null,
    // A course the coach gave this client in their own app (client.yaml#courses,
    // client-courses.ts). New front only: today's app has no place for it.
    course: sqShell === "v2" ? await buildClientCourse(client as Record<string, unknown>, clientId, appTz) : null,
    labOrders,
    client: {
      firstName,
      program,
      week,
      totalWeeks,
      tenureWeek: tenure.weeksWithCoach,
      tenureTotalWeeks: tenure.totalWeeksWithCoach,
      phaseNumber: tenure.phaseNumber,
      continued: tenure.continued,
      startDateLabel: startLabel,
      notStarted: shownNotStarted,
      startsInDays: shownStartsInDays,
      dosha,
      doshaLabel,
      coachLine,
      // Sequoya founding member → the quiet mark on Today + the tree. Only the
      // flag crosses to the app; the private Sequoya+ rate never does.
      founding: client.founding_member === true,
    },
    coach: {
      name: coachName,
      role: "Functional medicine coach",
      initials: "SH",
      whatsappNumber: "918976563971",
      whatsappPrefill: `Hi Shivani, a quick question about my plan —`,
      nextSession,
    },
    today: {
      dow: refUTC.toLocaleDateString("en-GB", { weekday: "long", timeZone: "UTC" }),
      dateLabel: refUTC.toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" }),
      idx: todayDow,
    },
    weekStrip,
    // No daily menu for maintenance (coach, 8 Dec 2026): stage table.
    meals: shows(appMode, "menu") ? meals : [],
    mealExtra: shows(appMode, "menu") ? mealExtra : {},
    weekMenus: shows(appMode, "menu") ? weekMenus : [],
    menuDays: shows(appMode, "menu") ? menuDays : [],
    menuCalendar: shows(appMode, "menu") ? menuCalendar : [],
    menuIsSample,
    recipePack,
    // Maintenance has no shopping list (coach, 8 Dec 2026): stage table.
    grocery: shows(appMode, "shoppingList") ? grocery : null,
    swapGroups,
    msqEntries,
    feedback,
    checkinPrefill: await loadCheckinPrefill(clientDir),
    travel,
    supplements,
    upcomingSupplements,
    allSupplements,
    slotOrder: ["Morning", "With meals", "Bedtime"],
    practices: practicesVisible,
    guidelines,
    practicesComingLater,
    seedCycling,
    periodCare,
    cyclePhase,
    breathwork,
    somatic,
    exerciseSessions: exerciseSessionsVisible,
    mindBodyReads,
    mindBodyWithheld,
    eft: eftVisible,
    sleep: sleepVisible,
    mindBody,
    principles,
    labs,
    journey,
    faq,
    symptomScore,
    watchList,
    labCheckpoints,
    movementGoalMins: 180,
    remedies,
    remedyLib: visibleLib,
    remedyShelf: visibleShelf,
    tissueSalts,
    coachPicks,
    planRef: {
      pattern: asStr(nutrition.pattern) || "your plan",
      authoredBy: coachName,
      forNote: goals ? `Built for your goals: ${asStrArr(client.goals).slice(0, 3).join(", ").toLowerCase()}` : "Built for you",
      phase: { currentIdx: ribbonIdx >= 0 ? ribbonIdx : 0, list: ribbon },
      plate,
      accents,
      oils,
      foods,
      foodRules: { eat: addList, avoid: reduceList },
      eatingOut: pickEatingOutGuide(plan.eating_out, week),
      letterFoods: null,
      avoidWhy,
      cooking,
      focus: { why: focusWhy, conditions: focusConditions },
      ayurveda: focusAyurveda,
      flags,
    },
    mealsNote: sampleWeekNote,
    lessons,
    resources,
    // The dinner chip talks about tonight's menu: a stage with no menu
    // (maintenance) must not show it (app-surfaces.ts).
    aiSuggested: shows(appMode, "menu") ? aiSuggested : aiSuggested.filter((a) => !/tonight’s dinner/.test(a.q)),
    account: {
      name: displayName,
      contact: asStr(client.mobile_number) || asStr(client.email),
      plan: accountPlanLine(program, totalWeeks, shows(appMode, "weekCount"),
        shows(appMode, "monthlyCheckin") ? endgame?.paidThroughLabel ?? "" : null),
      member,
      avatar: initials,
      photoUrl,
      collectionAddress: resolveCollectionAddress(client).address,
      collectionPincode: resolveCollectionAddress(client).pincode,
    },
    body,
    reminders,
    foodDiary,
    bp,
    questionnaire: qnAsk ? { id: qnAsk.id, kind: qnAsk.kind } : null,
    supply: loadSupply(clientId),
    dayTargets: macroLookup && sqShell === "v2" ? await loadDayTargets(client, clientId, week, asStr(nutrition.pattern)) : null,
  };
}
