"""The catalogue must not give a menu wrong grams (cl-911, 8 Dec 2026).

A menu line gets its grams from a recipe (scaled to the menu's portion) or,
for a plain food, from the ingredient table. Three things made one client's
day read 111 g carbs on a snack and a bowl of flaxseed at lunch; the sweep of
every in-care menu found more. This test is the gate for NEW entries:

1. ``audit_catalogue`` (fm-database-web/scripts/menu_grams_audit.py) finds no
   recipe alias that drops a seasoning ("Roasted chana" on Masala Roasted
   Chana), no alias on two recipes, no ingredient alias on two entries, and no
   per-100 g kcal that disagrees with its own protein/carbs/fat — except the
   reviewed exceptions below, each with its reason.
2. A recipe added from now on has a serving the app can compare with a menu
   portion (derived from nutrient_lines or a hand-set ``serving_portion``).
   Recipes that lacked one on 8 Dec 2026 are listed in
   fixtures/recipes_without_serving.txt; that list may only shrink.
"""
from __future__ import annotations

import sys
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "fm-database-web" / "scripts"))

from menu_grams_audit import audit_catalogue  # noqa: E402
from menu_macros import MenuMacros, recipe_portion  # noqa: E402

DATA = ROOT / "fm-database" / "data"
BASELINE = Path(__file__).parent / "fixtures" / "recipes_without_serving.txt"

# (rule, where-substring) → why it is fine. Keep this short; fix entries instead.
ALLOWED: dict[tuple[str, str], str] = {
    # Reviewed 8 Dec 2026: kcal below 4P+4C+9F because the carbs include a lot
    # of fibre (and USDA's food-specific energy factors), not a typo. Each entry
    # carries a comment with the source.
    ("catalogue.ingredient_kcal_vs_macros", "#ajwain"): "fibre inside carbs (USDA)",
    ("catalogue.ingredient_kcal_vs_macros", "#artichoke"): "fibre inside carbs (USDA)",
    ("catalogue.ingredient_kcal_vs_macros", "#bay-leaf"): "fibre inside carbs (USDA)",
    ("catalogue.ingredient_kcal_vs_macros", "#cacao"): "fibre inside carbs (USDA)",
    ("catalogue.ingredient_kcal_vs_macros", "#moringa-leaves"): "fibre inside carbs (USDA)",
    ("catalogue.ingredient_kcal_vs_macros", "#vanilla"): "vanilla extract: the kcal is mostly alcohol",
    ("catalogue.ingredient_kcal_vs_macros", "#sabja-seeds"): "needs_verification: true on the entry — kcal unconfirmed",
    # The coach's own menu wording (adb2196bb): without it "Roasted chana" opens the
    # Chana dal method (recipe-aliases.test.ts) and the recipe generator re-writes it
    # weekly. Its grams are safe: serving_portion scales a handful, and a line that
    # asks for it plain ("no salt or chaat masala") is counted from the table.
    ("catalogue.plain_alias_on_seasoned", "masala-roasted-chana"): "deliberate coach wording; grams scale",
}


def _recipes() -> list[dict]:
    out = []
    for f in sorted((DATA / "_recipes").glob("*.yaml")):
        if not f.name.startswith("_"):
            out.append(yaml.safe_load(f.read_text(encoding="utf-8")) or {})
    return out


def test_catalogue_gives_menus_sane_grams():
    mm = MenuMacros()
    bad = [
        f"{f['rule']} — {f['where']}: {f['detail']}"
        for f in audit_catalogue(mm, _recipes())
        if not any(rule == f["rule"] and where in f["where"] for (rule, where) in ALLOWED)
    ]
    assert not bad, "catalogue entries that would give a menu wrong grams:\n  " + "\n  ".join(bad)


def _without_serving(mm: MenuMacros) -> set[str]:
    out = set()
    for r in _recipes():
        if r.get("serving_portion"):
            continue
        try:
            servings = float(r.get("nutrient_servings") or r.get("servings") or 0)
        except (TypeError, ValueError):
            servings = 0
        if recipe_portion(str(r.get("name") or ""), r.get("nutrient_lines"), servings, mm.table, None) is None:
            out.add(str(r.get("slug")))
    return out


def test_new_recipes_have_a_serving_the_menu_can_scale():
    mm = MenuMacros()
    missing = _without_serving(mm)
    baseline = {s.strip() for s in BASELINE.read_text(encoding="utf-8").splitlines() if s.strip() and not s.startswith("#")}
    new = sorted(missing - baseline)
    assert not new, (
        "recipes with no serving a menu portion can be compared with — add `serving_portion: {qty, unit}` "
        "(unit piece/bowl/glass/tbsp) so '1 small bowl' on a menu is not counted as a whole serving:\n  " + "\n  ".join(new)
    )
    fixed = sorted(baseline - missing)
    assert not fixed, (
        "these recipes now have a serving — remove them from fixtures/recipes_without_serving.txt so the list "
        "only shrinks:\n  " + "\n  ".join(fixed)
    )
