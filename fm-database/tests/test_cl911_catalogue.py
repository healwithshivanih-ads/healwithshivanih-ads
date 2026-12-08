"""Catalogue fixes from the cl-911 agent run, 8 Dec 2026, pinned for every entry.

* A recipe named "dal" has a dal or lentil in it (palak dal was spinach alone,
  0.6 g protein; moringa-powder-in-dal was 45 g of moringa powder).
* No recipe lists a food twice in one line ("Blend coconut, coconut, …") or
  a generic "vegetable" with no vegetable named.
* A lab test whose usual range differs by sex carries BOTH bands, so the app
  never shows a man the female haematocrit band.
"""
from __future__ import annotations

import re
from pathlib import Path

import yaml

from fmdb.plan.launch_check import _LENTIL

DATA = Path(__file__).resolve().parent.parent / "data"


def _recipes():
    for p in sorted((DATA / "_recipes").glob("*.yaml")):
        r = yaml.safe_load(p.read_text())
        if isinstance(r, dict) and str(r.get("status", "active")) == "active":
            yield p.stem, r


def _items(r):
    return [str(i.get("item", "")) if isinstance(i, dict) else str(i) for i in r.get("ingredients") or []]


def test_every_dal_recipe_has_a_lentil():
    bad = [s for s, r in _recipes()
           if re.search(r"\bdal\b|\bdaal\b", str(r.get("name") or ""), re.I) and not _LENTIL.search(" ".join(_items(r)))]
    assert bad == []


def test_no_doubled_food_or_generic_vegetable():
    doubled, generic = [], []
    for s, r in _recipes():
        for line in [*map(str, r.get("steps") or []), *_items(r)]:
            if re.search(r"\b([a-z]{3,}), \1\b", line, re.I):
                doubled.append((s, line))
        for i in _items(r):
            if re.fullmatch(r"\s*(?:mixed )?vegetables?(?:,? (?:diced|chopped))?\s*", i, re.I):
                generic.append((s, i))
    assert doubled == [] and generic == []


def test_the_fixed_dal_recipes_carry_dal_protein():
    for slug in ("palak-dal", "moringa-powder-in-dal"):
        r = yaml.safe_load((DATA / "_recipes" / f"{slug}.yaml").read_text())
        assert r["nutrients_per_serving"]["protein_g"] >= 10, slug
        assert r["protein_g"] == r["nutrients_per_serving"]["protein_g"], slug


def test_sex_specific_lab_ranges_have_both_bands():
    for slug in ("hematocrit", "hemoglobin", "rbc-count", "uric-acid"):
        t = yaml.safe_load((DATA / "lab_tests" / f"{slug}.yaml").read_text())
        by = t.get("ranges_by_sex") or {}
        assert set(by) == {"male", "female"}, slug
        for sex, b in by.items():
            assert b["conventional_low"] < b["conventional_high"], (slug, sex)
    h = yaml.safe_load((DATA / "lab_tests" / "hematocrit.yaml").read_text())
    assert h["ranges_by_sex"]["male"]["conventional_low"] <= 47.3 <= h["ranges_by_sex"]["male"]["conventional_high"]


def test_any_entry_whose_note_says_it_differs_by_sex_carries_both_bands():
    bad = []
    for p in sorted((DATA / "lab_tests").glob("*.yaml")):
        t = yaml.safe_load(p.read_text()) or {}
        note = str(t.get("notes_for_coach") or "")
        if re.search(r"differ(?:s)? by sex|female reference", note, re.I) and set(t.get("ranges_by_sex") or {}) != {"male", "female"}:
            bad.append(p.stem)
    assert bad == []


def test_lab_names_merged_and_renamed():
    assert not (DATA / "lab_tests" / "cbc-ferritin.yaml").exists()
    assert "cbc-ferritin" in yaml.safe_load((DATA / "lab_tests" / "ferritin.yaml").read_text())["aliases"]
    bun = yaml.safe_load((DATA / "lab_tests" / "elevated-bun-catabolism.yaml").read_text())
    assert bun["display_name"] == "Blood urea nitrogen (BUN)" and "bun" in bun["aliases"]
