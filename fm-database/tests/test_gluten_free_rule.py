"""A plan rule that IS the gluten-free instruction names the foods it rules out.

cl-022, 11 Dec 2026: "Gluten-free, fully: no wheat, barley or rye" raised five
"references 'wheat' (gluten-bearing)" warnings, which read as if the plan
recommended the foods it forbids. A practice that recommends wheat still warns.
"""
from __future__ import annotations

from types import SimpleNamespace

from fmdb.plan import checker


def _plan(name: str, details: str):
    prac = SimpleNamespace(name=name, details=details)
    nut = SimpleNamespace(add=[], pattern="")
    return SimpleNamespace(lifestyle_practices=[prac], nutrition=nut)


CLIENT = SimpleNamespace(active_conditions=["Hashimoto's thyroiditis"], medical_history=[])


def _warned(name, details):
    found: list = []
    checker._check_gluten_in_autoimmune(_plan(name, details), CLIENT, found)
    return found


def test_the_gluten_free_rule_does_not_warn():
    assert _warned("Gluten-free, fully: no wheat, barley or rye",
                   "No atta, maida, rava or suji, bread or paratha.") == []


def test_a_practice_recommending_wheat_still_warns():
    assert _warned("Whole-wheat roti at dinner", "Two rotis with dal.")
