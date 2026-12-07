#!/usr/bin/env python3
"""Generate a recipe pack for a client's CURRENT app menu (weekly cadence).

Reads JSON from stdin:
  {
    "client_id": "cl-006",
    "plan_slug": "geetika-plan-1-2026-05-09-cl-006",
    "weeks": [{"week": 5, "days": [{"dow":"Mon","slots":[{"slot":"Lunch","dish":"..."}]}]}],
    "dietary_preference": "Non-vegetarian",
    "foods_to_avoid": "tomato",
    "dry_run": false
  }

Writes JSON to stdout: { ok, path, count, usage, error }

One Haiku call (tool-use) returns concise Indian home recipes for every
DISTINCT COOKABLE main dish on the menu. Rendered to
meal-plans/<plan_slug>-recipes.md in the exact `### ✦ Title / **Ingredients:**
/ **Method:**` shape the app's parseRecipes() reads. Mirrors
generate-grocery-list.py: menu is the source of truth, model never invents
dishes off-menu, dietary preference + avoid-list are absolute.
"""
from __future__ import annotations

import json
import os
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

SCRIPTS_DIR = Path(__file__).resolve().parent
FMDB_ROOT = SCRIPTS_DIR.parent.parent / "fm-database"
sys.path.insert(0, str(FMDB_ROOT))
sys.path.insert(0, str(SCRIPTS_DIR))

from atomic_write import write_text_atomic  # noqa: E402
from locale_profile import locale_directive  # noqa: E402
from model_output import usable_dicts  # noqa: E402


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


MODEL = "claude-haiku-4-5"

# Recipes are generated in batches of this many distinct dishes so the output
# can never overflow the 8192-token cap (a whole multi-week menu in one call
# truncated and saved nothing — the bug this fixes). Mirrors the per-week
# batching in the grocery sibling, with a recursive retry-smaller on top.
DISHES_PER_CALL = 12

_TOOL = {
    "name": "record_recipes",
    "description": "Record the home recipes for the menu's cookable dishes.",
    "input_schema": {
        "type": "object",
        "properties": {
            "recipes": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "title": {"type": "string", "description": "Dish name, Title Case"},
                        "serves": {"type": "string", "description": "always '1' (single serving, matching the dish's stated portion)"},
                        "time": {"type": "string", "description": "e.g. '20 min'"},
                        "ingredients": {"type": "array", "items": {"type": "string"}},
                        "method": {"type": "array", "items": {"type": "string"}},
                        "tip": {"type": "string"},
                    },
                    "required": ["title", "ingredients", "method"],
                },
            }
        },
        "required": ["recipes"],
    },
}

SYSTEM = """You are writing simple, authentic Indian home recipes for a functional-medicine client, grounded strictly in their prescribed weekly menu.

HARD RULES:
1. Write a recipe for every DISTINCT COOKABLE main/side dish on the menu — curries, sabzis, dals, khichdis, cheelas, rotis, stews, omelettes/bhurji, poriyals, chutneys, soups. SKIP trivial no-cook items (plain nuts, a piece of fruit, plain curd, tea/coffee, protein shake, methi water, plain boiled eggs) — they need no recipe.
2. NEVER invent dishes that aren't on the menu. If a menu cell combines several dishes ("fish curry + green-bean poriyal + quinoa"), write a SEPARATE recipe for each cookable component.
3. Respect the dietary preference and the avoid-list ABSOLUTELY — if a dish says "no tomato", the recipe uses no tomato. Never introduce a forbidden ingredient.
4. Methods are concise home-cook steps (4-9 numbered steps), Indian kitchen technique + names (tadka, bhuno, dahi, jeera, haldi). Quantities are for EXACTLY 1 serving (a single portion) — set serves = "1" — and they MUST match the portion the dish states: if the dish says "tofu 100g", use 100 g tofu (not 150 g); if it says "(1 cup)" / "(1 bowl)", make that one serving. Units per LOCALE in the user message (metric for India, US units for a US-based client). NEVER scale to 2 servings.
5. Deduplicate ONLY exact repeats: if the IDENTICAL dish recurs across days, write it once. But dishes with DIFFERENT names are DIFFERENT recipes — "Chana masala", "Chana-spinach", and "Chickpea-spinach curry" are three separate recipes; NEVER merge similar-but-differently-named dishes into one.
6. Cover EVERY cookable dish — do NOT cap or trim the set to keep it short. If the menu has 30 distinct cookable dishes, write 30 recipes.
7. TITLE each recipe to match its menu dish name closely (dish "Chickpea-spinach curry" → title "Chickpea Spinach Curry"), with NO extra parenthetical alternate names — the app links a recipe to a dish by matching the title's words against the dish, so a decorated title ("Chana Palak (Chickpea & Spinach)") fails to link. Sort alphabetically by title.
8. INGREDIENT FIDELITY — the recipe must BE the dish the menu names, not a reinvention. The headline ingredients are exactly the ones the dish names and no others: "Tofu and spinach curry" = tofu + spinach — do NOT add a different or extra headline vegetable or protein the dish doesn't name (no capsicum, no mushroom, no paneer, no mixed veg unless the dish says so). Only basic aromatics and pantry staples may be added: onion, tomato, ginger, garlic, green chilli, jeera, haldi, mustard seeds, oil/ghee, salt, lemon, coriander. If the dish states a quantity for an ingredient, use exactly that quantity. The name, the ingredients, and the method must all describe the SAME dish."""


def _collect_dishes(payload: dict[str, Any]) -> list[str]:
    seen: list[str] = []
    for wk in payload.get("weeks") or []:
        for day in wk.get("days") or []:
            for s in day.get("slots") or []:
                d = (s.get("dish") or "").strip()
                if d and d not in seen:
                    seen.append(d)
    return seen


def _covered_predicate(payload: dict[str, Any]):
    """How to decide "the catalogue already answers this dish".

    Prefer the caller's own verdict. recipes.ts resolves each dish with the very
    matcher the client app uses — bracket-aware component splitting, the "— then:"
    sequence connective, the consistency gate — against the library GATED to this
    client. When it sends `covered_dishes`, skip ⊆ resolve holds by construction
    rather than by approximation.

    That matters because this module's own splitter is a deliberately partial
    mirror: it takes the literal first component, so a slot written "lime juice
    (1 tsp) pre-meal shot — then: Turai sabzi (3/4 cup) + …" keys on the lime
    shot, finds nothing, and pays to rewrite a Turai sabzi the app was already
    serving from the catalogue. Chasing byte-parity by copying primaryDishPart
    into Python is the trap the docstring below warns about; letting the side
    that owns the matcher answer the question is the way out.

    Falls back to the local scan for callers that send nothing (the CLI, tests),
    where over-generating is the safe direction.
    """
    covered = payload.get("covered_dishes")
    if isinstance(covered, list) and covered:
        exact = {c for c in covered if isinstance(c, str)}
        return lambda d: d in exact
    titles = _catalogue_titles(payload.get("catalogue_titles"))
    if not titles:
        return lambda d: False
    return lambda d: _catalogue_covers(d, titles)


def _catalogue_covers(dish: str, titles: list[str]) -> bool:
    """True only when the catalogue answers the dish's HEADLINE component.

    Must agree with what the CLIENT APP actually resolves, which is
    `primaryDishPart` — the first component that names a dish — NOT any component.
    Judging on any component skipped 81 real dishes: "BBQ chicken (~80g) + brown
    rice + kachumber salad" matched the catalogue's kachumber salad, so no recipe
    was written, while the app looked up "BBQ chicken" and found nothing. The
    client would have opened the meal to an empty method.

    Two deliberate conservatisms, both chosen by measurement:

    * The FIRST component, not a full primaryDishPart re-implementation. Python's
      splitter is a stale mirror of the TS one, and a sixth copy of that logic is
      how the timing parsers drifted.
    * EXACT title match, not the fuzzy token-threshold used by the second-pass
      "still uncovered" check. Fuzzy left 27 dishes skipped-here-but-unresolved-in
      -the-app, because the TS side applies a consistency gate this does not.
      Chasing byte-parity between two matchers is the trap; requiring certainty is
      not. Exact skips 48% of dishes with zero real holes, measured across every
      published menu.

    Erring toward GENERATING costs a little money; erring toward skipping costs
    the client a method. That asymmetry decides the direction every time.
    """
    parts = _split_components(dish)
    head = parts[0] if parts else (dish or "")
    if not head:
        return False
    return _supp_key(head) in {_supp_key(t) for t in titles}


_CATALOGUE_TITLES: list[str] | None = None


def _catalogue_titles(supplied: list[str] | None = None) -> list[str]:
    """Every dish name the CATALOGUE already answers to FOR THIS CLIENT — recipe
    names plus home-remedy display names and aliases.

    The client app resolves a menu dish catalogue-first (recipe → remedy → this
    generated pack), so any dish the catalogue already covers will NEVER show the
    generated version. Asking the model to write it is pure waste: measured at
    391 of 652 distinct menu components (59%) across the published corpus.

    Skipping them also serves the standing design rule — prefer curated content,
    minimise AI-generated recipes. Fewer generated recipes is the goal, not a
    side effect.

    `supplied` is that list already GATED to what this client can see, computed
    by the caller (recipes.ts) with buildClientRecipeGate — the same gate the
    client app applies. Prefer it whenever it is present.

    Scanning the whole library here instead was a real hole, not a nicety. A Jain
    client who avoids onion and garlic cannot see a "Foxtail millet pulao" whose
    tempering names both, but this scan saw the file, called the dish covered,
    and skipped it — so nothing was written and her lunch reached the app with no
    method at all (cl-004, reported 2026-07-28). The disk scan below remains the
    fallback for callers that send no list (the CLI, tests), where
    over-generating is the safe direction.
    """
    if supplied:
        return [t for t in supplied if isinstance(t, str) and t.strip()]
    global _CATALOGUE_TITLES
    if _CATALOGUE_TITLES is not None:
        return _CATALOGUE_TITLES
    titles: list[str] = []
    root = SCRIPTS_DIR.parent.parent / "fm-database" / "data"
    try:
        import yaml  # type: ignore

        for f in (root / "_recipes").glob("*.yaml"):
            try:
                d = yaml.safe_load(f.read_text(encoding="utf-8"))
            except Exception:
                continue
            if not isinstance(d, dict):
                continue
            if isinstance(d.get("name"), str):
                titles.append(d["name"])
            # Recipe aliases carry the coach's OWN menu wording ("Roasted chana"
            # for "Masala Roasted Chana"). Reading only `name` made adding an
            # alias a no-op, so the same dish kept being regenerated every week.
            for a in d.get("aliases") or []:
                if isinstance(a, str):
                    titles.append(a)
        for f in (root / "home_remedies").glob("*.yaml"):
            try:
                d = yaml.safe_load(f.read_text(encoding="utf-8"))
            except Exception:
                continue
            if not isinstance(d, dict):
                continue
            if isinstance(d.get("display_name"), str):
                titles.append(d["display_name"])
            for a in d.get("aliases") or []:
                if isinstance(a, str):
                    titles.append(a)
    except Exception as e:  # pragma: no cover
        # Catalogue unreadable — fall back to generating everything rather than
        # silently shipping a menu with no methods at all.
        print(f"WARN: catalogue unreadable, not skipping: {e}", file=sys.stderr)
        return []
    _CATALOGUE_TITLES = titles
    return titles


def _build_user(payload: dict[str, Any], dishes: list[str]) -> str:
    lines: list[str] = []
    lines.append(locale_directive(payload.get("country"), "recipe"))
    pref = payload.get("dietary_preference") or ""
    avoid = payload.get("foods_to_avoid") or ""
    if pref:
        lines.append(f"DIETARY PREFERENCE (absolute): {pref}")
    if avoid:
        lines.append(f"FOODS TO AVOID (never use): {avoid}")
    lines.append("\nMENU DISHES (write recipes for the cookable ones):")
    for d in dishes:
        lines.append(f"- {d}")
    return "\n".join(lines)


# ── coverage verification ────────────────────────────────────────────────────
# The whole point of this pack is that EVERY cookable dish the client sees has a
# recipe. The model, left to itself, silently merges near-identical dishes and
# trims the set (the bug: Krittika's "Chickpea-spinach curry" / "Chana-spinach"
# / "Mixed dal" got no recipe because it wrote one "Chana Masala" and stopped).
# So after generating we VERIFY coverage deterministically — using the EXACT
# title→dish match the client app uses (client-app.ts recipeFor / suppKey) — and
# re-ask the model for any dish still uncovered. Kept in lockstep with the TS:
# if that match rule changes, change it here too.
import re as _re  # noqa: E402

_DISH_PORTION_RE = _re.compile(
    r"\(\s*([^)]*?(?:\d|½|¼|¾|⅓|⅔|bowls?|cups?|glass(?:es)?|katori|tbsp|tsp|"
    r"teaspoons?|tablespoons?|pieces?|small|large|medium|\bml\b|grams?|\bg\b|"
    r"slices?|handful|palm)[^)]*?)\s*\)",
    _re.I,
)
_TITLE_STOP = {"with", "and", "the", "for", "style"}


def _split_bare(dish: str) -> list[str]:
    """Split on ' + ' but ONLY outside brackets.

    The TS splitter is bracket-aware; this mirror was not, and a portion
    annotation that itself contains a plus — "Paneer & spinach sabzi (~80 g
    paneer + 1 cup spinach)" — was shredded into "Paneer & spinach sabzi (~80 g
    paneer" and "1 cup spinach)". The head then keyed as
    `paneer spinach sabzi 80 g paneer`, matched no catalogue title, and the dish
    was regenerated every week even though the app served it from the catalogue.
    Measured 2026-07-28: this alone accounted for a large share of the
    written-but-never-shown recipes.
    """
    parts: list[str] = []
    buf: list[str] = []
    depth = 0
    i = 0
    while i < len(dish or ""):
        ch = dish[i]
        if ch == "(":
            depth += 1
        elif ch == ")":
            depth = max(0, depth - 1)
        if depth == 0 and dish[i : i + 3] == " + ":
            parts.append("".join(buf))
            buf = []
            i += 3
            continue
        buf.append(ch)
        i += 1
    parts.append("".join(buf))
    return parts


def _split_components(dish: str) -> list[str]:
    """Mirror of client-app.ts splitDishComponents: break a cell on ' + ' and
    lift portion-shaped '(…)' out of each component's title."""
    out: list[str] = []
    for s in _split_bare(dish or ""):
        s = s.strip()
        if not s:
            continue
        title = _DISH_PORTION_RE.sub(" ", s)
        title = _re.sub(r"\s+", " ", title).strip()
        out.append(title or s)
    return out


def _supp_key(s: str) -> str:
    """Mirror of client-app-supplements.ts suppKey."""
    s = s.lower()
    s = _re.sub(r"\([^)]*\)", " ", s)
    s = _re.sub(r"[^a-z0-9]+", " ", s)
    return s.strip()


def _dish_has_recipe(dish: str, titles: list[str]) -> bool:
    """True when a recipe TITLE would attach to this dish in the app — the same
    token rule as client-app.ts recipeFor: (almost) every ≥3-char title token
    must appear in the dish; long titles tolerate floor(n/3) missing tokens."""
    dk = _supp_key(dish)
    for t in titles:
        rk = _supp_key(t)
        if rk == dk:
            return True
        rtoks = [x for x in rk.split(" ") if len(x) >= 3 and x not in _TITLE_STOP]
        if not rtoks:
            continue
        misses = sum(1 for x in rtoks if x not in dk)
        thr = (len(rtoks) // 3) if len(rtoks) >= 3 else 0
        # Lockstep with client-app.ts buildLibraryRecipeResolver: reject a match
        # that has BOTH a missed recipe token AND an extra dish content-token —
        # that is a DIFFERENT dish ("Tofu Vegetable Curry" must NOT cover
        # "Tofu and spinach curry"). Such a dish stays UNCOVERED so it gets a
        # faithful generated recipe instead of a wrong library one.
        dtoks = [x for x in dk.split(" ") if len(x) >= 3 and x not in _TITLE_STOP]
        extra = sum(1 for x in dtoks if x not in rk)
        if misses <= thr and (misses == 0 or extra == 0):
            return True
    return False


def _distinct_components(dishes: list[str]) -> list[str]:
    seen: set[str] = set()
    out: list[str] = []
    for cell in dishes:
        for comp in _split_components(cell):
            k = comp.lower()
            if k not in seen:
                seen.add(k)
                out.append(comp)
    return out


def _uncovered(components: list[str], recipes: list[dict[str, Any]]) -> list[str]:
    titles = [(r.get("title") or "").strip() for r in recipes if (r.get("title") or "").strip()]
    return [c for c in components if not _dish_has_recipe(c, titles)]


SYSTEM_FILL = """You are writing simple, authentic Indian home recipes for a functional-medicine client.

You are given a list of menu items that STILL HAVE NO RECIPE. For EACH item that is a genuine COOKABLE dish (a curry, sabzi, dal, khichdi, cheela, roti, stew, omelette/bhurji, poriyal, chutney, soup, etc.), write exactly one recipe.

HARD RULES:
1. TITLE each recipe to match the item's own name closely — item "Chickpea-spinach curry" → title "Chickpea Spinach Curry". No extra parenthetical alternate names; the title's words must all appear in the item name so the app can link them.
2. Do NOT write a recipe for a trivial no-cook item: plain fruit, plain nuts/seeds, plain curd/yogurt, a drink (buttermilk, tea, milk, protein shake, infused water), a spice or garnish on its own (turmeric, cumin, cinnamon, ginger, lemon), a supplement, or a plain boiled egg. Simply omit those.
3. Respect the dietary preference and avoid-list ABSOLUTELY.
4. Methods are concise home-cook steps (4-9 steps), Indian technique + names. Quantities for 1-2 servings.
5. One recipe per distinct cookable item. Do not invent items not in the list."""


def _build_fill_user(payload: dict[str, Any], items: list[str]) -> str:
    lines: list[str] = []
    lines.append(locale_directive(payload.get("country"), "recipe"))
    pref = payload.get("dietary_preference") or ""
    avoid = payload.get("foods_to_avoid") or ""
    if pref:
        lines.append(f"DIETARY PREFERENCE (absolute): {pref}")
    if avoid:
        lines.append(f"FOODS TO AVOID (never use): {avoid}")
    lines.append("\nMENU ITEMS STILL MISSING A RECIPE (write one per cookable item, skip no-cook items):")
    for d in items:
        lines.append(f"- {d}")
    return "\n".join(lines)


def _render_md(plan_slug: str, recipes: list[dict[str, Any]]) -> str:
    out = ["# Recipes", ""]
    for r in sorted(recipes, key=lambda x: (x.get("title") or "").lower()):
        title = (r.get("title") or "").strip()
        if not title:
            continue
        out.append(f"### ✦ {title}")
        serves = (r.get("serves") or "").strip()
        time = (r.get("time") or "").strip()
        if serves or time:
            out.append(f"**Serves:** {serves or '1'} | **Time:** {time or '—'}")
        out.append("")
        out.append("**Ingredients:**")
        for ing in r.get("ingredients") or []:
            out.append(f"- {str(ing).strip()}")
        out.append("")
        out.append("**Method:**")
        for i, step in enumerate(r.get("method") or [], 1):
            out.append(f"{i}. {str(step).strip()}")
        tip = (r.get("tip") or "").strip()
        if tip:
            out.append("")
            out.append(f"**Tip:** {tip}")
        out.append("")
    return "\n".join(out) + "\n"


def _headings_on_disk(path: Path) -> int:
    """How many recipes the file on disk claims, by raw heading count.

    Deliberately dumber than _parse_existing_md: the shrink guard uses this so
    it stays honest even if the parser is the thing that broke.
    """
    try:
        return sum(1 for line in path.read_text(encoding="utf-8").splitlines() if line.startswith("### "))
    except OSError:
        return 0


def _parse_existing_md(path: Path) -> list[dict[str, Any]]:
    """Read a previously written pack back into recipe dicts.

    The pack is CUMULATIVE: it is the client's whole recipe library, built up
    week after week, and the app renders it as one list. But this script only
    ever sees the dishes on the CURRENT weeks, so writing its output straight
    over the file silently deletes every recipe from a week that has since
    rolled off the menu — cl-022 went 55 recipes -> 18 on 2026-08-09 that way,
    and the client noticed before we did. So we seed from what is already on
    disk and only ever add.

    Parses exactly what _render_md writes; anything it can't recognise is kept
    out rather than guessed at, and an unreadable file degrades to "no prior
    recipes" (we still write the new ones) rather than aborting the run.
    """
    try:
        text = path.read_text(encoding="utf-8")
    except FileNotFoundError:
        return []
    except OSError as e:  # noqa: BLE001
        print(f"[recipes] could not read existing pack ({e}) — starting empty", file=sys.stderr)
        return []

    recipes: list[dict[str, Any]] = []
    cur: dict[str, Any] | None = None
    section: str | None = None
    for raw in text.splitlines():
        line = raw.strip()
        if line.startswith("### "):
            if cur:
                recipes.append(cur)
            cur = {"title": line[4:].lstrip("✦ ").strip(), "ingredients": [], "method": []}
            section = None
            continue
        if cur is None:
            continue
        if line.startswith("**Serves:**"):
            # "**Serves:** 2 | **Time:** 20 min"
            body = line.replace("**Serves:**", "").strip()
            serves, _, time = body.partition("|")
            cur["serves"] = serves.strip()
            cur["time"] = time.replace("**Time:**", "").strip().lstrip("—").strip()
            continue
        if line.startswith("**Ingredients:**"):
            section = "ingredients"
            continue
        if line.startswith("**Method:**"):
            section = "method"
            continue
        if line.startswith("**Tip:**"):
            cur["tip"] = line.replace("**Tip:**", "").strip()
            section = None
            continue
        if not line:
            continue
        if section == "ingredients" and line.startswith("- "):
            cur["ingredients"].append(line[2:].strip())
        elif section == "method":
            step = line.split(". ", 1)[-1] if line[:1].isdigit() else line
            cur["method"].append(step.strip())
    if cur:
        recipes.append(cur)
    return [r for r in recipes if (r.get("title") or "").strip()]


def _recipes_for(client, payload, dishes, system=SYSTEM, build_user=_build_user):
    """Return (recipes, last_usage, truncated) for one batch of dishes.

    On a max_tokens stop with >1 dish, split the batch in half and recurse so a
    big batch can never lose output. A single dish that still truncates returns
    truncated=True (the caller fails loudly — we never save clipped work).

    `system` + `build_user` are parameterised so the same batching/retry engine
    drives both the initial pass and the coverage fill-in pass."""
    resp = client.messages.create(
        model=MODEL,
        max_tokens=8192,
        system=system,
        tools=[_TOOL],
        tool_choice={"type": "tool", "name": "record_recipes"},
        messages=[{"role": "user", "content": build_user(payload, dishes)}],
    )
    if resp.stop_reason == "max_tokens":
        if len(dishes) <= 1:
            return [], resp.usage, True
        mid = len(dishes) // 2
        a_rec, a_use, a_tr = _recipes_for(client, payload, dishes[:mid], system, build_user)
        if a_tr:
            return a_rec, a_use, True
        b_rec, b_use, b_tr = _recipes_for(client, payload, dishes[mid:], system, build_user)
        return a_rec + b_rec, (b_use or a_use), b_tr
    tool_input = None
    for block in resp.content:
        if getattr(block, "type", "") == "tool_use" and getattr(block, "name", "") == "record_recipes":
            tool_input = block.input  # type: ignore[assignment]
            break
    return ((tool_input or {}).get("recipes") or []), resp.usage, False


def _merge_recipes(all_recipes, seen, new_recipes):
    """Dedupe-merge by normalised title. Returns count actually added.

    Defensive, same posture as fmdb.ingest.staging: the model occasionally emits
    a bare string or null where a recipe object belongs. One bad element must
    never abort the batch — cl-006 lost its whole recipe pack on 2026-08-02 to a
    single non-dict here. `usable_dicts` skips it and says so on stderr (so the
    cron log shows what the model actually produced); everything well-formed
    still lands. A partial pack beats no pack: the client sees one dish fewer.

    The titleless check below stays local — it is about THIS merge (two entries
    with no title would collide on "" and shadow each other), not about shape.
    """
    added = 0
    for r in usable_dicts(new_recipes, "recipes", "recipe"):
        key = (r.get("title") or "").strip().lower()
        if not key:
            print(
                f"[recipes] skipping entry with no title — keys: "
                f"{sorted(r)[:8]}",
                file=sys.stderr,
            )
            continue
        if key not in seen:
            seen.add(key)
            all_recipes.append(r)
            added += 1
    return added


def main() -> None:
    _load_dotenv()
    payload = json.loads(sys.stdin.read() or "{}")
    client_id = payload.get("client_id") or ""
    from _api_guard import refuse_if_expired
    refuse_if_expired(client_id, "generate-week-recipes.py")
    plan_slug = payload.get("plan_slug") or ""
    weeks = payload.get("weeks") or []
    if not client_id or not plan_slug or not weeks:
        print(json.dumps({"ok": False, "error": "client_id, plan_slug and weeks are required", "path": None, "count": 0, "usage": None}))
        return

    plans_root = Path(os.environ.get("FMDB_PLANS_DIR") or (Path.home() / "fm-plans")).expanduser()
    out_path = plans_root / "clients" / client_id / "meal-plans" / f"{plan_slug}-recipes.md"

    if not _collect_dishes(payload):
        print(json.dumps({"ok": False, "error": "no dishes on the menu (principle-based plan?)", "path": None, "count": 0, "usage": None}))
        return

    if payload.get("dry_run"):
        # Report what would ACTUALLY be sent, i.e. after the catalogue skip —
        # a dry run that overstates the ask is worse than none, because it is
        # the number used to sanity-check spend before a real run.
        _all = _collect_dishes(payload)
        _is_covered = _covered_predicate(payload)
        _todo = [d for d in _all if not _is_covered(d)]
        print(json.dumps({
            "ok": True, "path": str(out_path), "count": len(_todo),
            "dishes_on_menu": len(_all), "skipped_already_in_catalogue": len(_all) - len(_todo),
            "usage": None, "error": None, "dry_run": True,
        }))
        return

    # Generate in batches of DISHES_PER_CALL distinct dishes so output can never
    # overflow the token cap. Accumulate + dedupe across batches, then ONE atomic
    # write at the end (the Fly-synced .md is never seen half-written).
    dishes = _collect_dishes(payload)
    # Catalogue-first: never pay to write a dish the catalogue already answers
    # FOR THIS CLIENT. See _covered_predicate for who decides and why.
    _is_covered = _covered_predicate(payload)
    _before = len(dishes)
    dishes = [d for d in dishes if not _is_covered(d)]
    _skipped = _before - len(dishes)
    if _skipped:
        print(
            f"[recipes] {_skipped}/{_before} dishes already in the catalogue — not generating those",
            file=sys.stderr,
        )
    # Seed from the pack already on disk — this file accumulates across weeks
    # and must never shrink (see _parse_existing_md). Dishes it already covers
    # are dropped from the ask too, so carrying history forward costs nothing.
    existing: list[dict[str, Any]] = _parse_existing_md(out_path)
    all_recipes: list[dict[str, Any]] = list(existing)
    seen: set[str] = {(r.get("title") or "").strip().lower() for r in all_recipes}
    if all_recipes:
        print(f"[recipes] carrying {len(all_recipes)} existing recipes forward", file=sys.stderr)
        _have = len(dishes)
        _titles = [(r.get("title") or "").strip() for r in all_recipes if (r.get("title") or "").strip()]
        dishes = [d for d in dishes if not _dish_has_recipe(d, _titles)]
        if _have != len(dishes):
            print(
                f"[recipes] {_have - len(dishes)}/{_have} dishes already in the pack — not regenerating those",
                file=sys.stderr,
            )
    # The client is built only when there is something to ask: a menu the
    # catalogue fully covers needs no API client at all (and CI has no httpx).
    client = None
    if dishes:
        from anthropic_client import build_client  # noqa: E402

        client = build_client()
    usage_entry = None

    def _log(usage):
        nonlocal usage_entry
        try:
            from fmdb.usage import log_usage  # noqa: E402

            usage_entry = log_usage(
                client_id=client_id,
                script="generate-week-recipes.py",
                model=MODEL,
                usage=usage,
                notes=f"recipe pack for {plan_slug}",
            )
        except Exception:
            pass

    for i in range(0, len(dishes), DISHES_PER_CALL):
        batch = dishes[i : i + DISHES_PER_CALL]
        try:
            recipes, usage, truncated = _recipes_for(client, payload, batch)
        except Exception as e:  # noqa: BLE001
            print(json.dumps({"ok": False, "error": f"API call failed: {e}", "path": None, "count": 0, "usage": None}))
            return
        if truncated:
            print(json.dumps({"ok": False, "error": "output truncated (max_tokens) on a single dish — not saved", "path": None, "count": 0, "usage": None}))
            return
        _merge_recipes(all_recipes, seen, recipes)
        _log(usage)

    # ── coverage fill-in ──────────────────────────────────────────────────────
    # Deterministically find every distinct cookable dish COMPONENT the app would
    # show that STILL has no matching recipe title, and re-ask the model for just
    # those. Loop until a pass adds nothing new (the model has judged the rest to
    # be no-cook items) or a small pass budget is spent — so genuine no-cook
    # items (fruit, nuts, drinks, garnishes, supplements) can't loop forever.
    components = _distinct_components(dishes)
    for _pass in range(3):
        missing = _uncovered(components, all_recipes)
        if not missing:
            break
        added_this_pass = 0
        for i in range(0, len(missing), DISHES_PER_CALL):
            batch = missing[i : i + DISHES_PER_CALL]
            try:
                recipes, usage, truncated = _recipes_for(
                    client, payload, batch, SYSTEM_FILL, _build_fill_user
                )
            except Exception:  # noqa: BLE001
                # A failed fill-in pass must not lose the recipes we already have.
                recipes, usage, truncated = [], None, False
            if truncated and len(batch) == 1:
                continue  # a single no-cook-ish item that overflows — just skip it
            added_this_pass += _merge_recipes(all_recipes, seen, recipes)
            if usage is not None:
                _log(usage)
        if added_this_pass == 0:
            break  # nothing left the model recognises as a cookable dish

    if not all_recipes:
        # Nothing to write is a real answer, not a failure: every cooked dish on
        # the menu already has a catalogue recipe (the app fills each dish from
        # the library), and what is left is fruit, nuts and drinks. cl-911, 7 Dec
        # 2026: 46 of 60 dishes in the catalogue, the other 14 were fruit-and-nut
        # snacks. Reporting ok:false left the pack file missing, so the 07:45
        # grocery-backfill re-asked the model for the same nothing every day.
        # An empty pack parses to zero recipes; the library still serves every
        # dish, and the file's mtime tells the sweep it is up to date.
        write_text_atomic(
            out_path,
            "<!-- No generated recipes needed: every cooked dish on this menu has a "
            "catalogue recipe, and the rest need no cooking. -->\n",
        )
        print(json.dumps({"ok": True, "path": str(out_path), "count": 0, "usage": usage_entry,
                          "error": None, "note": "nothing to write: catalogue covers every cooked dish"}))
        return

    # ── shrink guard ─────────────────────────────────────────────────────────
    # A pack that got SMALLER is the signature of the 2026-08-09 data loss: the
    # weeks rolled forward, this script only saw the live ones, and the write
    # deleted every recipe from the weeks behind it. The seeding above is the
    # actual fix; this is the backstop, because nothing else in the pipeline
    # treats "the client has fewer recipes than yesterday" as abnormal and the
    # client noticed before we did. Refuse the write and report loudly — the
    # pack on disk is always a safe thing to keep.
    #
    # Deliberately fails the run rather than writing a partial pack: a stale
    # complete pack beats a fresh truncated one, and the failure is what
    # summons a human. `allow_shrink` is the escape hatch for a genuine,
    # intentional rebuild.
    # Count the prior pack from the RAW file, not from `existing` — the guard
    # must not depend on the parser it exists to backstop. If _parse_existing_md
    # ever regresses and returns [], seeding silently yields a short pack and a
    # parser-derived prior_count would be 0, so the guard would wave through the
    # exact write it was built to stop.
    prior_count = _headings_on_disk(out_path)
    if not payload.get("allow_shrink") and len(all_recipes) < prior_count:
        print(json.dumps({
            "ok": False,
            "error": (
                f"recipe pack would shrink {prior_count} -> {len(all_recipes)} "
                f"for {plan_slug} — refusing to write (pass allow_shrink to override)"
            ),
            "path": str(out_path),
            "count": len(all_recipes),
            "prior_count": prior_count,
            "shrink_blocked": True,
            "usage": usage_entry,
        }))
        return

    still_missing = _uncovered(components, all_recipes)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    write_text_atomic(out_path, _render_md(plan_slug, all_recipes))
    print(json.dumps({
        "ok": True,
        "path": str(out_path),
        "count": len(all_recipes),
        "prior_count": prior_count,
        "uncovered": len(still_missing),
        "usage": usage_entry,
        "error": None,
    }))


if __name__ == "__main__":
    main()
