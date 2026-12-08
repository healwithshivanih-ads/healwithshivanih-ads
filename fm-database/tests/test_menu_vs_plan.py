"""The menu, its recipes and the grocery list follow the plan's own eat-less list.

cl-911, 7 Dec 2026: the plan said whole fruit rather than juice and named chaat
masala and black salt as hidden salt; the menu served pomegranate juice and
Masala Roasted Chana (cooked with both) four times each, and the grocery list
carried Kala namak as a staple.
"""
from __future__ import annotations

from types import SimpleNamespace

from fmdb.plan.checker import Finding
from fmdb.plan.menu_vs_plan import (
    check_plan_menu,
    clashing_recipe_titles,
    fix_menu_days,
    reduced_items,
    scrub_grocery_items,
)

SANJAY = {
    "add": ["Fruit two or three times a day: guava, orange, pomegranate. Eat it whole rather than as juice."],
    "reduce": ["Hidden salt, so your day stays under 5 g: pickles, papad, namkeen, chips, chaat masala and "
               "black salt (kala namak is still salt), bread, cheese."],
}


def test_reads_what_the_plan_cuts():
    cut = reduced_items(SANJAY)
    assert {"chaat_masala", "black_salt", "papad", "pickle", "namkeen", "fruit_juice"} <= set(cut)
    # A plan that recommends juice, or says nothing, cuts nothing of its own
    # (biscuits and maida snacks are off every menu: cl-014, 8 Dec 2026).
    assert reduced_items({"add": ["Fresh lauki juice in the morning"]}) == {"refined_snacks": "biscuits and maida snacks"}
    assert reduced_items({}) == {"refined_snacks": "biscuits and maida snacks"}


def test_only_measured_seasonings_count():
    titles = clashing_recipe_titles(reduced_items(SANJAY))
    assert "Masala Roasted Chana" in titles        # ½ tsp chaat masala + ¼ tsp black salt
    assert "Kachumber salad" not in titles          # black salt "to taste" — the client's pinch


def _days(*dishes):
    return [{"slots": [{"slot": "Evening snack", "dish": d} for d in dishes]}]


def test_menu_is_fixed_to_follow_the_plan():
    cut = reduced_items(SANJAY)
    days = _days(
        "Pomegranate juice (Anar Ras) (1 glass, 200 ml) + Masala Roasted Chana (small handful)",
        "Bottle Gourd (Lauki) Juice (1 glass)",          # a vegetable juice: the coach's remedy, left alone
        "Kachumber salad (small bowl) + Dal fry (1 bowl)",
        "Moong chilla (2) + papad (1)",
    )
    notes = fix_menu_days(days, cut)
    out = [s["dish"] for s in days[0]["slots"]]
    assert out[0] == ("Pomegranate seeds (small bowl) + Masala Roasted Chana, made without chaat masala "
                      "and black salt (small handful)")
    assert out[1] == "Bottle Gourd (Lauki) Juice (1 glass)"
    assert out[2] == "Kachumber salad (small bowl) + Dal fry (1 bowl)"
    assert out[3] == "Moong chilla (2)"
    assert len(notes) == 3


def test_nothing_changes_when_the_plan_cuts_nothing():
    days = _days("Pomegranate juice (1 glass) + Masala Roasted Chana (small handful)")
    assert fix_menu_days(days, {}) == []
    assert days[0]["slots"][0]["dish"].startswith("Pomegranate juice")


def test_grocery_drops_black_salt_but_keeps_salt():
    items = [{"item": "Kala namak (Black salt)"}, {"item": "Salt (Rock salt / Black salt mix)"},
             {"item": "Chaat masala"}, {"item": "Jeera (Cumin)"}]
    scrub_grocery_items(items, reduced_items(SANJAY))
    assert [i["item"] for i in items] == ["Salt (Rock salt / Black salt mix)", "Jeera (Cumin)"]


def test_plan_check_warns_on_a_live_menu_that_goes_against_the_plan():
    plan = SimpleNamespace(
        nutrition=SimpleNamespace(**SANJAY),
        app_menu={"weeks": [{"week": 1, "days": _days("Pomegranate juice (Anar Ras) (1 glass)",
                                                       "Pomegranate juice (Anar Ras) (1 glass)")}]},
    )
    findings: list = []
    check_plan_menu(plan, findings, Finding)
    assert [f.severity for f in findings] == ["WARNING"]  # one per dish, not per slot


# ── cl-911, 8 Dec 2026: the reader saw only six salty terms ────────────────

CL911_REDUCE = {"reduce": [
    "Chocolates and Lindor truffles; sweets and mithai",
    "Ready masalas and sauces (ketchup, soy sauce)",
    "White bread, cheese, biryani from outside, and alcohol",
]}


def test_reads_foods_brands_and_drinks_too():
    cut = reduced_items(CL911_REDUCE)
    assert {"chocolate", "sweets", "ready_masala", "bread", "cheese", "sauces", "biryani", "alcohol"} <= set(cut)
    # SANJAY's line names bread and cheese as well
    assert {"bread", "cheese"} <= set(reduced_items(SANJAY))


def test_cut_foods_are_reported_not_rewritten():
    cut = reduced_items(CL911_REDUCE)
    days = _days("Veg biryani (1 plate)", "Paneer bhurji (cottage cheese) (1 bowl)", "Sweet potato chaat (1 bowl)")
    assert fix_menu_days(days, cut) == []              # the fixer never makes "biryani without biryani"
    from fmdb.plan.menu_vs_plan import menu_clashes
    found = menu_clashes([{"week": 1, "days": days}], cut)
    assert [c["component"] for c in found] == ["Veg biryani (1 plate)"]   # cottage cheese and sweet potato are fine


def test_grocery_drops_a_brand_the_plan_cuts():
    items = [{"item": "Lindor truffles"}, {"item": "Brown bread"}, {"item": "Paneer"}, {"item": "Sweet potato"}]
    scrub_grocery_items(items, reduced_items(CL911_REDUCE))
    assert [i["item"] for i in items] == ["Paneer", "Sweet potato"]


# cl-014, 8 Dec 2026: "Morning tea and biscuit (1 cup + 2 biscuits)" every day
# (her non-negotiable, copied) and "Whole-wheat roti" during a strict
# gluten-free trial. Coach: "why are we recommending biscuits to any client?"
def _clash(dish, reduced):
    from fmdb.plan.menu_vs_plan import menu_clashes
    return menu_clashes([{"week": 1, "days": [{"slots": [{"slot": "Breakfast", "dish": dish}]}]}], reduced)


def test_biscuits_are_cut_for_every_client():
    from fmdb.plan.menu_vs_plan import reduced_items
    r = reduced_items({})
    assert "refined_snacks" in r
    hits = _clash("Morning tea and biscuit (1 cup + 2 biscuits) + Ragi idli (3)", r)
    assert [h["component"] for h in hits] == ["Morning tea and biscuit (1 cup + 2 biscuits)"]
    assert not _clash("Morning tea + gluten-free ragi biscuit (2)", r)
    assert not _clash("Rice cake (2)", r)


def test_a_gluten_free_trial_practice_cuts_wheat_from_the_menu():
    from fmdb.plan.menu_vs_plan import reduced_items
    practices = [{"name": "Gluten-free trial (n-of-1)", "details": "strict 8–12 weeks"}]
    r = reduced_items({"reduce": ["Refined sugar + maida"]}, practices)
    assert "gluten" in r
    assert _clash("Whole-wheat roti (2) + Palak dal (1 bowl)", r)
    assert _clash("Rava idli (3)", r)
    for ok in ("Ragi roti (2)", "Jowar roti (2)", "Rice rava upma (1 bowl)", "Wheatgrass juice (1 glass)", "Buckwheat pancake (2)"):
        assert not _clash(ok, r), ok


def test_maida_on_a_cut_list_is_not_a_gluten_free_trial():
    from fmdb.plan.menu_vs_plan import reduced_items
    r = reduced_items({"reduce": ["Refined sugar + maida + ultra-processed snacks"]})
    assert "gluten" not in r
    assert not _clash("Whole-wheat roti (2)", r)
