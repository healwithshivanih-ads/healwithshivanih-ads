#!/usr/bin/env python3
"""Auto-draft NEXT WEEK's menu for a client — feedback-integrated, structured.

The weekly replacement for fortnightly meal-plan letters (coach decision
2026-06-12): one Sonnet call reads the plan (tiers, pattern, current menu),
the client (preferences, avoid-list), and EVERYTHING that happened since
last week — check-ins, poll replies, quick notes, coach dish-edits
(amendments), MSQ movement, travel flags — and returns a structured week
(days × slots) plus a one-line client-voiced change_note.

The draft lands on plan.app_menu_pending for coach review in the studio;
nothing reaches the client until Approve.

Reads JSON from stdin:
  { "client_id": str, "plan_slug": str, "target_week": int, "dry_run": bool }

Writes JSON to stdout:
  { "ok": bool, "week": int, "change_note": str, "usage": {...}, "error": str }
"""
from __future__ import annotations

import json
import os
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import yaml

SCRIPTS_DIR = Path(__file__).resolve().parent
FMDB_ROOT = SCRIPTS_DIR.parent.parent / "fm-database"
sys.path.insert(0, str(FMDB_ROOT))
sys.path.insert(0, str(SCRIPTS_DIR))

from atomic_write import write_text_atomic  # noqa: E402
from catalogue_dishes import catalogue_dish_names, priority_dish_names  # noqa: E402
from meal_foods import relevant_meal_foods  # noqa: E402
from menu_hygiene import scrub_menu_days, snap_menu_days  # noqa: E402
from fmdb.plan.menu_vs_plan import clashing_recipe_titles, fix_menu_days, prompt_block as plan_cut_block, reduced_items  # noqa: E402

try:
    from lab_nutrient_priorities import lab_nutrient_priorities  # noqa: E402
except Exception:  # pragma: no cover
    lab_nutrient_priorities = lambda c: {}  # noqa: E731

# Single source of truth for the protein contraindication scan (kidney / low
# eGFR / high creatinine / gout / high urate / decompensated liver). Keeps the
# drafter's suppression decision in lockstep with the plan generator, the
# letter, and the coach-side menu strip (clientProteinFloor in
# menu-nutrients.ts).
try:
    from protein_logic import calc_protein_target  # noqa: E402
except Exception:  # pragma: no cover
    calc_protein_target = None  # type: ignore


# ── nutrient targets (protein floor + lab-driven priorities) ─────────────────
#
# Closes the loop on menu balancing: instead of only FLAGGING a thin week in
# the coach's review (menu-nutrients.ts), we tell the drafter the client's
# protein floor and which nutrients their labs say they're low on, so the
# menu comes out balanced and targeted in the first place.

_PROTEIN_G_PER_KG = 1.4          # menu floor for a typical client (matches the
                                 # coach-side strip; deficit/stretch lives in the
                                 # letter target, not this menu floor)
_PROTEIN_G_PER_KG_RENAL = 0.8    # capped when uric acid / kidney is flagged
_FIBRE_FLOOR_G = 25

# food hints so the AI grounds each priority nutrient in real Indian dishes
_NUTRIENT_FOODS = {
    "iron": "dark leafy greens, sprouted moong, jaggery, sesame, dates, ragi",
    "b12": "curd/yogurt, paneer, fermented idli/dosa/dhokla, eggs (if eaten), nutritional yeast",
    "folate": "leafy greens, sprouts, legumes, beetroot",
    "vitamin-d": "sun-exposed mushrooms, eggs (if eaten), fortified milk",
    "magnesium": "millets, nuts, seeds, dark greens, banana",
    "calcium": "ragi, sesame (til), curd, paneer, amaranth greens",
    "zinc": "pumpkin seeds, sesame, legumes, cashews",
    "potassium": "banana, coconut water, leafy greens, beans",
    "omega-3": "flaxseed, chia, walnuts, mustard oil, fish (if eaten)",
    "protein": "dals, sprouts, paneer, curd, eggs (if eaten)",
    "vitamin-c": "amla, lemon, capsicum, guava, seasonal citrus",
}

_RENAL_NEEDLES = ("uric acid", "creatinine", "egfr", "bun", "urea")


def _client_weight_kg(client: dict) -> float | None:
    m = client.get("measurements")
    if isinstance(m, dict):
        try:
            w = float(m.get("weight_kg"))
            if w > 20:
                return w
        except (TypeError, ValueError):
            pass
    for k in ("latest_weight_kg", "current_weight_kg", "weight_kg"):
        try:
            w = float(client.get(k))
            if w > 20:
                return w
        except (TypeError, ValueError):
            pass
    wl = client.get("weight_loss")
    if isinstance(wl, dict):
        try:
            w = float(wl.get("starting_weight_kg"))
            if w > 20:
                return w
        except (TypeError, ValueError):
            pass
    return None


def _protein_suppressed(client: dict) -> bool:
    """True when protein must be moderated, not maximised (project
    protein-management rule).

    Delegates to protein_logic.calc_protein_target so the drafter's decision
    stays in exact lockstep with the plan generator, the letter, and the coach
    strip — and, crucially, catches the cases a flag-only scan misses: a low
    eGFR (<60) or high creatinine that carries a 'low'/'suboptimal' flag rather
    than 'high' (e.g. a stage-3 CKD client), plus gout / renal condition text.
    Falls back to the old flag-scan if protein_logic is unavailable."""
    if calc_protein_target is not None:
        try:
            t = calc_protein_target(client)
            return bool(t and t.get("suppressed"))
        except Exception:  # pragma: no cover
            pass
    for m in client.get("lab_markers") or []:
        if not isinstance(m, dict):
            continue
        name = str(m.get("marker_name") or "").lower()
        flag = str(m.get("flag") or "").lower()
        if flag == "high" and any(n in name for n in _RENAL_NEEDLES):
            return True
    return False


def _day_target_lines(client: dict, target_week: int | None, pattern: str | None = None) -> list[str] | None:
    """New-app clients (app_shell: v2) only: the client's confirmed day target
    (scripts/day_targets.py), so each day is BUILT to the grams the app shows
    beside the menu. None for everyone else, whose menus stay as they were
    until the coach moves them over."""
    if client.get("app_shell") != "v2":
        return None
    try:
        from day_targets import day_targets

        t = day_targets(client, target_week, pattern)
    except Exception:
        return None
    if t.get("status") != "ok":
        return None
    kcal = t.get("kcal_now") or 0
    out = ["- Build EVERY day so its one-person portions add up close to these daily grams "
           "(the client's app shows the day's total beside them, so a gap shows):"]
    p = t.get("protein")
    if p:
        out.append(f"  - Protein: {p['low']} to {p['high']} g" if p["low"] != p["high"] else f"  - Protein: about {p['low']} g — do NOT go over")
    cs = t.get("carb_share")
    if cs and kcal:
        out.append(f"  - Carbs: {round(kcal * cs[0] / 4)} to {round(kcal * cs[1] / 4)} g")
    fs = t.get("fat_share")
    if fs and kcal:
        out.append(f"  - Fat: {round(kcal * fs[0] / 9)} to {round(kcal * fs[1] / 9)} g")
    if t.get("fibre"):
        out.append(f"  - Fibre: about {t['fibre']} g")
    out.append("  Size portions to reach these (a bigger dal bowl, an extra roti, a curd, sprouts "
               "or egg side); never invent a portion a person would not eat.")
    out.append("  - Nuts and seeds (almonds, walnuts, brazil nut, pumpkin / sesame / flax seeds): "
               "at most ONE small serving a day in total (about 6 almonds, or 1 tbsp seeds) — "
               "not at every snack. They are the easiest way to overshoot the fat figure.")
    return out


_MENU_MACROS = None


def _menu_macros():
    """The app's menu-grams engine in Python (menu_macros.py, parity-pinned)."""
    global _MENU_MACROS
    if _MENU_MACROS is None:
        from menu_macros import MenuMacros

        _MENU_MACROS = MenuMacros()
    return _MENU_MACROS


_UNIT_WORD = {"piece": "1", "bowl": "1 bowl", "glass": "1 glass", "tbsp": "1 tbsp"}


def _catalogue_with_grams(names: list[str]) -> list[str]:
    """'Toor dal (1 bowl): protein 7 g, carbs 19 g, fat 3 g' for each catalogue
    dish with known grams, so the drafter can CHOOSE dishes and portions that
    add up to the day's target. Names without grams are listed bare."""
    mm = _menu_macros()
    out = []
    for n in names:
        hit = mm.recipe(n)
        unit = (hit or {}).get("portion") or {}
        line = mm.per_portion_line(n, _UNIT_WORD[unit["unit"]]) if unit.get("unit") in _UNIT_WORD else None
        out.append(line or n)
    return out


def _check_days(days: list, target: dict) -> tuple[list[dict], list[str]]:
    """Each drafted day's grams (exactly as the app will add them up) against
    the target. Returns (per-day totals, plain misses for a fix-up pass)."""
    mm = _menu_macros()
    kcal = target.get("kcal_now") or 0
    bands = {}
    if target.get("protein"):
        bands["protein_g"] = (target["protein"]["low"], target["protein"]["high"])
    if target.get("carb_share") and kcal:
        bands["carbs_g"] = (round(kcal * target["carb_share"][0] / 4), round(kcal * target["carb_share"][1] / 4))
    if target.get("fat_share") and kcal:
        bands["fat_g"] = (round(kcal * target["fat_share"][0] / 9), round(kcal * target["fat_share"][1] / 9))
    if target.get("fibre"):
        bands["fibre_g"] = (target["fibre"], None)
    totals, misses = [], []
    for i, d in enumerate(days):
        dishes = [str(sl.get("dish") or "") for sl in (d.get("slots") or []) if isinstance(sl, dict)]
        t = mm.day(dishes)
        totals.append({"day": i + 1, **t})
        for k, (lo, hi) in bands.items():
            name = k[:-2]
            if t[k] < lo * 0.92:
                misses.append(f"Day {i + 1}: {name} {t[k]} g, needs {lo}{f' to {hi}' if hi and hi != lo else ''} g (add about {lo - t[k]} g)")
            elif hi and t[k] > hi * 1.08:
                misses.append(f"Day {i + 1}: {name} {t[k]} g, over the {hi} g ceiling (cut about {t[k] - hi} g)")
    return totals, misses


def _grams_audit(days: list) -> list[dict]:
    """Every drafted meal through the grams check (menu_grams_audit.py): a line
    the app would count wrong — a seasoned recipe for a plain food, a portion
    it misreads, a meal that adds up to an impossible figure. Recorded on the
    pending menu for the coach, and the high ones go to the fix-up pass."""
    try:
        from menu_grams_audit import audit_components

        mm = _menu_macros()
        out: list[dict] = []
        for i, d in enumerate(days):
            for sl in (d.get("slots") or []) if isinstance(d, dict) else []:
                if not isinstance(sl, dict):
                    continue
                comps = mm.split(str(sl.get("dish") or ""))
                for f in audit_components(mm, comps, str(sl.get("slot") or "")):
                    if f["severity"] in ("high", "medium"):
                        out.append({"day": i + 1, "slot": str(sl.get("slot") or ""), **f})
        return out
    except Exception as e:  # noqa: BLE001 — never block a draft on the check itself
        print(f"[week-menu] grams audit failed: {e}", file=sys.stderr)
        return []


def _plan_clashes(days: list, cut: dict) -> list[dict]:
    """Foods the plan cuts that the draft still serves (menu_vs_plan.py):
    biscuits on any menu, wheat on a gluten-free trial, a food on the plan's
    eat-less list. Recorded next to the grams findings, the same shape, and
    sent to the fix-up pass. cl-014, 8 Dec 2026."""
    try:
        from fmdb.plan.menu_vs_plan import menu_clashes

        return [
            {"day": c["day"], "slot": str(c.get("slot") or ""), "rule": "menu.vs_plan", "severity": "high",
             "line": c["component"], "detail": f"the plan cuts {c['detail']}"}
            for c in menu_clashes([{"week": None, "days": days}], cut) if c.get("kind") == "food"
        ]
    except Exception as e:  # noqa: BLE001 — never block a draft on the check itself
        print(f"[week-menu] plan-clash check failed: {e}", file=sys.stderr)
        return []


def _clash_misses(findings: list[dict]) -> list[str]:
    return [
        f"Day {f['day']} {f['slot']}: '{f['line']}' — {f['detail']}. Replace it with a whole food, or the "
        "plan's own named swap if it gives one (e.g. a gluten-free millet biscuit)."
        for f in findings
    ]


def _grams_misses(findings: list[dict]) -> list[str]:
    return [
        f"Day {f['day']} {f['slot']}: '{f['line']}' — {f['detail']}. Rewrite that item with one plain "
        "portion the app can read (e.g. '1 cup', '2 pieces', '1 small bowl', '2 tbsp') and the food named plainly."
        for f in findings if f["severity"] == "high"
    ]


def _nutrient_targets_block(client: dict, target_week: int | None = None, pattern: str | None = None) -> list[str]:
    """Prompt lines: protein/fibre floors + lab-driven nutrient emphasis."""
    dt_lines = _day_target_lines(client, target_week, pattern)
    if dt_lines:
        lines_dt = list(dt_lines)
        priorities = lab_nutrient_priorities(client)
        if priorities:
            ranked = sorted(priorities, key=lambda t: -priorities[t])[:5]
            lines_dt.append("- This client's recent labs are LOW on: " + "; ".join(
                f"{t.replace('-', ' ')} ({_NUTRIENT_FOODS.get(t, '')})" for t in ranked) +
                ". Lean the week toward dishes naturally rich in these.")
        return lines_dt
    weight = _client_weight_kg(client)
    suppressed = _protein_suppressed(client)
    lines: list[str] = []

    if weight:
        gpk = _PROTEIN_G_PER_KG_RENAL if suppressed else _PROTEIN_G_PER_KG
        floor = round(weight * gpk)
        if suppressed:
            lines.append(
                f"- Protein: aim for ~{floor} g/day (MODERATE — a raised uric-acid/kidney "
                f"marker means do NOT push high protein; keep dals/legumes reasonable, "
                f"avoid loading extra paneer/eggs/meat)."
            )
        else:
            lines.append(
                f"- Protein: EVERY day must reach at least ~{floor} g "
                f"(≈1.4 g/kg). Anchor at least two meals a day with a concentrated "
                f"protein — dal/sprouts (1 full bowl), paneer, tofu, curd, eggs (if "
                f"eaten) — never a grain + vegetable day with no real protein. A thin "
                f"protein day is not acceptable; add a paneer/tofu/curd side to lift it."
            )
    else:
        lines.append(
            "- Protein: anchor every main meal with a real protein source "
            "(dal, sprouts, paneer, curd, eggs if eaten), not grain + veg alone."
        )

    lines.append(
        f"- Fibre: aim for ~{_FIBRE_FLOOR_G} g/day — whole grains/millets, "
        f"legumes, plenty of vegetables and some fruit."
    )

    priorities = lab_nutrient_priorities(client)
    if suppressed:
        priorities.pop("protein", None)
    if priorities:
        ranked = sorted(priorities, key=lambda t: -priorities[t])[:5]
        hints = "; ".join(
            f"{t.replace('-', ' ')} ({_NUTRIENT_FOODS.get(t, '')})" for t in ranked
        )
        lines.append(
            "- This client's recent labs are LOW on: " + hints + ". "
            "Lean the week toward dishes naturally rich in these — weave them in "
            "as normal meals, do not single them out to the client."
        )
    return lines


def _load_dotenv() -> None:
    try:
        from dotenv import load_dotenv  # type: ignore

        load_dotenv(FMDB_ROOT / ".env", override=True)
    except Exception:
        envp = FMDB_ROOT / ".env"
        if envp.exists():
            for line in envp.read_text().splitlines():
                line = line.strip()
                if line and not line.startswith("#") and "=" in line:
                    k, _, v = line.partition("=")
                    os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))


# Weekly auto-draft menus run on Haiku — the coach approves every draft in the
# studio before any client sees it, and the harder downstream siblings (grocery,
# week-recipes) already run on Haiku over these same dishes. Sonnet was ~4x the
# cost on the only recurring per-client-per-week AI cron. Override per-run with
# FMDB_WEEK_MENU_MODEL=claude-sonnet-4-6 if a richer draft is ever wanted.
MODEL = os.environ.get("FMDB_WEEK_MENU_MODEL", "claude-haiku-4-5")

_TOOL = {
    "name": "record_week_menu",
    "description": "Record next week's menu and the client-voiced change note.",
    "input_schema": {
        "type": "object",
        "properties": {
            "days": {
                "type": "array",
                "minItems": 7,
                "maxItems": 7,
                "items": {
                    "type": "object",
                    "properties": {
                        "slots": {
                            "type": "array",
                            "items": {
                                "type": "object",
                                "properties": {
                                    "slot": {"type": "string"},
                                    "dish": {
                                        "type": "string",
                                        "description": (
                                            "The meal, with an explicit household portion on EVERY component, "
                                            "written 'Component (qty) + Component (qty)'. "
                                            "e.g. 'Masoor dal (1 bowl) + jowar bhakri (2) + ridge gourd sabzi (1 cup)'. "
                                            "Every component must be a DISH the client eats, in the order she eats "
                                            "them — the FIRST component is always the headline dish (the app shows "
                                            "it as the meal's title). Never list a raw tempering spice (garlic, "
                                            "ginger, turmeric, cumin, mustard seeds, hing, black pepper, etc.) as "
                                            "its own '+'-joined component — those belong inside the dish's recipe, "
                                            "not as a standalone item. Never use narrative connectors like "
                                            "'then:' or '—' inside the string — components are joined ONLY by "
                                            "' + ', nothing else. BAD: 'Garlic (1 clove) + ginger (1/2 tsp) + lime "
                                            "juice (1 tsp) pre-meal shot (small cup) — then: Pointed gourd sabzi "
                                            "(3/4 cup) + Rajma (1/2 cup)'. GOOD: 'Pointed gourd sabzi (3/4 cup) + "
                                            "Rajma (1/2 cup) + Kodo millet (3/4 cup) + small kachumber salad "
                                            "(small bowl)'."
                                        ),
                                    },
                                },
                                "required": ["slot", "dish"],
                            },
                        }
                    },
                    "required": ["slots"],
                },
            },
            "change_note": {
                "type": "string",
                "description": "ONE warm sentence to the client: what changed this week and why, anchored in THEIR feedback. Empty string if nothing notable changed.",
            },
        },
        "required": ["days", "change_note"],
    },
}

def _tenure_lines(plan: dict, target_week: int) -> list:
    """Continuation context for the drafter.

    `target_week` restarts at 1 whenever a successor plan publishes, so without
    this the model drafts week 1 for a client who has been eating this way for
    months — reintroducing dishes as though they were new and writing a
    change_note that reads like a fresh start. Detected from `supersedes` plus
    the `…-plan-N-…` slug, the same two signals render-client-letter.py uses.

    Returns [] for a first plan, so those prompts are byte-identical to before.
    """
    import re as _re

    # `supersedes` is the ONLY evidence of continuation. The slug's plan-N is
    # the coach's naming and cannot be trusted for this: Nidhi's FIRST plan is
    # `nidhi-plan-2-…` (there was never a plan-1), so a slug test alone would
    # have told the drafter her opening week was a continuation. Slug is used
    # for the label only.
    supersedes = str(plan.get("supersedes") or "").strip()
    if not supersedes:
        return []
    m = _re.match(r"^(.+?)-plan-(\d+)-(.+)$", str(plan.get("slug") or ""))
    phase_n = int(m.group(2)) if m else None

    phase_label = f"phase {phase_n}" if phase_n else "a later phase"
    return [
        "",
        f"⟶ CONTINUING CLIENT — this is WEEK {target_week} OF {phase_label.upper()}, not week "
        f"{target_week} of her life with this plan.",
        "She has already eaten months of menus in this framework. So:",
        "- Vary harder than usual. A dish she has had many times is not a fresh idea just "
        "because it is absent from the CURRENT MENU above.",
        "- The change_note must NOT read like a beginning ('welcome', 'to start with', "
        "'we're introducing'). She is carrying on; write it that way.",
        "- Her established therapeutic staples stay — those are the point — but rotate the "
        "everyday sabzis, millets and dals more aggressively than a first-phase week.",
    ]


SYSTEM = """You are drafting NEXT WEEK's menu for a functional-medicine client in India, as their coach Shivani would.

HARD RULES:
1. Stay strictly inside the plan's food framework: dishes built from the EAT-FREELY list; SOMETIMES items at most twice in the week; NEVER use anything on the LEAVE-OUT list or the client's avoid list. Respect the dietary preference absolutely.
2. Keep the same slot structure as the current menu (same slot names, same number of slots per day).
3. VARIATION, not novelty: rotate and vary the current menu's dishes; you may introduce 2-4 new dishes that fit the framework, but the week should feel familiar. Keep preparation simple — everyday Indian home cooking, no exotic ingredients. EXCEPTION: if the CURRENT menu contains any porridge-style breakfast, do NOT carry it forward for "familiarity" — replace it this week per rule 7b. The porridge ban always wins over this familiarity rule.
4. FEEDBACK IS LAW: if the client or coach signalled anything (rushed mornings, disliked a dish, digestive reaction, travel), adjust the menu accordingly and say so in the change_note. Coach dish-edits in the amendment log are strong preference signals — keep those changes.
5. If a TRAVEL window overlaps this week, make those days restaurant-survivable (simple, widely available dishes) and note it.
6. change_note speaks TO the client, warmly, ≤30 words, no clinical jargon, no lab values. Example: "Swapped your breakfasts to 5-minute options since mornings have been rushed — and kept the khichdi dinners you loved."
7. Repeat dishes across the week where natural (Indian households batch-cook) — 4-5 distinct breakfasts is better than 7.
7b. CRITICAL — NO PORRIDGE-STYLE BREAKFASTS (ragi porridge, oats porridge, dalia, upma-as-porridge, any "grain cooked soft in milk/water" prep) ANYWHERE in this week's menu — most Indian clients find them unappealing and quietly stop eating them. This applies even if a porridge dish is already sitting in the CURRENT menu — remove it, don't just repeat it. Use moong dal chilla, besan cheela, poha, idli/dosa, vegetable paratha, sprouts, or egg preparations (if the client eats eggs) instead. The ONLY exception: the client's own words (feedback, session notes, or a direct request) explicitly say they like or ask for a named porridge dish — the dish merely being present in an old menu does NOT count as this exception.
8. PORTIONS ARE EXPLICIT — every component of every dish carries a clear single-serving household quantity in brackets: "(1 bowl)", "(2)", "(1 cup)", "(small bowl)", "(30 g)", "(1 tbsp)". Write each dish as "Component (qty) + Component (qty)". This lets the app show portions on every meal and estimate calories. Use realistic one-person portions (this plan is weight-aware) — never leave a component without a quantity.
9. THERAPEUTIC FOODS ARE MEALS, NOT REMEDIES — when a CONDITION-APPROPRIATE THERAPEUTIC FOODS list is provided, weave those foods into the week as REAL DISHES in the slot where they fit (e.g. a kitchari dinner, a glass of spiced buttermilk with lunch, an Agni-reset light dinner). They are part of this client's protocol and the menu is where she receives them — do not list them separately. Keep them occasional and natural (1-3 times across the week, not daily), and always with explicit portions. ONLY genuine foods eaten as a dish qualify (kitchari, spiced buttermilk, dal soups, rasam, vegetable dishes). NEVER put a medicinal tea, tonic, kashayam, kadha, churan, decoction, or single-herb preparation (e.g. "arjuna heart tonic tea") into a meal slot — those are remedies handled on the supplement/remedy layer, not meal components. Every meal component must be a food a family would recognise as part of a meal.
10. NUTRIENT-BALANCE THE WEEK — a NUTRIENT TARGETS block gives this client's protein floor, fibre floor, and the nutrients their labs say they're low on. Build the week so EVERY day reaches the protein floor — anchor at least two meals each day with a concentrated protein (dal/sprouts in a full bowl, paneer, tofu, curd, egg if eaten), never a grain+vegetable day with no real protein — and clear the fibre floor, and quietly favour dishes rich in the flagged low nutrients. This is a balancing constraint, NOT a licence to break rule 1 (framework), rule 7b (no porridge), or the client's diet/avoid rules — those always win. If the protein note says MODERATE (raised uric acid / kidney marker), do the opposite: keep protein reasonable, never loaded. Never mention grams, nutrients, or lab values to the client — the change_note stays warm and food-first.
11. GRAINS — DON'T STRIP WHEAT AND RICE BY DEFAULT. Whole-wheat roti/phulka/chapati and rice are normal Indian staples and the DEFAULT base of the menu. Use millets (jowar, ragi, bajra, foxtail, kodo, sama) for VARIETY and rotation across the week — NOT as a wholesale replacement for wheat and rice. Favour millets / low-GI grains as the primary base ONLY when this client's conditions include a metabolic indication (insulin resistance, prediabetes, diabetes, PCOS, fatty liver) OR active weight-loss — check the NUTRIENT TARGETS / framework for that signal. For a client WITHOUT such an indication, an all-millet, no-wheat, no-white-rice week is WRONG: keep wheat roti and rice as everyday staples with millets sprinkled in for variety. Still rotate grains (rule: never the same grain at both lunch and dinner on one day).
12. SMALL SALAD WITH BOTH MAIN MEALS — every lunch and every dinner includes a small raw or lightly-steamed salad/kachumber (cucumber, tomato, carrot, beetroot, onion-lemon, sprouts) as a component, always with an explicit portion per rule 8 (e.g. "small kachumber salad (small bowl)"). NEVER add salad to breakfast, mid-morning, or evening/tea slots. Keep it small and simple, and honour the diet/avoid rules (no root veg for Vegetarian Jain). For elderly clients or anyone with weak digestion / functional dyspepsia, prefer a lightly-steamed or warm salad — especially at dinner — over a large bowl of cold raw greens.
13. CATALOGUE-FIRST (dish names) — a CATALOGUE DISHES list is provided in the user message. Name EVERY cookable main dish (breakfast dish, dal, sabzi, curry, khichdi, cheela, dosa/idli, roti, soup, rasam, pulao, etc.) with an EXACT title copied verbatim from that list, followed by the portion in brackets — so the client's app serves the curated recipe and photo instead of an AI-written one. Do NOT invent a descriptive dish name when a suitable catalogue dish exists (use "Tofu spinach curry" from the list, never "Tofu and spinach curry with capsicum"). Introduce a NEW dish name ONLY when the catalogue genuinely has nothing that fits a slot this client's framework or nutrient targets require — keep such inventions rare and name them short and literal. Trivial no-recipe items (plain fruit, nuts, curd, tea, buttermilk, a small salad, plain rice or roti) are named normally. This never overrides the framework, diet/avoid, protein/fibre, or no-porridge rules.
14. DISH COMPONENTS ARE DISHES, NOT INGREDIENTS — a "dish" string is a flat "Component (qty) + Component (qty)" list of things the client eats (a sabzi, a dal, a roti, a bowl of rice, a salad). NEVER list a raw tempering/spice ingredient (garlic, ginger, turmeric, cumin, mustard seeds, hing, curry leaves, black pepper, etc.) as its own component — those belong INSIDE the dish's recipe, not spelled out at the meal level. Any pre-meal ritual item (a digestive shot, a glass of warm water) that must appear must be written as its own clean "+"-joined component with a portion, exactly like any other component — never glued onto the next dish with a narrative connector. The string uses ONLY " + " between components; never write "then:", "—", or any other sequencing phrase inside it. The FIRST component is what the client's app shows as the meal's title, so it must always be the actual headline dish (the sabzi/dal/curry the meal is named for), never a garnish or spice.
15. FOOD CAUTIONS — PREPARATION AND FREQUENCY, NOT A BAN LIST. A FOOD CAUTIONS block may list foods that warrant care for THIS client's specific conditions (e.g. millets and raw brassicas in hypothyroidism, high-oxalate foods in calcium-oxalate stones). These are NOT banned and must NOT be stripped from the menu — most are genuinely good for this client in other ways, and over-restricting a client's food is its own harm. You have exactly two levers:
    (a) PREPARATION — where the block says "Always COOKED, never raw", that food may appear only in a cooked dish. It must not appear in the rule-12 raw salad/kachumber; use a lightly-steamed version or pick a different salad vegetable.
    (b) FREQUENCY — a cautioned food is an OCCASIONAL food, at most 2-3 times across the whole week. It must never be the week's default base. This is a hard limit ON TOP OF rule 11: if a cautioned grain (ragi/millet in a thyroid client, say) is used for rotation, it rotates a couple of times and wheat/rice/other grains carry the rest of the week. An all-ragi or all-millet week for a client with a goitrogen caution is WRONG even when rule 11's metabolic indication is also present — in that case rotate among the NON-cautioned low-GI options instead.
   Rule 1 (framework), the client's diet/avoid rules and rule 7b still outrank this. NEVER name the condition, the mechanism, or the word "caution" to the client — the change_note stays warm and food-first, exactly as rule 6 requires.
16. CYCLE PHASE — when a CYCLE PHASE THIS WEEK block is present, shape the week's food emphasis to the phase each day sits in, WITHOUT breaking any rule above (framework, diet/avoid, no-porridge, protein floor all outrank this):
    (a) luteal days (early_luteal / late_luteal): metabolism runs higher — meals slightly more substantial, anchored by slow-burning carbohydrates (millets within rule 11/15 limits, sweet potato, dal-heavy meals) and protein at EVERY meal; make the evening/tea snack a real, satisfying one (roasted chana, fruit + nuts, paneer cube) rather than skippable — this is the week premenstrual cravings and blood-sugar dips hit. NEVER tighten eating windows or lighten dinners on these days.
    (b) menstrual days: warm, cooked, comforting, iron-forward food (whole foods only — dals, palak, beetroot, dates, til/jaggery within the framework); gentler days, no aggressive variety.
    (c) follicular days: the lighter, fresher end of the framework — more sprouts, fresh preparations, lighter grains.
    (d) ovulatory days: bright fresh meals; favour cruciferous vegetables (cabbage, cauliflower, broccoli — cooked if a thyroid caution applies) to support estrogen clearance.
    Blend transitions naturally — a week that crosses from late_luteal into menstrual should soften as it goes, not flip styles mid-week. NEVER name phases, hormones, or cycle days in the change_note; if the phase shaped the week, say it food-first ("kept dinners heartier this week", "leaned into lighter fresh meals").
17. ALLERGIES + DAIRY ARE HARD RULES — the CLIENT block carries an ALLERGIES line and, when dairy is an issue, a DAIRY line. Never use an allergen, in any form. Follow the DAIRY line EXACTLY and let it override rule 10's protein anchors: for LACTOSE INTOLERANCE keep curd, paneer, buttermilk and ghee (and use lactose-free milk wherever milk is needed) — do not strip dairy wholesale; for a MILK-PROTEIN ALLERGY or an UNCONFIRMED dairy reaction use NO milk (lactose-free milk included), curd, buttermilk, raita, paneer, cheese or milk sweets — anchor protein with dal, sprouts, tofu, eggs/meat if eaten — and ghee only if the line says ghee is OK (otherwise cook in oil).
18. COACH'S PRIORITY DISHES — a PRIORITY DISHES list may be provided: catalogue dishes the coach specifically wants on clients' menus. When you introduce or rotate a dish under rule 3, take it from this list FIRST wherever one genuinely fits the slot, and name it with its EXACT title (rule 13). Aim for the count the PRIORITY DISHES line states for this client across the week, as DIFFERENT dishes spread over different days and meal slots; never use the same priority dish more than twice in the week, and never more than one priority dish in a single meal. This rule YIELDS to every rule above it: skip any priority dish that breaks the framework (rule 1), client or coach feedback (rule 4), a food caution (rule 15) or an allergy or dairy rule (rule 17), and use none at all if the client has reported gas, bloating or discomfort from sprouts or legumes. Fewer priority dishes that fit beats the full count forced in."""


def _plans_root() -> Path:
    env = os.environ.get("FMDB_PLANS_DIR")
    return Path(env).expanduser().resolve() if env else Path.home() / "fm-plans"


def _target_week_dates(weeks: list, target_week: int) -> list:
    """Best-effort ISO dates for the 7 days of the target week.

    A redraft of an existing week uses that week's own day_dates; a new week
    extrapolates from the latest week that has dates. Empty list when the
    menu carries no usable dates — the cycle block is then simply omitted.
    """
    import datetime as _dt

    def _parse(ds):
        try:
            return _dt.date.fromisoformat(str(ds)[:10])
        except Exception:
            return None

    dated = []
    for w in weeks or []:
        dds = [_parse(x) for x in (w.get("day_dates") or [])]
        if w.get("week") and dds and dds[0]:
            dated.append((int(w["week"]), dds[0]))
    if not dated:
        return []
    for wnum, first in dated:
        if wnum == target_week:
            start = first
            break
    else:
        latest_week, latest_first = max(dated)
        start = latest_first + _dt.timedelta(days=7 * (target_week - latest_week))
    return [start + _dt.timedelta(days=i) for i in range(7)]


def _cycle_week_block(client: dict, weeks: list, target_week: int) -> list[str]:
    """Per-day cycle phases for the target week, or [] when not applicable.

    Total by design (any failure → no block, menu drafts as before). Uses the
    same fmdb source of truth as the exercise gate and recipe scorer, with
    the same high-confidence gate — computed per DAY because a menu week
    routinely straddles a phase boundary (and often the period itself).
    """
    try:
        from fmdb.plan.exercise_screen import current_cycle_phase
        from fmdb.plan.models import Client as _Client

        if current_cycle_phase(client or {}) is None:
            # Not a high-confidence menstruating client today — no block.
            # (Checking today, not day 1 of the target week, keeps the gate
            # identical across every phase-keyed surface.)
            return []
        days = _target_week_dates(weeks, target_week)
        if not days:
            return []
        raw = {k: v for k, v in (client or {}).items() if v is not None}
        import datetime as _dt
        base = {
            "client_id": "phase-probe", "name": "probe", "sex": "",
            "age_band": "", "intake_date": _dt.date.today(),
            "created_at": _dt.date.today(), "updated_at": _dt.date.today(),
            "updated_by": "probe",
        }
        model = _Client.model_validate({**base, **raw})
        lines: list[str] = []
        phases_seen: list[str] = []
        for d in days:
            ctx = model.cycle_context(on_date=d) or {}
            phase = ctx.get("phase")
            if not isinstance(phase, str):
                return []
            lines.append(
                f"- {d.strftime('%a %d %b')}: {phase.replace('_', ' ')}"
                f" (cycle day {ctx.get('cycle_day')})"
            )
            if phase not in phases_seen:
                phases_seen.append(phase)
        if "menstrual" in phases_seen and phases_seen[0] != "menstrual":
            lines.append("- Note: her period is expected to start DURING this week — soften the back half accordingly.")
        return lines
    except Exception:
        return []


def _published_file(plan_slug: str) -> Path | None:
    d = _plans_root() / "published"
    cands = sorted(d.glob(f"{plan_slug}-v*.yaml"), reverse=True)
    return cands[0] if cands else None


def _recent_feedback(client_id: str, days: int = 14) -> list[str]:
    """Compact feedback lines from the last N days of sessions."""
    out: list[str] = []
    sess_dir = _plans_root() / "clients" / client_id / "sessions"
    if not sess_dir.exists():
        return out
    cutoff = (datetime.now(timezone.utc) - timedelta(days=days)).strftime("%Y-%m-%d")
    for f in sorted(sess_dir.glob("*.yaml"), reverse=True)[:40]:
        try:
            s = yaml.safe_load(f.read_text()) or {}
        except Exception:
            continue
        date = str(s.get("date") or "")
        if date < cutoff:
            continue
        ci = s.get("checkin_response") or {}
        if ci:
            line = f"[{date} check-in] rating {ci.get('rating')}/5"
            if ci.get("feel"):
                line += f"; says: {str(ci['feel'])[:200]}"
            if ci.get("concerns"):
                line += f"; concerns: {str(ci['concerns'])[:200]}"
            out.append(line)
        pr = s.get("poll_response") or {}
        if pr and not ci:
            out.append(f"[{date} poll] {pr.get('dim')}={pr.get('score')} ({str(pr.get('raw_text'))[:80]})")
        msq = s.get("msq_response") or {}
        if msq:
            out.append(f"[{date} MSQ] total {msq.get('total')} ({msq.get('band')})")
        tr = s.get("travel_response") or {}
        if tr:
            if tr.get("cancelled"):
                out.append(f"[travel] cancelled on {date} — client is back home")
            else:
                out.append(f"[travel] {tr.get('from')} to {tr.get('to')} — {tr.get('context')}")
        pc = str(s.get("presenting_complaints") or "")
        if "quick_note" in pc or "[source: client" in pc:
            out.extend(_thread_messages(pc, date))
    return out[:15]


# WhatsApp threads accumulate into ONE session's presenting_complaints, newest
# appended at the BOTTOM, blocks separated by '---'. The original code did
# `pc.split("\n\n", 1)[-1][:250]`, which takes 250 characters from the TOP of
# that thread — i.e. the OLDEST message, usually the intake-invite we sent
# weeks ago — and threw the rest away. That is how Naz's meal journal (sitting
# ~6,300 characters in) never reached the menu generator: the model was being
# shown a stale outbound link and nothing else. Parse the thread into real
# messages, keep the CLIENT's own inbound ones, and hand over the most recent
# in the order they were sent.
# 2200, not 900: a real food journal runs longer than it looks. Naz's was 1,806
# characters and the part the menu generator most needs — the week's dinner
# rotation — sat at char 1,367 onward, so a 900 cap silently dropped exactly the
# content this whole function exists to deliver. Voice-note transcripts run to
# ~2,000. Six messages at this cap is ~1.5k tokens of prompt, which is nothing
# against the 466 dish names already in there.
_MSG_CHARS = 2200  # per message
_MAX_MSGS = 6      # newest N inbound messages per session


def _thread_messages(pc: str, date: str) -> list[str]:
    msgs: list[str] = []
    for block in pc.split("\n---\n"):
        # Only the client's own words. Our outbound sends are noise here, and
        # feeding them back invites the model to echo our phrasing as if the
        # client had said it.
        if "whatsapp_outbound" in block:
            continue
        if "whatsapp_webhook" not in block and "[source: client" not in block:
            continue
        body_lines = [
            ln for ln in block.splitlines()
            if ln.strip()
            and not ln.lstrip().startswith("[plan:")
            and not ln.lstrip().startswith("[window:")
            and not ln.lstrip().startswith("[attachment:")
            and not ln.startswith("WhatsApp message from")
        ]
        stamp = ""
        for i, ln in enumerate(body_lines):
            if ln.startswith("Received:"):
                stamp = ln.replace("Received:", "").strip()[:16]
                body_lines = body_lines[i + 1:]
                break
        body = "\n".join(body_lines).strip()
        if not body:
            continue
        if len(body) > _MSG_CHARS:
            body = body[:_MSG_CHARS].rstrip() + " …"
        msgs.append(f"[{stamp or date} client] {body}")
    return msgs[-_MAX_MSGS:]


def main() -> None:
    _load_dotenv()
    payload = json.loads(sys.stdin.read() or "{}")
    client_id = payload.get("client_id") or ""
    from _api_guard import refuse_if_expired
    refuse_if_expired(client_id, "generate-week-menu.py")
    plan_slug = payload.get("plan_slug") or ""
    target_week = int(payload.get("target_week") or 0)
    # Maintenance seasonal regen (2026-09-07): `season` injects a seasonal rule
    # into the prompt; `apply_live` writes the result straight to the live
    # app_menu (no pending / coach approval) + stamps season + refresh date.
    # Both default off, so the normal weekly-draft path is unchanged.
    season = (payload.get("season") or "").strip().lower()
    apply_live = bool(payload.get("apply_live"))
    if not client_id or not plan_slug or target_week < 1:
        print(json.dumps({"ok": False, "error": "client_id, plan_slug, target_week required"}))
        return

    pf = _published_file(plan_slug)
    if not pf:
        print(json.dumps({"ok": False, "error": f"published plan not found: {plan_slug}"}))
        return
    plan = yaml.safe_load(pf.read_text()) or {}
    menu = plan.get("app_menu") or {}
    weeks = menu.get("weeks") or []
    if not weeks:
        print(json.dumps({"ok": False, "error": "plan has no app_menu yet — publish/migrate first"}))
        return

    client_yaml = _plans_root() / "clients" / client_id / "client.yaml"
    client = yaml.safe_load(client_yaml.read_text()) if client_yaml.exists() else {}

    nutrition = plan.get("nutrition") or {}
    # current menu rendered compactly for the prompt
    cur_lines: list[str] = []
    for w in weeks[-2:]:
        cur_lines.append(f"Week {w.get('week')}:")
        for di, d in enumerate(w.get("days") or []):
            slots = ", ".join(f"{s.get('slot')}: {s.get('dish')}" for s in (d.get("slots") or []))
            if slots:
                cur_lines.append(f"  Day {di + 1}: {slots}")

    # coach dish-edits = strong signals
    edits = [
        a.get("summary", "")
        for a in (plan.get("amendments") or [])
        if a.get("field") == "app_menu" and a.get("by") != "system"
    ][-6:]

    feedback = _recent_feedback(client_id)

    # Cycle phase per day of the TARGET week (rule 16). The initial menu is
    # already cycle-aware (generate-app-menu.py via rcl._cycle_block); this
    # was the gap — a 12-week plan spans ~3 cycles, and the weekly redraft
    # was phase-blind. High-confidence menstruating clients only: stale LMP,
    # irregular cycles, peri/postmenopause and male clients get no block and
    # the menu drafts exactly as before.
    cycle_lines = _cycle_week_block(client, weeks, target_week)

    # Condition-appropriate therapeutic foods to weave in AS DISHES — these are
    # the kitchen_remedy / vegetable_juice foods (kitchari, buttermilk, …) that
    # the app no longer surfaces as standalone remedies on a detailed plan
    # (coach directive 2026-06-15). The menu is where the client receives them.
    mfoods = relevant_meal_foods(plan, client)
    mfood_lines = [f"- {f['name']} — {f['why']}" for f in mfoods]

    # The negative half of the same question (rule 15). `relevant_meal_foods`
    # above says what this client's conditions call FOR; this says what they
    # call for care with. Optional import so a stripped checkout is unaffected.
    try:
        from food_cautions import live_cautions, prompt_block
        _caution_lines = prompt_block(live_cautions(client, plan))
    except Exception:
        _caution_lines = ""
    # The plan's own "eat less" list: never offer a catalogue dish cooked with
    # a seasoning it cuts (cl-911: Masala Roasted Chana on a low-salt plan).
    _cut = reduced_items(nutrition, plan.get("lifestyle_practices"))
    _cut_titles = {t.lower() for t in clashing_recipe_titles(_cut)}
    cat_names = [n for n in catalogue_dish_names(client.get("dietary_preference") or "") if n.lower() not in _cut_titles]
    # New-app clients: the confirmed day target the menu is built to.
    dt_target = None
    if client.get("app_shell") == "v2":
        try:
            from day_targets import day_targets as _dt

            _t = _dt(client, target_week, nutrition.get("pattern"))
            dt_target = _t if _t.get("status") == "ok" else None
        except Exception:
            dt_target = None
    # Rule 18. Vegetarian-leaning clients get the higher target: for them these
    # dishes carry protein, iron and folate the rest of the menu is short on.
    _dp = (client.get("dietary_preference") or "").lower()
    prio_names = [n for n in priority_dish_names(_dp) if n.lower() not in _cut_titles]
    _veg_leaning = "non" not in _dp and any(w in _dp for w in ("vegan", "veg", "egg"))  # as recipe_select.veg_leaning
    prio_target = 4 if _veg_leaning else 2

    # Rule 17. This drafter used to see `foods_to_avoid` only — never the
    # allergy list — while rule 10 told it to anchor protein with paneer and
    # curd. allergy_prompt_line also carries the dairy line (milk-protein
    # allergy vs lactose intolerance, fmdb/plan/dairy.py).
    from fmdb.plan.allergies import allergy_prompt_line  # noqa: E402
    allergy_lines = allergy_prompt_line(client).splitlines()

    user = "\n".join(
        [
            f"CLIENT: dietary preference: {client.get('dietary_preference') or 'not stated'}; "
            f"avoid: {client.get('foods_to_avoid') or 'none listed'}; "
            # cl-014, 8 Dec 2026: "Morning tea and biscuit", her non-negotiable,
            # was served word for word every day while her plan cut maida and
            # named a gluten-free swap. Keep the habit, in the plan's form.
            f"non-negotiables (keep the habit, in the form the plan allows — where the plan names a swap, "
            f"serve the swap; a non-negotiable never brings back a food the plan cuts): "
            f"{client.get('non_negotiables') or 'none'}; "
            f"city: {client.get('city') or 'India'}",
            *[f"{ln} (rule 17)" for ln in allergy_lines],
            "",
            f"PLAN FRAMEWORK — pattern: {nutrition.get('pattern') or ''}",
            f"EAT FREELY: {', '.join(nutrition.get('add') or [])}",
            f"LEAVE OUT: {', '.join(nutrition.get('reduce') or [])}",
            *([plan_cut_block(_cut)] if _cut else []),
            f"Meal timing: {nutrition.get('meal_timing') or ''}",
            "",
            "CONDITION-APPROPRIATE THERAPEUTIC FOODS (weave these in as real dishes — rule 9):",
            *(mfood_lines or ["none for this client"]),
            "",
            "FOOD CAUTIONS FOR THIS CLIENT'S CONDITIONS (rule 15 — preparation and "
            "frequency levers only, these are NOT banned foods):",
            _caution_lines or "none for this client",
            "",
            "NUTRIENT TARGETS FOR THIS CLIENT (rule 10 — balance the week to these):",
            *_nutrient_targets_block(client, target_week, nutrition.get("pattern")),
            "",
            "CATALOGUE DISHES — name every cookable main dish with one of these EXACT titles (rule 13):",
            *(["Grams are for the portion shown; scale them with the portion you write."] if dt_target else []),
            ("\n".join(_catalogue_with_grams(cat_names)) if dt_target else ", ".join(cat_names)),
            "",
            *(["PRIORITY DISHES (rule 18 — aim for "
               f"{prio_target} different ones across the week, only where they fit):",
               ", ".join(prio_names), ""] if prio_names else []),
            "CURRENT MENU (vary from this):",
            *cur_lines,
            "",
            "COACH DISH-EDITS (keep these preferences):",
            *(edits or ["none"]),
            "",
            "CLIENT FEEDBACK SINCE LAST WEEK:",
            *(feedback or ["none recorded"]),
            *(["", "CYCLE PHASE THIS WEEK (rule 16 — shape food emphasis, never name it to the client):"]
              + cycle_lines if cycle_lines else []),
            "",
            f"Draft WEEK {target_week}.",
            *_tenure_lines(plan, target_week),
        ]
    )

    if payload.get("dry_run"):
        print(json.dumps({"ok": True, "week": target_week, "change_note": "(dry run)", "dry_run": True, "prompt_chars": len(user)}))
        return

    if season:
        user = (
            f"SEASON: It is {season} in India right now. Favour {season}-appropriate "
            f"produce and cooking, and prefer catalogue recipes tagged '{season}' or "
            f"'all' over ones tagged only for other seasons. Keep the plan's framework, "
            f"diet rules and no-porridge rule intact — this is a seasonal refresh of a "
            f"MAINTENANCE menu, a familiar steady set, not a brand-new protocol.\n\n"
        ) + user

    from anthropic_client import build_client  # noqa: E402

    client_api = build_client()
    try:
        resp = client_api.messages.create(
            model=MODEL,
            max_tokens=4096,
            system=SYSTEM,
            tools=[_TOOL],
            tool_choice={"type": "tool", "name": "record_week_menu"},
            messages=[{"role": "user", "content": user}],
        )
    except Exception as e:  # noqa: BLE001
        print(json.dumps({"ok": False, "error": f"API call failed: {e}"}))
        return

    if resp.stop_reason == "max_tokens":
        print(json.dumps({"ok": False, "error": "output truncated — not saved"}))
        return
    tool_input: dict[str, Any] | None = None
    for block in resp.content:
        if getattr(block, "type", "") == "tool_use":
            tool_input = block.input  # type: ignore[assignment]
            break
    if not tool_input or not tool_input.get("days"):
        print(json.dumps({"ok": False, "error": "model returned no menu"}))
        return

    # A supplement is not food. The drafter reads last week's menu for
    # continuity, so once a capsule lands in a meal slot the AI copies it
    # forward every week — rule 9's "no remedies in meal slots" never
    # converges on its own. Deterministic pass, after the model, before disk.
    dropped_supplements = scrub_menu_days(tool_input["days"])
    if dropped_supplements:
        print(f"[week-menu] supplement doses removed: {dropped_supplements}", file=sys.stderr)

    # Snap embellished dish names back onto their catalogue titles. The prompt
    # hands the model the catalogue's own titles and tells it to reuse them
    # exactly (rule 13); it obeys for most dishes and decorates the rest —
    # "Clear vegetable broth" for the library's "Everyday Vegetable Broth".
    # Every decorated name is a dish that opens with no method for the client
    # AND an AI recipe the coach is later asked to promote, a near-duplicate of
    # a recipe she already owns. Deterministic, after the model, before disk —
    # and narrow: a name that adds an INGREDIENT ("Besan chilla with methi")
    # is left alone, because that is a different dish, not a decorated one.
    snapped = snap_menu_days(tool_input["days"])
    if snapped:
        print(f"[week-menu] dish names snapped to catalogue titles: {snapped}", file=sys.stderr)
    # The menu follows the plan's own eat-less list whatever the model wrote.
    _followed = fix_menu_days(tool_input["days"], _cut)
    if _followed:
        print(f"[week-menu] changed to follow the plan: {_followed}", file=sys.stderr)
    if not any(isinstance(d, dict) and (d.get("slots") or []) for d in tool_input["days"]):
        print(json.dumps({"ok": False, "error": "menu had no food left after hygiene pass"}))
        return

    # Built to the target (new-app clients): add each day up exactly as the
    # app will, and give the model ONE chance to fix the days that miss —
    # portions and sides only. What still misses is recorded for the coach.
    target_check = None
    fix_resp = None
    if dt_target:
        totals, misses = _check_days(tool_input["days"], dt_target)
        misses = misses + _grams_misses(_grams_audit(tool_input["days"])) + _clash_misses(_plan_clashes(tool_input["days"], _cut))
        if misses:
            fix_user = (
                user
                + "\n\nYOUR DRAFT (as JSON):\n" + json.dumps(tool_input["days"], ensure_ascii=False)
                + "\n\nDAY CHECK — these days miss this client's daily grams, counted with the "
                "catalogue grams listed above:\n- " + "\n- ".join(misses)
                + "\n\nReturn the WHOLE week again with these days fixed. Change portions and "
                "sides only (a bigger dal bowl, an extra roti, a curd / paneer / sprouts side, "
                "fewer nuts or less ghee); keep the same dishes wherever you can, and every rule above. "
                "An item marked 'the plan cuts' is replaced, not resized."
            )
            try:
                fix_resp = client_api.messages.create(
                    model=MODEL,
                    max_tokens=4096,
                    system=SYSTEM,
                    tools=[_TOOL],
                    tool_choice={"type": "tool", "name": "record_week_menu"},
                    messages=[{"role": "user", "content": fix_user}],
                )
                fixed = next((b.input for b in fix_resp.content if getattr(b, "type", "") == "tool_use"), None)
                if fix_resp.stop_reason != "max_tokens" and fixed and fixed.get("days"):
                    scrub_menu_days(fixed["days"])
                    snap_menu_days(fixed["days"])
                    fix_menu_days(fixed["days"], _cut)
                    if any(isinstance(d, dict) and (d.get("slots") or []) for d in fixed["days"]):
                        new_totals, new_misses = _check_days(fixed["days"], dt_target)
                        new_misses = new_misses + _grams_misses(_grams_audit(fixed["days"])) + _clash_misses(_plan_clashes(fixed["days"], _cut))
                        if len(new_misses) <= len(misses):
                            tool_input = fixed
                            totals, misses = new_totals, new_misses
            except Exception as e:  # noqa: BLE001 — the first draft still stands
                print(f"[week-menu] fix-up pass failed: {e}", file=sys.stderr)
        # Then the deterministic fit: portions moved and a protein side added
        # so each day lands on the target (portion_fit.py). Diet-safe sides
        # only; vegetables never cut.
        try:
            from portion_fit import fit_week

            fits = fit_week(tool_input["days"], dt_target, client, _menu_macros())
            totals, misses = _check_days(tool_input["days"], dt_target)
            added = [f"Day {i + 1}: {f['added']}" for i, f in enumerate(fits) if f.get("added")]
        except Exception as e:  # noqa: BLE001 — the draft still stands
            print(f"[week-menu] portion fit failed: {e}", file=sys.stderr)
            added = []
        target_check = {"days": totals, "misses": misses, "sides_added": added}

    grams_audit = _grams_audit(tool_input["days"]) + _plan_clashes(tool_input["days"], _cut)
    if grams_audit:
        print(f"[week-menu] {len(grams_audit)} meal(s) with grams that don't add up", file=sys.stderr)

    # re-read the plan fresh (avoid clobbering concurrent panel edits)
    plan = yaml.safe_load(pf.read_text()) or {}
    now_iso = datetime.now(timezone.utc).isoformat()
    if apply_live:
        # Maintenance seasonal refresh — write straight to the LIVE app_menu (a
        # single steady seasonal week) + stamp season & refresh date. No pending,
        # no coach approval (coach decision 2026-09-07). The hygiene passes above
        # already errored out on a broken menu, so only a clean menu reaches here.
        am = plan.get("app_menu") or {}
        am["weeks"] = [{"week": 1, "day_dates": None, "days": tool_input["days"]}]
        am["season"] = season or am.get("season")
        am["seasonal_refreshed_at"] = now_iso[:10]
        am["synced_from"] = "seasonal_auto"
        am["synced_at"] = now_iso
        if grams_audit:
            am["grams_audit"] = grams_audit  # no approval step here: launch check reads it
        else:
            am.pop("grams_audit", None)
        plan["app_menu"] = am
        plan.pop("app_menu_pending", None)
        change_note = str(tool_input.get("change_note") or "").strip()
    else:
        plan["app_menu_pending"] = {
            "week": target_week,
            "days": tool_input["days"],
            "change_note": str(tool_input.get("change_note") or "").strip(),
            "generated_at": now_iso,
            "inputs_summary": f"{len(feedback)} feedback signals, {len(edits)} coach edits",
            **({"target_check": target_check} if target_check else {}),
            **({"grams_audit": grams_audit} if grams_audit else {}),
        }
        change_note = plan["app_menu_pending"]["change_note"]
    write_text_atomic(pf, yaml.safe_dump(plan, sort_keys=False, width=100, allow_unicode=True))

    usage_entry = None
    try:
        from fmdb.usage import log_usage  # noqa: E402

        usage_entry = log_usage(
            client_id=client_id,
            script="generate-week-menu.py",
            model=MODEL,
            usage=resp.usage,
            notes=f"week {target_week} auto-draft for {plan_slug}",
        )
        if fix_resp is not None:
            log_usage(
                client_id=client_id,
                script="generate-week-menu.py",
                model=MODEL,
                usage=fix_resp.usage,
                notes=f"week {target_week} target fix-up for {plan_slug}",
            )
    except Exception:
        pass

    print(
        json.dumps(
            {
                "ok": True,
                "week": target_week,
                "applied": apply_live,
                "season": season or None,
                "change_note": change_note,
                "usage": usage_entry,
                "error": None,
            }
        )
    )


if __name__ == "__main__":
    # Top-level guard: any unhandled exception (build_client auth, a bad plan
    # write, etc.) must surface as clean JSON on stdout — never a bare traceback
    # that the caller sees only as "produced no output" (the silent cl-009
    # failure, 2026-06-29). Full traceback still goes to stderr for the log.
    try:
        main()
    except Exception as e:  # noqa: BLE001
        import traceback

        traceback.print_exc(file=sys.stderr)
        print(json.dumps({"ok": False, "error": f"generate-week-menu crashed: {type(e).__name__}: {e}"}))
