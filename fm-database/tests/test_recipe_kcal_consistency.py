"""A recipe's calorie and protein figures must agree with its own ingredients
(8 Dec 2026).

Since PR #278 the client app's meal calories are a recipe's
``kcal_per_serving`` x the menu's portion, so a stale figure goes straight to
a client's screen. The cleanup that added this test found 119 recipes whose
``kcal_per_serving`` still carried a June ai_haiku estimate (vegetable
paniyaram 61 kcal a serving against 303 from its own ingredients, sama poha
906 against 399), 191 whose ``kcal_total`` had never been updated, and 44
whose stored nutrient block no longer matched the ingredient table.

The one source is ``nutrients_per_serving``, computed by
fm-database-web/scripts/nutrients_lib.py from the ingredient lines and
_ingredient_nutrients.yaml. Every other figure follows it:

* ``kcal_per_serving`` and ``approx_kcal_per_serving`` = its kcal, rounded;
* ``kcal_total`` = that x servings;
* top-level ``protein_g`` = its protein_g;
* ``nutrients_per_serving`` / ``nutrient_lines`` / ``rich_in`` = what the
  engine computes NOW, so an edit to the ingredient table or to a recipe's
  ingredients that is not followed by
  ``compute-recipe-nutrients.py --skip-unchanged`` fails here.

To fix a failure: run compute-recipe-nutrients.py (it keeps the kcal fields in
step through ``sync_kcal_fields``). If the recomputed figure itself looks
wrong, fix the ingredient table entry or the recipe's ingredient line — never
hand-set kcal_per_serving.
"""
from __future__ import annotations

import sys
from pathlib import Path

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "fm-database-web" / "scripts"))

import nutrients_lib as NL  # noqa: E402

RECIPES = sorted((ROOT / "fm-database" / "data" / "_recipes").glob("*.yaml"))
_Loader = getattr(yaml, "CSafeLoader", yaml.SafeLoader)


def _load(p: Path) -> dict:
    return yaml.load(p.read_text(encoding="utf-8"), Loader=_Loader) or {}


@pytest.fixture(scope="module")
def recipes() -> list[tuple[str, dict]]:
    return [(p.stem, r) for p in RECIPES if isinstance(r := _load(p), dict) and r.get("ingredients")]


@pytest.fixture(scope="module")
def engine():
    # load_thresholds re-reads the whole table on every recipe; read it once.
    thresholds = NL.load_thresholds()
    original = NL.load_thresholds
    NL.load_thresholds = lambda: thresholds
    try:
        yield NL.NutrientTable()
    finally:
        NL.load_thresholds = original


def test_kcal_fields_follow_nutrients_per_serving(recipes):
    wrong: list[str] = []
    for slug, r in recipes:
        ps = r.get("nutrients_per_serving") or {}
        if "kcal" not in ps:
            continue
        k = int(round(float(ps["kcal"])))
        servings = NL.parse_servings(r.get("servings"))
        if "kcal_per_serving" in r and r["kcal_per_serving"] != k:
            wrong.append(f"{slug}: kcal_per_serving {r['kcal_per_serving']} != {k}")
        if "approx_kcal_per_serving" in r and r["approx_kcal_per_serving"] != k:
            wrong.append(f"{slug}: approx_kcal_per_serving {r['approx_kcal_per_serving']} != {k}")
        if "kcal_total" in r and r["kcal_total"] != int(round(k * servings)):
            wrong.append(f"{slug}: kcal_total {r['kcal_total']} != {k} x {servings:g}")
        if "protein_g" in r and "protein_g" in ps and r["protein_g"] != ps["protein_g"]:
            wrong.append(f"{slug}: protein_g {r['protein_g']} != {ps['protein_g']}")
        if "kcal_per_serving" in r and r.get("kcal_basis") != "ingredient_table_v1":
            wrong.append(f"{slug}: kcal_basis {r.get('kcal_basis')!r}")
        if r.get("nutrient_servings") != servings:
            wrong.append(f"{slug}: nutrient_servings {r.get('nutrient_servings')} != servings {servings:g}")
    assert not wrong, "calorie fields disagree with nutrients_per_serving:\n  " + "\n  ".join(wrong)


def test_stored_nutrients_match_a_recompute(recipes, engine):
    stale: list[str] = []
    for slug, r in recipes:
        res = NL.compute_recipe_nutrients(r, engine)
        if r.get("nutrients_per_serving") != res["per_serving"]:
            old = (r.get("nutrients_per_serving") or {}).get("kcal")
            stale.append(f"{slug}: nutrients_per_serving (kcal {old} stored, {res['per_serving']['kcal']} now)")
        elif r.get("nutrient_lines") != res["lines"]:
            stale.append(f"{slug}: nutrient_lines")
        elif r.get("rich_in") != res["rich_in"] or r.get("nutrient_coverage_pct") != res["coverage_pct"]:
            stale.append(f"{slug}: rich_in / nutrient_coverage_pct")
    assert not stale, (
        "stored nutrients are stale — run fm-database-web/scripts/compute-recipe-nutrients.py "
        "--skip-unchanged:\n  " + "\n  ".join(stale)
    )


@pytest.mark.parametrize(
    "qty, unit, item, key, grams",
    [
        # the slips the 8 Dec cleanup found, each of which moved a client's calories
        ("1½", "cups", "besan (gram flour), sifted", "besan", 138),      # read as 1 cup
        ("3", "piece", "spring onion, chopped", "onion", 45),            # read as 3 x 110 g onions
        ("8", "whole", "cherry tomatoes, halved", "tomato", 120),        # read as 800 g
        ("2", "tablespoon", "olive oil", "olive-oil", 27),               # read as 2 pieces
        ("2", "tbsp", "natural peanut butter", "peanuts", 32),           # was dairy butter
        ("150", "g", "chicken drumsticks", "chicken", 150),              # was moringa drumstick
        ("1.5", "cups", "foxtail millet flour", "foxtail-flour", 180),   # was sized as grain
        ("1", "cup", "cooked white quinoa", "quinoa-cooked", 185),       # was dry quinoa
        ("400", "ml", "vegetable stock", "broth", 400),                  # was mixed vegetables
    ],
)
def test_engine_sizes_these_lines(engine, qty, unit, item, key, grams):
    norm = NL.normalize_item(item)
    assert engine.match(norm) == key
    g = NL.ingredient_grams(qty, unit, engine.entries[key], norm)
    assert g == pytest.approx(grams, abs=2)


def test_ingredient_table_has_no_duplicate_keys():
    # PyYAML keeps the LAST of two same-named entries without a word; js-yaml
    # (the app, its tests) refuses the whole file. A new entry for a food the
    # table already carries slipped in that way during the 8 Dec cleanup.
    import re
    from collections import Counter

    text = (ROOT / "fm-database" / "data" / "_ingredient_nutrients.yaml").read_text(encoding="utf-8")
    counts = Counter(re.findall(r"(?m)^([a-z0-9_][^:\n]*):", text))
    assert not [k for k, n in counts.items() if n > 1]


@pytest.mark.parametrize(
    "item, expected",
    [
        ("Kodo millet, 100 g", ("100", "g")),
        ("Moong dal, whole — 1/2 cup, rinsed", ("1/2", "cup")),
        ("¼ cucumber", ("¼", "")),
        ("½ cup pomegranate seeds", ("½", "cup")),
        ("juice of 1 lime", None),
    ],
)
def test_amount_inside_the_item_text(item, expected):
    assert NL.extract_embedded_qty(item) == expected
