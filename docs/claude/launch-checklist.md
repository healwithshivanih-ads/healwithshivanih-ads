# Launch checklist: nothing reaches a client's phone until it passes

**Runner:** `fm-database/.venv/bin/python fm-database-web/scripts/launch-check.py <client_id|name>`
(`--json`, `--moment launch|maintenance|expiry`, `--plan <slug>`, `--offline`, `--no-fly`).
**Skill:** `/launch-check <client>` runs the runner, walks every LOOK item, ends with GO / NO-GO.
**Logic:** `fm-database/fmdb/plan/launch_check.py`. **Tests:** `fm-database/tests/test_launch_check.py`.

## Why

Sanjay (cl-911) went live on 5 Dec 2026 and took three days of fixes after his link was
shared: no menu, the wall sit written as prose, a lab order stuck at "paid", results not
shared, no meal swap, no print. Through all of it `fmdb plan-check` said **"0 findings —
clean"**, because it reads the plan YAML and most of what went wrong was in what the app
built from it. The runner reads both: the plan, and the app data the client actually sees.

## When it runs

| Moment | Trigger | Picked automatically when |
|---|---|---|
| `launch` | every new client or new plan, **before the app link is shared** | lifecycle is `onboarding` or `active` |
| `maintenance` | a client moves from programme to maintenance | lifecycle is `maintenance`, or the plan has `is_maintenance: true` |
| `expiry` | a programme reaches its end (renewal) | lifecycle is `ending` (15 days before the end) |

**Never on a lapsed, archived or prospect client.** The runner resolves the lifecycle through
`fmdb/plan/lifecycle.py::resolve_lifecycle` and refuses (exit 3) anything outside `IN_CARE`.
A roster sweep starts from `fm-database-web/scripts/in-care.py`, and only when the coach asks.

## How it reads the app (and why not from Fly)

Every `/app/<token>` render **on Fly** is logged as a client open (`app-opens.ts`), which
feeds adoption, "uses the app" in the brief, and the 14-day menu dormancy pause. A check
that opened the client's app on Fly would fake all three. So the runner reads the app from
the **local coach server** (`http://localhost:3002/app/<token>`, pm2 `fm-coach`): the same
`loadClientAppData`, rendered without logging, carried in the page's React payload, which
`launch_check.parse_app_html` decodes. Fly is checked through `/app/<token>/print`, which
logs nothing. Never `curl` Fly's `/app/<token>` page itself.

## Output

`PASS` checked and fine · `FAIL` checked and wrong, **the link is not shared** · `LOOK` a
person must look (a coach decision, or something a program cannot judge) · `N/A` does not
apply at this moment. Exit 1 on any FAIL. A check that crashes is a FAIL, never a silent pass.
`$0`: no Anthropic call or import (a test pins it). Read-only: it never changes client data
or plans; it reports and the coach decides.

## The checklist

**Auto** = the runner decides. **Look** = the runner prints it and the skill walks it.
"App:" names the `ClientAppData` field (`src/lib/fmdb/client-app.ts::loadClientAppData`).

### 1. Lifecycle and record

| Id | Condition | How it is verified | |
|---|---|---|---|
| `lifecycle.state` | client is in care; the moment fits the state | `resolve_lifecycle`; refuses lapsed / archived / prospect | Auto |
| `lifecycle.plan_status` | the plan being shared is published | `plan.status` | Auto (LOOK if draft) |
| `record.app_token` | an app link exists | `client.yaml#app_token` (≥ 16 chars) | Auto |
| `record.intake` | intake submitted (and finalised); reminders off once submitted | `intake_submitted_at`, `intake_finalised_at`, `intake_reminder_enabled` | Auto |
| `record.intake_insights` | intake insights present (they fire once, on first submit) | `client.yaml#intake_insights` | Auto (LOOK) |
| `record.diet` | `dietary_preference` set, so veg / Jain can be screened | `client.yaml` | Auto |
| `record.allergies` | allergies asked and answered (an empty list is "never asked") | `plan/allergies.py::resolve_allergies` | Auto (LOOK) |
| `record.dairy` | a dairy word on the record has a confirmed type | `plan/dairy.py::resolve_dairy` (`unsure` = excluded everywhere) | Auto (LOOK) |
| `record.conditions` | everything the record implies is in `active_conditions` / `medical_history` — or the exercise, supplement and ritual screens are blind (cl-911: notes said raised BP, list was empty) | concepts from `data/_condition_terms.yaml` matched against: plan topics + presenting symptoms (FAIL), medications via `drug_match.match_drugs` (FAIL for BP / statin / thyroxine classes), labs past a diagnostic cut-off (HbA1c ≥ 6.5, fasting glucose ≥ 126, TSH > 10: FAIL; LDL, TG, eGFR, urate, homocysteine: LOOK), BP on the record ≥ 140/90 (FAIL), the client's own notes, never a negated mention (LOOK) | Auto |

### 2. Plan safety

| Id | Condition | How | |
|---|---|---|---|
| `plan.check` | `check_plan` has no CRITICAL (FAIL) and every WARNING is looked at (LOOK). This is the one gate for: `client_fit` per protocol supplement; contraindications **by concept, firm vs soft vs unnamed** (`supplement_clash.py`); drug interactions, spacing and depletions (`drug_match.py`); the potassium guard; dosha mismatches; exercise links + the movement session (`exercise_links.py`); menu vs plan (`menu_vs_plan.py`); orderable products; maintenance shape | `fmdb plan-check <slug>` | Auto |
| `plan.client_fit` | a published plan with a protocol still has a `client_fit` row per supplement (check_plan stops gating once published) | `plan.client_fit[].item` vs `supplement_protocol` | Auto |
| `plan.start_dates` | `meal_plan_started_on` + `supplements_started_on` set, not before the plan period, and the dates the client agreed | plan YAML; change only through `updatePlanStartDates` | Auto + LOOK |
| `plan.weeks` | no supplement starts after the plan's last week; the length is the tier paid for (Sequoya 12, Sequoya+ 24, shorter paid terms shorter) | `plan_period_weeks`, `start_week` | Auto + LOOK |
| `plan.full_plan` | client on the full (detailed) plan unless the coach said otherwise | `client.yaml#meal_plan_style` (absent = detailed), `plan.no_weekly_menu` | Auto (LOOK) |

### 3. Client-facing words

| Id | Condition | How | |
|---|---|---|---|
| `text.hedging` | no evidence-tier hedging ("evidence is thin", `plausible_emerging`…) | plan client fields + every string in the app data | Auto |
| `text.titrate` | no "titrate": pill counts | same | Auto |
| `text.coach_name` | no coach name on client screens: "Coach" or the brand | same (the coach card itself excepted) | Auto |
| `text.free_call` | never "free call" | same | Auto |

The v2 (Sequoya) front never renders `faq`, `resources`, `remedyLib`, `remedyShelf`, `lessons` or `principles`, so text checks skip those keys when `appShell` is `v2`.
| `text.status_history` | every `status_history[].reason` reads right to the client: it renders verbatim as "Plan updated". Lab values, slugs, stock politics = FAIL; every other non-activation reason = LOOK (still true? client voice?) | `plan.status_history` | Auto + LOOK |
| `text.status_reason` | a "Plan updated" note never names a product the plan no longer prescribes (FAIL when the note says what the plan IS now: "X is now …" or a Quick edit; LOOK on older history), and the latest note on a supplement states the cadence its dose now has. cl-911: "zinc is now VitaOne Gastro Zinc Carnosine" after the swap to Opti-Zinc | `status_history` vs `supplement_protocol` names + `supplement_links.yaml` product names | Auto |
| `text.note_safety` | the phone shows a practice's `client_note` INSTEAD of `details`, so a BP threshold (FAIL) or a stop / same-day / see-your-doctor line (LOOK) written only in `details` never reaches the client (cl-911: "180/110 … contact your doctor the same day") | plan `lifestyle_practices[].details` vs `client_note` | Auto |
| `labs.promised_test` | no client text promises a test the plan does not order ("one more blood marker, cystatin C, will confirm…" after the coach took the week-2 cystatin C off the timeline, cl-911 8 Dec) | plan client text (sentences with will confirm / next test / retest / one more marker) vs `lab_orders[].test` | LOOK |

### 4. Menu and food

| Id | Condition | How | |
|---|---|---|---|
| `menu.weeks` / `menu.app_weeks` | the plan carries a real menu and the app shows it (cl-911 had none) | `plan.app_menu.weeks`, not `is_sample`; App: `weekMenus`, `menuIsSample` | Auto |
| `menu.next7` | recipes on the next 7 days; main meals without one are listed | App: `weekMenus[].days[].slots[].recipe` | Auto (+LOOK) |
| `menu.recipes` | recipe pack non-empty | App: `recipePack` | Auto |
| `menu.grocery` | a grocery list exists | App: `grocery`, else `clients/<id>/meal-plans/<slug>-grocery.yaml` | Auto |
| `food.vs_plan` | menu and grocery list follow the plan's own eat-less list (juice → whole fruit; chaat masala, black salt; since 8 Dec also chocolate / brands like Lindor, sweets, ready masalas, bread, cheese, sauces, biryani, alcohol — reported, not rewritten; since 8 Dec (cl-014) biscuits / cookies / rusks / cake / maida on EVERY menu unless gluten-free or millet, and wheat / suji / barley / wheat bread when the plan runs a gluten-free trial; maintenance seasonal menus are screened too) | `menu_vs_plan.py::menu_clashes`, `scrub_grocery_items` | Auto |
| `food.salt` | high-BP client: no hidden salt (kala namak, chaat masala, pickle, papad, namkeen, baking soda, soy/tamari, masala chana, salted nuts) — a negated mention ("no salt or chaat masala") and "unsalted" pass | dishes, swaps, recipe titles, grocery item names, every recipe card's ingredients and its method, tip and Hindi method ("serve with curd or pickle", 11 Dec 2026), the swap and "more" recipes included | Auto |
| `food.herb_in_meal` | no herb or medicinal preparation as a meal (ashwagandha milk, aloe drink, triphala, churna) | same | Auto |
| `food.condition_name` | no dish named for a condition ("Cooked Apple … for Diarrhea", "diabetic", "detox") | same | Auto |
| `food.diet` | veg: no meat, fish or broth (SAFETY); eggless veg: no egg; Jain: no onion, garlic, roots | same | Auto |
| `food.allergy` | no declared allergen (dairy through `allergen_items_for_matching`) | same | Auto |
| `food.avoid` | nothing the client wrote they avoid | `client.yaml#foods_to_avoid` | LOOK |
| `food.cautions` | condition food cautions are occasional, not staples (they down-rank, never filter) | `scripts/food_cautions.py::screen_menu` | LOOK |
| `food.recipe_match` | each recipe matches its dish: same counts ("Egg bhurji (2 eggs)" ≠ "3-Egg Bhurji"), shared words | App: slot `dish` + `components` vs `recipe.title`; "made with N" = LOOK | Auto |
| `food.meal_sheet` | a meal's recipe sheet reads as food: no remedy lines ("When:", "How long:", "How much:", "Take care — skip this"), no life stage the client is not in (pregnancy, periods, hot flushes), no remedy whose `suitable_stages` / `suitable_sex` exclude them (7 Dec: Sanjay's "Coconut water" opened "Coconut Water with Lemon for Morning Sickness … first trimester") | App: `weekMenus[].days[].slots[].recipe` vs `client_stages()` + `home_remedies` | Auto |
| `food.dairy` | a dairy-reacting client (allergy, lactose, `unsure`) sees no dairy the record rules out; recipe ingredients count too | `plan/dairy.py::text_is_dairy_safe` on dishes + recipe ingredients; `unsure` = LOOK | Auto |
| `food.potassium` | kidney or potassium risk (K > 5, eGFR < 60, a sartan / pril / spironolactone): no coconut water (FAIL), other high-potassium foods looked at | record labs + `match_drugs` | Auto + LOOK |
| `food.swap` | every meal slot with other dishes offers "Swap this meal" | App: `mealExtra[slot].swaps` | Auto |
| `food.grocery_treat` | no treat on the shopping list (chocolate, truffles, mithai, biscuits, cake, namkeen): a prescribed list reads as "buy this" (cl-911: Lindor, which the plan says to cut) | grocery items | Auto |
| `food.recipe_dal` | a dish named "dal" opens a recipe with a lentil in it (the catalogue Palak dal is spinach only) | App: slot `dish` vs `recipe.ingredients` | Auto |
| `food.recipe_text` | no recipe sheet lists a generic "vegetable" with none named, or repeats a word ("Blend coconut, coconut, …") (cl-911: Mixed vegetable sabzi, Coconut chutney) | App: slot `recipe` + `mealExtra` ingredients and method | Auto |
| `food.your_portion` | a recipe sheet with a serving count shows the menu's portion as "Your portion: …" ("3 eggs, serves 2" against a menu of 2 eggs) | App: `mealExtra[slot].serves` / `yourPortion` vs `meals[].components[].portion` | LOOK |
| `food.time_hint` | when the plan's `meal_timing` gives breakfast a clock time, Today shows it (cl-911 starts work at 3am; the app said "within an hour of waking") | `nutrition.meal_timing` vs App: `meals[breakfast].timeHint` (`meal-time-hint.ts`) | Auto |
| `food.snack_macros` | a snack's grams are not a whole recipe serving counted for "a small handful" (plain chana read as the masala recipe: 111 g carbs) | App: `meals[snack].macros.carbs_g` > 60 | LOOK |
| `food.protein_target` | a creatinine or uric acid flagged high holds the protein target at the moderate band (1.0–1.2 g/kg) | `client.yaml#lab_markers[].flag` vs App: `dayTargets.protein` | Auto |
| `food.grocery_for` | after a menu swap the list no longer buys for the dish that left (eggs for "Bhurji", cucumber for "Kachumber") | grocery `for` labels vs `app_menu` slots' `original:` | LOOK |
| `food.eat_out` | high-BP client: the eating-out guide's picks carry no hidden salt (FAIL; "very little soy sauce" = LOOK) and street food (bhel, chaat) says "no chaat masala" (LOOK) | plan `eating_out[].situations[].choose` | Auto |
| `food.oxalate_stack` | kidneys being watched (eGFR < 75, kidney disease, kidney stones): no meal pairs two high-oxalate foods (palak/spinach, beetroot, amaranth, arbi leaves, chard). cl-911: palak sabzi beside a beetroot salad, eGFR 65 | menu slots | LOOK |
| `food.grams_audit` | every meal's grams add up: no recipe matched to a plain food ("no salt or chaat masala" counted as the masala recipe), no portion misread ("small bowl, ~4 tbsp" as 4 bowls; "150 g tofu + 1 cup" as 150 cups), no impossible meal (a snack over 60 g carbs, one food over 90 g carbs). cl-911 8 Dec: 111 g carbs on a snack. Same check runs in the menu drafter (`grams_audit` on the pending menu, shown at review) and `test_menu_grams_catalogue.py` gates the catalogue | `weekMenus` via `scripts/menu_grams_audit.py` | FAIL (high) / LOOK (medium) |
| `food.kcal_vs_grams` | a meal's calories agree with its own grams (within 25% of 4P+4C+9F). cl-911 8 Dec: lunch 981 kcal vs ~755 from its grams — calories took a whole recipe serving. Both now come from `mealKcal` / `mealMacros` | today's `meals[].kcal` vs `meals[].macros` | LOOK |

### 5. Exercise

| Id | Condition | How | |
|---|---|---|---|
| `exercise.session` | every programme plan has a movement session (maintenance exempt) | a practice with `exercises: [...]` | Auto |
| `exercise.linked` | no practice names a catalogue exercise without linking it (cl-911's wall sit) | `exercise_links.py::unlinked_practices` | Auto |
| `exercise.levels` | every linked level is on the entry's ladder | `data/exercises/<slug>.yaml#levels` | Auto |
| `exercise.screen` | nothing blocked for this client (FAIL); pain-region and age notes (LOOK) | `exercise_screen.py::screen_exercise` against the record **plus implied conditions** | Auto + LOOK |
| `exercise.caution` | a matched caution that names a level is prescribed at that level (hypertension → `BP` on `wall-squat-hold`); other cautions: is the modification in the note? | caution `modification` vs plan `level` | Auto + LOOK |
| `exercise.app` | a player per linked practice, and the movement practice on the Practices tab | App: `exerciseSessions`, `practices` | Auto |
| `exercise.bp_gate` | an isometric hold for BP (wall sit) does not start in phase 1 before any BP reading is on file: the exercise's own rule is "unmeasured BP gets no holds" | plan practice `phase` vs App `body.latest/history` BP, `client.yaml#bp_systolic` | Auto |

### 6. Practices, day timeline, rituals

| Id | Condition | How | |
|---|---|---|---|
| `practice.app` | Practices tab not empty (programme) | App: `practices` | Auto |
| `practice.guideline` | nothing one-off or event-bound ("before your next blood test") shows as a tick; no guideline that reads like a daily action | App: `practices[].name/when`, `guidelines` | Auto / LOOK |
| `practice.band` | each practice lands in a time-of-day band, not "anytime", unless intended | App: `practices[].part` (`practice-kind.ts::partOfDay`) | LOOK |
| `practice.when` | the label matches the kind (a weekly practice labelled "Daily") | App: `practices[].kind/when` (`client-app.ts::practiceWhen`) | LOOK |
| `practice.resource` | a breathing resource teaches the breath prescribed (4-7-8 card vs 4-in / 6-out) | App: `resources[].title` vs practice text | Auto |
| `practice.breath_length` | the breathing player runs as long as the practice says, within 25% (cl-911: "five minutes … about six breaths a minute" played 6 rounds = 1 minute) | App: `breathwork.rounds × phases` vs "N minutes" in the practice | Auto |
| `ritual.contra` | no morning ritual contraindicated for this client (warm ghee water: dyslipidemia / fatty liver; soaked raisins: diabetes / metabolic syndrome) — remove it **and** add the slug to `client.yaml#declined_remedies`, or the engine re-adds it | catalogue `contraindications` through `supplement_clash.condition_clashes` + `food_cautions.remedy_contraindication_hits`, record + implied conditions | Auto |
| `ritual.fit` | each ritual is there for something this client has (`morning_rituals.py` matched cl-911's on stress / acidity, none on BP) | catalogue `indications` vs plan topics | LOOK |
| `ritual.generic` | a ritual matched only on a generic topic (stress, anxiety, fatigue) whose client-facing reason speaks of other things (cl-911's soaked raisins: regularity, bladder, iron) — the engine no longer adds these | `morning_rituals.py::_generic_only` | LOOK |
| `ritual.morning_drink` | a morning drink, if the coach expects one | plan remedies with a waking / morning timing | LOOK |

### 7. Supplements

| Id | Condition | How | |
|---|---|---|---|
| `supp.buy_link` | every supplement has a buy link, or `no_buy_link: true` | plan | Auto |
| `supp.vitaone_first` | not FM Nutrition when VitaOne covers the slug | `~/fm-plans/supplement_links.yaml` `source: vitaone` `covers` | LOOK |
| `supp.dose_day_reminder` | every supplement taken on non-consecutive days (alternate, weekly, fortnightly, monthly) has its own push on the days it is due; the plan needs a start date for the app to count from (cl-911: a fortnightly D3 had no reminder at all, coach 8 Dec: "build for all clients") | App: `allSupplements[].notDaily` vs `reminders[]` id `supp-day-<slug>`; plan start dates | Auto |
| `supp.stopped` | a supplement marked STOPPED / PAUSED in `current_supplements` is not named in client text as something to take | `client.yaml#current_supplements` vs plan client text + app strings | LOOK |
| `supp.dose_vs_product` | the product at the link sells the prescribed strength and form | plan dose vs link | LOOK |
| `supp.app` | every plan supplement is in the app | App: `allSupplements` | Auto |
| `supp.cadence` | weekly / fortnightly / alternate-day supplements are not daily ticks (cl-911's D-Rise "once a fortnight" showed daily: `supplementCadence` does not read "fortnight") | plan dose + timing vs App: `allSupplements[].notDaily` | Auto |
| `supp.dose_text` | the dose the client reads is whole (no "1 capsule (50 mg") and in the unit they dose by (teaspoons, not "3.5 g") | App: `allSupplements[].dose` | Auto + LOOK |
| `stage.supplement` / `stage.dose` | pregnancy or lactation: no supplement rated contraindicated for the stage (FAIL), anything not safe / likely_safe looked at; zinc ≤ 40 mg in pregnancy | catalogue `pregnancy_safety`, `contraindications.life_stages` | Auto |
| `stage.menu` / `stage.remedy` / `stage.exercise` / `stage.plan` | pregnancy or lactation: no contraindicated herb or high-mercury fish on the menu; no remedy tagged `avoid_in` the stage reaches the app (FAIL; a stage only in its warning text = LOOK); isometric holds looked at; a plan that never mentions the pregnancy = FAIL | `home_remedies` `avoid_in`, menu, plan topics | Auto |
| `remedy.meds` | no remedy whose contraindication text names one of the client's medicines or their class | `match_drugs` names, aliases, class words | Auto |
| `meds.timing` | an empty-stomach medicine (bisphosphonate = FAIL, levothyroxine = LOOK) is not crowded by anything on waking | remedies + supplements timed on waking | Auto |
| `plan.coverage` | every active condition is in the plan's topics, drivers or referrals (serious ones FAIL: diabetes, CKD, thyroid, anaemia, pregnancy…) | `client.yaml#active_conditions` vs plan | Auto |
| `supp.maintenance_count` | maintenance: ≤ 3 supplements | plan | Auto |

### 8. Labs and results

| Id | Condition | How | |
|---|---|---|---|
| `labs.order_status` | an order whose results are on file shows `results_in` (cl-911's stayed "paid": "we're arranging your home collection") | `clients/<id>/orders/*.yaml` + `lab_markers_date` vs App: `labOrders[].status` (`lab-order-arrived.ts`) | Auto |
| `labs.provider` | Thyrocare is primary, Acumen the backup | order `provider` | LOOK |
| `labs.pretest` | pre-test flags are read against the results (biotin, exercise, fasting) | order `pretest_flags` | LOOK |
| `labs.results_shared` | labs on file → results shared (coach decision: ask her) | `client.yaml#results_shared_on` | Auto (LOOK) |
| `labs.vault` | lab vault populated | App: `labVault.groups` | Auto |
| `labs.body_age` | body age shows once results are shared | App: `sq.results.bodyAge` | Auto (LOOK) |
| `labs.vault_group` | results filed by system: no blood marker under Urine or Stool, no absolute count read as a % (cl-911: urea under Gut, AST under Adrenal, WBC under Stool, bilirubin under Urine) | App: `labVault.groups[].markers` (`lab-vault.ts::markerSystem`, `unitScale`) | Auto |
| `labs.sex_band` | a result whose usual range differs by sex shows the client's own band (a man's haematocrit 47.3% read "above 36–46", the female band); no sex on record = no range (LOOK) | catalogue `ranges_by_sex` vs App: `labVault…conventional` | Auto |
| `labs.fasting_meds` | a client on a sugar-lowering medicine with a fasting test is told how to handle the dose that morning | `match_drugs` class vs order `fasting_required` | LOOK |
| `labs.bp_screen` | high BP → aldosterone + renin ordered, referred or on file | plan `lab_orders`, `referrals`, markers | Auto (LOOK) |
| `labs.due_week` | a lab order whose reason says to draw it WITH another test has that test's `due_in_weeks` (cl-911's cystatin C fell back to week 11 instead of week 2) | plan `lab_orders[]` | Auto |

### 9. App surfaces and printing

| Id | Condition | How | |
|---|---|---|---|
| `app.staged` | every `_APP_CLIENT_KEYS` key set on the Mac matches `~/fm-plans-staging` (the Fly app reads only staging) | `app-staging-action.py::_APP_CLIENT_KEYS` | Auto |
| `app.staged_plan` | the published plan is staged and current | `fm-plans-staging/published/<slug>*.yaml` `updated_at` | Auto |
| `app.payload_private` | the lab orders sent to the phone carry no internal field (our cost, recommended_by, Razorpay ids, the booking stamp, order notes) | App: `labOrders[]` keys (`lab-orders.ts::clientLabOrderView`) | Auto |
| `app.loads` | the app renders, in the expected mode (ACTIVE / MAINTENANCE) | local `/app/<token>` | Auto (LOOK on mode) |
| `app.plan` | the app shows the plan being checked | App: `planSlug` | Auto |
| `app.fly` | Fly serves this client's data | Fly `/app/<token>/print?show=menu` (logs no open) | Auto |
| `print.page` | print works for menu + recipes + shopping list, `?week=1`, `?show=grocery`, with "← Back to your app" | local `/app/<token>/print…` | Auto |
| `contact.gate` | the coach does not chase: nothing queued that books, nudges or polls | `~/fm-plans/_pending_sends.yaml`; `contact-gate.ts::mayContact` | Auto |
| — | by eye: Today bands read right for the client's day, Practices tab, menu + recipes + swap, the print page, results, the labs card | the skill, on the local app | LOOK |

### 10. Lifecycle-specific

| Id | Condition | How | |
|---|---|---|---|
| `renewal.timing` (launch) | the end date, the renewal-letter date (2 days before) and the lapse date are known | `resolve_lifecycle.planEndsOn` | Auto |
| `maint.back_on_track` | maintenance never starts without a back on track plan | `client.yaml#back_on_track_plan` | Auto |
| `maint.paid_through` | `maintenance_paid_through` set (else the app cannot tell maintenance from lapsed) | `client.yaml` | Auto |
| `maintenance.app` | the maintenance app is in MAINTENANCE mode, serves no menu (weekly or seasonal) and no shopping list, and has a plate guide (8 Dec 2026: maintenance food = plate guide + her own recipes; what each stage shows is `app-surfaces.ts`) | App: mode, `weekMenus`, `meals`, `grocery`, `planRef.plate` | Auto (no plate guide = LOOK) |
| `maint.term` | 6-month term only | `maintenance_term_months` | LOOK |
| `maint.checkin` | monthly check-in and light touch, as agreed | `monthly_cards`, `generate-monthly-card.py` | LOOK |
| `maint.dormancy` | no surprise from the 14-day dormancy pause | `_app_opens.yaml` | LOOK |
| `renewal.decision` (expiry) | a renewal decision exists | `~/fm-plans/_renewal_decisions.yaml` | LOOK |
| `renewal.letter` (expiry) | the letter is queued for 2 days before the end, with an `offer_kind`; FAIL once that day has passed without one | `~/fm-plans/_renewal_letters/<slug>.yaml` | Auto |
| `expiry.spend` | no paid API call after the lapse date; `refuse_if_expired` stops it | `clients/<id>/_api_usage.jsonl` | Auto |

## Agent run (every launch, maintenance move and programme end)

The runner reads; it does not judge. After it, agents walk the client's app and rate what
they find, then the synthetic profiles test how the same plan would land on riskier people.
The coach asked for this on 7 Dec 2026 ("deploy agents and run through every single thing …
for each client"). Read-only, and $0 in API spend: the agents are chat agents, never `assess.py`.

1. **Real client, 3 agents** (GET only, on the LOCAL server, never Fly's `/app`):
   - **food**: menu, recipes, grocery list, swaps;
   - **body**: supplements, practices, movement, rituals;
   - **words and labs**: FAQ and copy, journey and status notes, labs and results.

   Each agent walks every LOOK in its area and anything else it would catch as a coach, then
   rates each finding.
2. **Synthetic profiles, the runner only ($0, no agents)**:
   `launch-sandbox.py build <client> --out <new dir>` lays the client's plan onto six synthetic
   profiles (`fm-database/tests/fixtures/launch_profiles.yaml`):
   - low: a healthy woman;
   - moderate: BP on amlodipine;
   - critical: diabetes, CKD, ARB, aspirin and a milk-protein allergy;
   - high: perimenopause on an SSRI;
   - critical: pregnancy;
   - high: maintenance on alendronate with a Jain diet.

   Serve the sandbox with `FMDB_PLANS_DIR=<dir>` on port 3013, with no `.env.local` (so no
   key and no sends), then run `launch-sandbox.py check --out <dir>`. Every profile that
   differs from the client must FAIL the plan. A profile that passes where it should not is
   a checklist gap: add a check.
3. **Synthetic profiles WITH agents** (one per profile): only when `launch_check.py` or the
   client-app builder changed since the last agent run, or when the coach asks. This is the
   7 Dec run's shape. Its findings are in the PR that added this section.

**Ratings.** Every finding gets one:
- **critical**: could harm the client: a contraindicated herb, supplement, food or
  exercise; an allergen; a dose or cadence taken wrongly.
- **high**: a wrong or misleading instruction, content meant for someone else, or a core
  flow broken.
- **medium**: confusing or inconsistent, but not harmful; or a check that points the coach
  the wrong way.
- **low**: copy or polish.

Critical and high block the link (NO-GO), like a FAIL. Medium and low go in the report as
fixes or suggestions.

Each finding also says where the fix belongs:
- **app code**: a PR, deployed to Fly;
- **checklist**: a new check plus its test;
- **catalogue**: the entry, authored in chat;
- **plan**: the coach's call.

The assistant fixes code and checklist errors. Plan and client-data changes go to the coach.

**Agent questions not automated yet** (cl-911 real-plan run, 8 Dec 2026). Agents ask these
every run until a check covers them:
- Is a BP medicine on the record for a client with raised BP? An empty list hides the drug
  screens (grapefruit with amlodipine).
- Is the protein target moderate while a kidney test is open (cystatin C pending)? A high
  flag on creatinine or uric acid is automated (`food.protein_target`); a pending test is not.
- Can the client book the plan's NEXT test? A "Rebook" of the whole baseline panel is not it.
- Do the plan's "every day" food adds (curd, flaxseed) appear on the menu and the list?
- Does the "Your portion" line on each recipe sheet read right (`food.your_portion` LOOKs
  only when it is missing)?
- Does each exercise note agree with its steps and video ("turns and tilts" on a chin-tuck
  video), and carry the matched caution's modification (breathe out, trunk above parallel)?
- Does every "before your blood test" rule also pause strength work and isometric holds?

## Adding a check

A new incident gets a line here **and** a check in `launch_check.py` (registered in
`CHECKS` with its moments) **and** a test with the incident's own data shape. Prefer
reusing the module that already owns the rule; never hand-roll a second matcher for
conditions, drugs, dairy or allergies.
