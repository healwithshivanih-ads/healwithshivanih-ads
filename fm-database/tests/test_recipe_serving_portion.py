"""What one serving of a recipe is, in menu units, must be believable
(11 Dec 2026).

The client app scales a recipe's calories by menu portion / serving portion,
so "1 bowl raita" on a menu counted a third of the raita while the recipe
said one serving was 3 bowls. The sweep that added this test found 49 more:

* hand-set portions far from the recipe's own amounts (curd rice: 3/4 cup
  rice and 1.5 cups curd for two is 2 bowls a serving, not 1; chicken stew
  2.5 bowls, fish stew 2, beetroot soup 2);
* portions the rules in recipe-portion.ts / menu_macros.py got wrong:
  sprouts read as dry dal (ghee jeera chana: 5 bowls a serving), porridges
  and puddings read by their grain alone (ragi porridge 0.5 bowl), dosas
  whose batter is not flour (spinach dosa 0.5 dosa a serving, so "2 dosas"
  counted 4 servings), muffins, muthia and tacos as bowls, and every
  infusion at half a glass because the water is not an ingredient line;
* "platter" read as a drink ("latte"), now a whole word;
* three recipes whose ``servings`` text did not parse ("about 20
  teaspoon-size servings") and silently fell back to 2, so a teaspoon of
  mukhwas read 350 kcal.

To fix a failure: set ``serving_portion: {qty, unit}`` on the recipe from its
own ingredient amounts (a bowl is a katori, about 1 cup; a glass 250 ml), or
correct ``servings`` so it starts with a number.
"""
from __future__ import annotations

import sys
from pathlib import Path

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "fm-database-web" / "scripts"))

import nutrients_lib as NL  # noqa: E402
from menu_macros import MenuMacros, recipe_portion  # noqa: E402

RECIPES = ROOT / "fm-database" / "data" / "_recipes"

# Most calories one menu unit of anything may carry, and most ingredient grams
# per bowl (lines carry no cooking water, so a real katori reads lighter).
MAX_KCAL = {"bowl": 650, "piece": 450, "glass": 350, "tbsp": 150}  # a tbsp of ghee is ~130
MAX_G_PER_BOWL = 450


def _recipes():
    for f in sorted(RECIPES.glob("*.yaml")):
        if not f.name.startswith("_"):
            yield yaml.safe_load(f.read_text(encoding="utf-8")) or {}


@pytest.fixture(scope="module")
def table():
    return MenuMacros().table


def test_servings_start_with_a_number():
    bad = [
        f"{r.get('slug')}: {r.get('servings')!r}"
        for r in _recipes()
        if r.get("servings") is not None and not NL.parse_qty(r.get("servings"))
    ]
    assert not bad, "servings the engine cannot read (it would assume 2):\n  " + "\n  ".join(bad)


def test_one_serving_is_a_believable_menu_portion(table):
    bad = []
    for r in _recipes():
        try:
            sv = float(r.get("nutrient_servings") or r.get("servings") or 0)
        except (TypeError, ValueError):
            sv = 0
        p = recipe_portion(str(r.get("name") or ""), r.get("nutrient_lines"), sv, table, r.get("serving_portion"))
        if not p or not sv:
            continue
        kcal = float((r.get("nutrients_per_serving") or {}).get("kcal") or 0)
        grams = sum(float(l.get("g") or 0) for l in r.get("nutrient_lines") or []) / sv
        per_kcal, per_g = kcal / p["qty"], grams / p["qty"]
        if per_kcal > MAX_KCAL[p["unit"]] or (p["unit"] == "bowl" and per_g > MAX_G_PER_BOWL):
            bad.append(f"{r.get('slug')}: 1 serving = {p['qty']} {p['unit']} -> {per_kcal:.0f} kcal, {per_g:.0f} g per {p['unit']}")
    assert not bad, "one serving's portion does not fit its own amounts:\n  " + "\n  ".join(bad)


def test_platter_is_not_a_drink(table):
    p = recipe_portion("Broccoli and methi sprout platter", [{"key": "onion", "g": 300}], 2, table, None)
    assert p is None or p["unit"] != "glass"
