"""The menu must follow the plan's own "eat less" list.

cl-911, 7 Dec 2026: his plan said "eat fruit whole rather than as juice" and
named chaat masala and black salt as hidden salt, yet the menu builder served
"Pomegranate juice (Anar Ras)" four times and "Masala Roasted Chana" (a
catalogue recipe made with chaat masala AND black salt) four times. Nothing
compared the dishes, or the recipes behind them, with the plan's nutrition.

One reading of the plan, used everywhere:
  * `reduced_items(nutrition)` — which watched items the plan cuts. Salty
    seasonings and snacks (chaat masala, black salt, papad, pickle, namkeen)
    count when a `reduce` / `avoid` line names them; FRUIT juice counts when a
    `reduce` / `avoid` line names juice or an `add` line says whole fruit
    rather than juice. Ordinary salt is not on the list: it is counted, not cut.
  * `clashing_recipe_titles(reduced)` — catalogue recipes that use a MEASURED
    amount of a cut seasoning (not a pinch "to taste"), so the builders never
    offer them.
  * `fix_menu_days(days, reduced)` — the deterministic pass after the model and
    before disk: a fruit juice becomes the whole fruit; a component that names
    or is cooked with a cut item is rewritten to leave it out (or dropped when
    the slot has other food).
  * `menu_clashes(weeks, reduced)` — the same test, report-only, for plan-check.

Vegetable and herb juices (ash gourd, amla, wheatgrass) are remedies the coach
chooses on purpose and are left alone; only fruit juice is the "drink your
fruit" habit the plans steer away from.
"""
from __future__ import annotations

import functools
import glob
import re
from pathlib import Path
from typing import Any, Iterable

import yaml

DATA = Path(__file__).resolve().parents[2] / "data"

# key → (label for people, pattern over folded text)
SALTY: dict[str, tuple[str, re.Pattern[str]]] = {
    "chaat_masala": ("chaat masala", re.compile(r"chaat\s*masala", re.I)),
    "black_salt": ("black salt", re.compile(r"black\s*salt|kala\s*namak|sanchal", re.I)),
    "papad": ("papad", re.compile(r"\bpapad|\bpapadum|\bpoppadom|\bappalam", re.I)),
    "pickle": ("pickle", re.compile(r"\bpickle|\bachaar\b|\bachar\b|\bachar\s", re.I)),
    "namkeen": ("namkeen", re.compile(r"namkeen|bhujia|\bfarsan", re.I)),
}
# Foods (not seasonings) a plan's reduce/avoid line can name. cl-911, 8 Dec
# 2026: his reduce list named Lindor, sweets, ready masalas, bread, cheese,
# sauces, biryani and alcohol, and the reader saw none of them — only the six
# salty seasonings above. These are reported (plan-check, launch check) and
# scrubbed from the grocery list; the menu fixer does NOT rewrite them ("veg
# biryani, made without biryani" is no dish) — the coach swaps the dish.
CUT_FOODS: dict[str, tuple[str, re.Pattern[str]]] = {
    "chocolate": ("chocolate", re.compile(r"\bchocolates?\b|\blindor\b|dairy\s*milk|\bferrero\b|\bkit\s*kat\b|\btruffles?\b", re.I)),
    "sweets": ("sweets", re.compile(r"\bsweets\b|\bmithai\b|\bladd?oo?s?\b|\bbarfi\b|\bjalebi\b|gulab\s*jamun|\brasgull?a\b|\brasmalai\b|\bpeda\b", re.I)),
    "ready_masala": ("ready masalas", re.compile(r"ready[- ]?(?:made\s+)?masalas?|packaged\s+masalas?|masala\s+(?:packets?|mixes)|instant\s+masalas?|\bmdh\b|\beverest\b", re.I)),
    "bread": ("bread", re.compile(r"\bbreads?\b|\bpav\b", re.I)),
    "cheese": ("cheese", re.compile(r"(?<!cottage )\bcheese\b", re.I)),
    "sauces": ("sauces", re.compile(r"\bsauces?\b|\bketchup\b|\bmayonnaise\b|\bmayo\b", re.I)),
    "biryani": ("biryani", re.compile(r"\bbir(?:i)?yani\b", re.I)),
    "alcohol": ("alcohol", re.compile(r"\balcohol\b|\bbeer\b|\bwines?\b|\bwhisk(?:e)?y\b|\bvodka\b|\brum\b|\bliquor\b|\bspirits\b|\bcocktails?\b", re.I)),
}


class _Unless:
    """A pattern that does not count when `unless` also matches the same text:
    "biscuit" is cut, "gluten-free ragi biscuit" (the plan's own swap) is not."""

    def __init__(self, rx: re.Pattern[str], unless: re.Pattern[str]) -> None:
        self.rx, self.unless = rx, unless

    def search(self, text: str):  # same shape as re.Pattern.search for callers
        return None if self.unless.search(text) else self.rx.search(text)


# A grain or flour with no gluten: "ragi roti", "rice rava", "jowar biscuit".
_GF_WORD = re.compile(
    r"gluten[- ]?free|\bgf\b|millet|\bragi\b|nachni|\bjowar\b|\bbajra\b|\boats?\b|\bbesan\b|chickpea|\brice\b|"
    r"\bmakk?a?i\b|\bcorn\b|amaranth|rajgira|kuttu|buckwheat|quinoa|singhara|foxtail|\bkodo\b|\bsamai\b|"
    r"\bsanwa|sorghum|almond flour|coconut flour",
    re.I,
)
# Coach, 8 Dec 2026: "why are we recommending biscuits to any of our clients?"
# cl-014's menu served "Morning tea and biscuit" every day: her non-negotiable,
# copied word for word, while her plan cut maida and named a gluten-free swap.
# Never on any menu, whatever the plan says; the plan's own GF swap is allowed.
CUT_FOODS["refined_snacks"] = ("biscuits and maida snacks", _Unless(re.compile(
    r"\bbiscuits?\b|\bcookies?\b|\brusks?\b|\bkhari\b|\bcakes?\b|\bpastr(?:y|ies)\b|\bmaida\b", re.I), _GF_WORD))
# A plan with a gluten-free trial (a practice, or gluten / wheat on its cut
# list): the menu serves no wheat, suji, barley or wheat bread. cl-014's
# seasonal menu served "Whole-wheat roti" during her strict trial.
CUT_FOODS["gluten"] = ("gluten (wheat, suji, maida, barley)", _Unless(re.compile(
    r"\bwheat\b|\batta\b|\bmaida\b|\bsuji\b|\bsooji\b|\bsemolina\b|\brava\b|\brawa\b|\bdal(?:ia|iya)\b|\bbarley\b|"
    r"\bjau\b|\brye\b|\bseitan\b|\bcouscous\b|\bbulgur\b|\bpasta\b|\bnoodles?\b|\bvermicelli\b|\bsevai\b|\bseviyan\b|"
    r"\bbreads?\b|\bpav\b|\bbiscuits?\b|\bcookies?\b|\brusks?\b|\bparatha\b|\bnaan\b|\bphulka\b|\bchapath?i\b|"
    r"\broti\b|\bpuri\b|\bpoori\b|\bbhatura\b|\bkulcha\b", re.I), _GF_WORD))
_ALWAYS_CUT = ("refined_snacks",)
# "gluten" on a cut list; not "refined wheat" (that is maida, already cut).
_GLUTEN_CUT = re.compile(r"\bgluten\b(?![- ]?free)", re.I)
_GLUTEN_FREE = re.compile(r"gluten[- ]?free", re.I)

# Food words also read through a dish's recipe (a measured ingredient): a
# sandwich is made with bread. Dish-level foods (biryani, sweets) are not.
_CUT_IN_RECIPE = {"bread", "cheese", "sauces", "ready_masala", "chocolate"}
JUICE = re.compile(r"\bjuice\b|\bras\)|\bras\b(?!am)", re.I)
_JUICE_NEG = re.compile(r"\b(not|rather than|instead of|never|no|avoid|skip|watch|cut|less)\b", re.I)

# Fruit, so "Pomegranate juice" is a fruit juice and "Ash gourd juice" is not.
FRUITS = {
    "pomegranate": "Pomegranate seeds (small bowl)",
    "anar": "Pomegranate seeds (small bowl)",
    "orange": "Orange (1 medium)",
    "mosambi": "Mosambi (1, segments)",
    "sweet lime": "Sweet lime (1, segments)",
    "apple": "Apple (1 medium)",
    "watermelon": "Watermelon (1 bowl, cubed)",
    "pineapple": "Pineapple (1 small bowl)",
    "mango": "Mango (½ medium)",
    "grape": "Grapes (1 small bowl)",
    "papaya": "Papaya (1 cup, cubed)",
    "guava": "Guava (1 medium)",
    "musk melon": "Musk melon (1 bowl, cubed)",
    "kharbuja": "Musk melon (1 bowl, cubed)",
    "chikoo": "Chikoo (1)",
    "banana": "Banana (1 medium)",
    "fruit": "Seasonal fruit (1 portion, whole)",
}


def _lines(nutrition: Any, key: str) -> list[str]:
    v = nutrition.get(key) if isinstance(nutrition, dict) else getattr(nutrition, key, None)
    if isinstance(v, str):
        return [v]
    return [str(x) for x in (v or [])]


def _practice_text(practices: Any) -> str:
    out = []
    for p in practices or []:
        if isinstance(p, dict):
            out.append(f"{p.get('name') or ''} {p.get('details') or ''}")
        else:
            out.append(f"{getattr(p, 'name', '') or ''} {getattr(p, 'details', '') or ''}")
    return " ".join(out)


def reduced_items(nutrition: Any, practices: Any = None) -> dict[str, str]:
    """{key: label} of watched items this plan tells the client to cut.

    `practices` (the plan's lifestyle_practices) lets a gluten-free trial
    written as a practice cut gluten from the menu too."""
    out: dict[str, str] = {k: CUT_FOODS[k][0] for k in _ALWAYS_CUT}
    cut = _lines(nutrition, "reduce") + _lines(nutrition, "avoid")
    for line in cut:
        for key, (label, rx) in {**SALTY, **CUT_FOODS}.items():
            if key == "gluten":
                continue  # "maida" on a cut list is not a gluten-free trial
            if rx.search(line):
                out[key] = label
        if _GLUTEN_CUT.search(line):
            out["gluten"] = CUT_FOODS["gluten"][0]
    if _GLUTEN_FREE.search(_practice_text(practices) + " " + " ".join(_lines(nutrition, "pattern"))):
        out["gluten"] = CUT_FOODS["gluten"][0]
        if re.search(r"\bjuice", line, re.I):
            out["fruit_juice"] = "fruit juice"
    for line in _lines(nutrition, "add"):
        for m in re.finditer(r"\bjuice", line, re.I):
            # "eat it whole rather than as juice" — a "don't" word just before.
            if _JUICE_NEG.search(line[max(0, m.start() - 30): m.start()]):
                out["fruit_juice"] = "fruit juice"
    return out


def _measured(qty: Any) -> bool:
    return bool(re.search(r"\d", str(qty or "")))


def _norm(s: str) -> str:
    return re.sub(r"\s+", " ", re.sub(r"[^a-z0-9 ]", " ", s.lower())).strip()


@functools.lru_cache(maxsize=4)
def _recipe_index(data_dir: str) -> dict[str, tuple[str, str]]:
    """normalised name/alias → (display name, folded ingredient text)."""
    idx: dict[str, tuple[str, str]] = {}
    for f in glob.glob(str(Path(data_dir) / "_recipes" / "*.yaml")):
        try:
            r = yaml.safe_load(open(f)) or {}
        except Exception:
            continue
        if isinstance(r, list):
            r = r[0] if r else {}
        name = str(r.get("name") or r.get("title") or "").strip()
        if not name:
            continue
        # Only MEASURED ingredients count: "black salt — to taste" in a
        # kachumber is the client's pinch inside their own salt budget, while
        # "½ tsp chaat masala + ¼ tsp black salt" in Masala Roasted Chana is
        # the dish (~0.85 g salt a serving).
        ingr = " | ".join(
            str(i.get("item") if isinstance(i, dict) else i)
            for i in (r.get("ingredients") or [])
            if not isinstance(i, dict) or _measured(i.get("qty"))
        )
        for n in [name, *[str(a) for a in (r.get("aliases") or [])]]:
            if _norm(n):
                idx.setdefault(_norm(n), (name, ingr))
    return idx


def _recipe_for(name: str, data_dir: Path) -> tuple[str, str] | None:
    return _recipe_index(str(data_dir)).get(_norm(name))


def clashing_recipe_titles(reduced: dict[str, str], data_dir: Path = DATA) -> list[str]:
    """Catalogue recipes cooked with a seasoning this plan cuts — never offer them."""
    rxs = [SALTY[k][1] for k in reduced if k in SALTY]
    if not rxs:
        return []
    seen: set[str] = set()
    for name, ingr in _recipe_index(str(data_dir)).values():
        if any(rx.search(ingr) for rx in rxs):
            seen.add(name)
    return sorted(seen)


def _split(component: str) -> tuple[str, str]:
    m = re.match(r"^(.*?)((?:\s*\([^)]*\))*)$", component.strip())
    return ((m.group(1) if m else component).strip(" ,"), (m.group(2) if m else "").strip())


def _fruit_juice_swap(component: str) -> str | None:
    name, _portion = _split(component)
    if not JUICE.search(component):
        return None
    low = component.lower()
    for fruit, whole in FRUITS.items():
        if re.search(rf"\b{re.escape(fruit)}", low):
            return whole
    return None


def _component_clash(component: str, reduced: dict[str, str], data_dir: Path,
                     foods: bool = True) -> tuple[str, str] | None:
    """(kind, detail) when this component goes against the plan, else None.

    kind: "juice" (fruit juice), "named" (the dish names a cut item),
    "recipe" (its catalogue recipe is cooked with a cut item).
    """
    if "fruit_juice" in reduced and _fruit_juice_swap(component):
        return ("juice", "fruit juice")
    name, _ = _split(component)
    salty = {k: v for k, v in SALTY.items() if k in reduced}
    if re.search(r"\b(no|without|skip)\b", name, re.I):
        return None  # already says to leave it out
    for _k, (label, rx) in salty.items():
        if rx.search(name):
            return ("named", label)
    hit = _recipe_for(name, data_dir)
    if hit:
        used = [label for _k, (label, rx) in salty.items() if rx.search(hit[1])]
        if used:
            return ("recipe", " and ".join(used))
    if foods:
        cut = {k: v for k, v in CUT_FOODS.items() if k in reduced}
        for _k, (label, rx) in cut.items():
            if rx.search(name):
                return ("food", label)
        if hit:
            used = [label for k, (label, rx) in cut.items() if k in _CUT_IN_RECIPE and rx.search(hit[1])]
            if used:
                return ("food", " and ".join(used))
    return None


def _parts(dish: str) -> list[str]:
    """A dish's "+"-separated components, not splitting inside brackets:
    "Morning tea and biscuit (1 cup + 2 biscuits)" is one component."""
    out, depth, cur = [], 0, ""
    for ch in str(dish or ""):
        depth += (ch == "(") - (ch == ")")
        if ch == "+" and depth <= 0:
            out.append(cur)
            cur = ""
        else:
            cur += ch
    out.append(cur)
    return [p.strip() for p in out if p.strip()]


def fix_menu_days(days: list[dict], reduced: dict[str, str], data_dir: Path = DATA) -> list[str]:
    """Make each slot follow the plan, IN PLACE. Returns one note per change."""
    notes: list[str] = []
    if not reduced:
        return notes
    for day_no, day in enumerate(days or [], 1):
        if not isinstance(day, dict):
            continue
        for slot in day.get("slots") or []:
            if not isinstance(slot, dict):
                continue
            parts = _parts(str(slot.get("dish") or ""))
            out: list[str] = []
            changed = False
            for i, p in enumerate(parts):
                c = _component_clash(p, reduced, data_dir, foods=False)
                if not c:
                    out.append(p)
                    continue
                kind, detail = c
                changed = True
                if kind == "juice":
                    new = _fruit_juice_swap(p) or p
                    out.append(new)
                    notes.append(f"day {day_no} {slot.get('slot')}: {p!r} → {new!r} (whole fruit, not juice)")
                elif kind == "named" and len(parts) > 1:
                    notes.append(f"day {day_no} {slot.get('slot')}: dropped {p!r} (plan cuts {detail})")
                else:
                    name, portion = _split(p)
                    new = f"{name}, made without {detail}" + (f" {portion}" if portion else "")
                    out.append(new)
                    notes.append(f"day {day_no} {slot.get('slot')}: {p!r} → {new!r}")
            if changed and out:
                slot["dish"] = " + ".join(out)
    return notes


def menu_clashes(weeks: Iterable[dict], reduced: dict[str, str], data_dir: Path = DATA) -> list[dict]:
    """Report-only: every menu component that goes against the plan."""
    found: list[dict] = []
    if not reduced:
        return found
    for w in weeks or []:
        for day_no, day in enumerate((w or {}).get("days") or [], 1):
            for slot in (day or {}).get("slots") or []:
                for p in _parts(str((slot or {}).get("dish") or "")):
                    c = _component_clash(p, reduced, data_dir) if p else None
                    if c:
                        found.append({"week": w.get("week"), "day": day_no, "slot": slot.get("slot"),
                                      "component": p, "kind": c[0], "detail": c[1]})
    return found


def prompt_block(reduced: dict[str, str], data_dir: Path = DATA) -> str:
    """What the menu model must hear before it composes."""
    if not reduced:
        return ""
    lines = []
    if "fruit_juice" in reduced:
        lines.append("Serve fruit WHOLE (a bowl of pomegranate seeds, an orange, a guava), never as fruit juice.")
    foods = [v for k, v in reduced.items() if k in CUT_FOODS]
    if foods:
        lines.append("The plan cuts these foods — never serve them as a dish or a side: " + ", ".join(foods) + ".")
    salty = [v for k, v in reduced.items() if k in SALTY]
    if salty:
        lines.append("Never use: " + ", ".join(salty) + " — not as a dish, a side, a topping or a seasoning.")
        titles = clashing_recipe_titles(reduced, data_dir)
        if titles:
            lines.append("So do NOT use these catalogue dishes (their recipes need them): " + "; ".join(titles))
    return "THE PLAN'S OWN 'EAT LESS' LIST — the menu must follow it:\n- " + "\n- ".join(lines)


def check_plan_menu(plan: Any, findings: list, Finding: Any, data_dir: Path = DATA) -> None:
    """plan-check: the live menu goes against the plan's own eat-less list."""
    nutrition = getattr(plan, "nutrition", None)
    menu = getattr(plan, "app_menu", None) or {}
    if nutrition is None or not isinstance(menu, dict):
        return
    reduced = reduced_items(nutrition, getattr(plan, "lifestyle_practices", None))
    seen: set[str] = set()
    for c in menu_clashes(menu.get("weeks") or [], reduced, data_dir):
        key = c["component"].lower()
        if key in seen:
            continue
        seen.add(key)
        why = "the plan says whole fruit, not juice" if c["kind"] == "juice" else f"the plan cuts {c['detail']}"
        findings.append(Finding(
            "WARNING", "app_menu", "dish",
            f"Week {c['week']} day {c['day']} {c['slot']}: {c['component']!r} — {why}. "
            "Swap it in the menu editor.",
            target=c["component"],
        ))


def scrub_grocery_items(items: list[dict], reduced: dict[str, str]) -> list[str]:
    """Drop shopping-list items the plan cuts ("Kala namak (Black salt)"), IN PLACE.

    Matched on the item's own name before any bracket, so "Salt (Rock salt /
    Black salt mix)" — ordinary salt — stays.
    """
    salty = [(label, rx) for k, (label, rx) in {**SALTY, **CUT_FOODS}.items() if k in reduced]
    if not salty:
        return []
    notes: list[str] = []
    keep = []
    for it in items or []:
        name = str((it or {}).get("item") or "")
        head = re.split(r"\(", name, 1)[0]
        hit = next((label for label, rx in salty if rx.search(head)), None)
        if hit:
            notes.append(f"dropped {name!r} (plan cuts {hit})")
            continue
        keep.append(it)
    items[:] = keep
    return notes


def plan_nutrition(plans_root: Path, plan_slug: str) -> dict:
    """The live plan's nutrition block, or {} (published, newest version)."""
    files = sorted((Path(plans_root) / "published").glob(f"{plan_slug}-v*.yaml"), reverse=True)
    if not files:
        return {}
    try:
        return (yaml.safe_load(files[0].read_text()) or {}).get("nutrition") or {}
    except Exception:
        return {}


def is_fruit_juice(text: str) -> bool:
    return _fruit_juice_swap(text) is not None
